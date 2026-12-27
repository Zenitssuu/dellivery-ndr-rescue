// Durable, idempotent TMS write-back.
//
// 1. Derive a deterministic Idempotency-Key from (tenant, awb, action, payload).
// 2. Record the intent in tms_write (UNIQUE on the key). If it already succeeded, return it: no network call.
// 3. Send with that key. The client retries 5xx/429/timeouts with the same key, so a write whose response
//    was lost is replayed by the TMS (idempotent-replay: true), not applied twice.
// 4. If every retry fails, read the shipment back: if the TMS already shows our change, count it as done.
import { query } from '../db/index.js';
import { idempotencyKey, TmsError } from './client.js';
import { addTimeline } from '../lib/timeline.js';

// Does the shipment as the TMS reports it already reflect this write?
export function shipmentReflects(action, payload, shipment) {
  if (!shipment) return false;
  switch (action) {
    case 'reattempt':
      return shipment.next_attempt?.date === payload.date && shipment.next_attempt?.slot === payload.slot;
    case 'address':
      return shipment.address?.line1 === payload.line1 && String(shipment.address?.pincode) === String(payload.pincode)
        && (!payload.city || shipment.address?.city === payload.city);
    case 'payment_mode':
      return shipment.payment_mode === 'prepaid' || shipment.payment_mode === 'PREPAID';
    case 'rto':
      return /RTO/i.test(shipment.status || '');
    case 'opt_out':
      return shipment.opted_out === true;
    default:
      return false;
  }
}

export async function performWrite({ client, awb, action, payload, conversationId = null }) {
  const tenantId = client.tenantId;
  const key = idempotencyKey({ tenantId, awb, action, payload });

  await query(
    `INSERT INTO tms_write (tenant_id, awb, action, idempotency_key, payload, conversation_id)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (idempotency_key) DO NOTHING`,
    [tenantId, awb, action, key, payload, conversationId],
  );
  const { rows: [row] } = await query('SELECT * FROM tms_write WHERE idempotency_key=$1', [key]);
  if (row.status === 'succeeded') {
    return { ok: true, deduped: true, idempotencyKey: key, response: row.response };
  }

  try {
    const res = await client.write(action, awb, payload, { key });
    await query(
      `UPDATE tms_write SET status='succeeded', attempts=attempts+1, response=$2, last_error=NULL, updated_at=now() WHERE idempotency_key=$1`,
      [key, res.data],
    );
    await addTimeline({ tenantId, awb, conversationId, type: 'TMS_WRITE_OK', detail: { action, payload, replay: res.replay, idempotencyKey: key } });
    return { ok: true, deduped: res.replay, idempotencyKey: key, response: res.data };
  } catch (err) {
    // A 4xx is a definite "no" (bad date, unserviceable pincode): surface it to the agent.
    if (err instanceof TmsError && err.status && err.status < 500 && err.status !== 429) {
      await query(`UPDATE tms_write SET status='failed', attempts=attempts+1, last_error=$2, updated_at=now() WHERE idempotency_key=$1`, [key, `${err.status} ${err.code || ''} ${err.message}`]);
      await addTimeline({ tenantId, awb, conversationId, type: 'TMS_WRITE_REJECTED', detail: { action, payload, status: err.status, code: err.code, message: err.message } });
      return { ok: false, rejected: true, status: err.status, code: err.code, message: err.message, idempotencyKey: key };
    }
    // Ambiguous: retries exhausted. Check whether the write landed anyway.
    try {
      const shipment = await client.getShipment(awb);
      if (shipmentReflects(action, payload, shipment)) {
        await query(`UPDATE tms_write SET status='succeeded', attempts=attempts+1, response=$2, last_error='verified by read-back', updated_at=now() WHERE idempotency_key=$1`, [key, shipment]);
        await addTimeline({ tenantId, awb, conversationId, type: 'TMS_WRITE_OK', detail: { action, payload, verifiedByReadBack: true, idempotencyKey: key } });
        return { ok: true, verified: true, idempotencyKey: key, response: shipment };
      }
    } catch { /* fall through */ }
    // Leave it 'pending' so the retry job picks it up with the same key later.
    await query(`UPDATE tms_write SET attempts=attempts+1, last_error=$2, updated_at=now() WHERE idempotency_key=$1`, [key, err.message]);
    await addTimeline({ tenantId, awb, conversationId, type: 'TMS_WRITE_FAILED', detail: { action, payload, error: err.message, willRetry: true } });
    return { ok: false, pending: true, message: err.message, idempotencyKey: key };
  }
}

// Background retry for writes left pending (TMS was down for a long stretch).
export async function retryPendingWrites({ clientFor, limit = 20 }) {
  const { rows } = await query(
    `SELECT * FROM tms_write WHERE status='pending' AND updated_at < now() - interval '30 seconds' ORDER BY id LIMIT $1`,
    [limit],
  );
  for (const w of rows) {
    const client = await clientFor(w.tenant_id);
    if (!client) continue;
    await performWrite({ client, awb: w.awb, action: w.action, payload: w.payload, conversationId: w.conversation_id });
  }
  return rows.length;
}
