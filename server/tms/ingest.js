// NDR ingestion. Polling is the source of truth (Karan: "the webhook drops events, poll anyway");
// the webhook, when registered, is only a fast path into the same upsert.
//
// Rate budget: the key allows ~30 req/min shared with conversation write-backs, so one poll tick reads
// at most `pagesPerTick` pages (default 6) and keeps a rotating cursor. With 2,000 open NDRs at 50/page
// that's a full sweep every ~7 minutes, inside the client's "contact within 30 minutes" target.
import { query } from '../db/index.js';
import { addTimeline } from '../lib/timeline.js';

export async function upsertNdr(tenantId, n) {
  const { rows: [r] } = await query(
    `INSERT INTO ndr (ndr_id, tenant_id, awb, brand, reason_code, courier_remark, attempt_no, attempted_at,
                      payment_mode, cod_amount, customer, address, items, tms_status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     ON CONFLICT (ndr_id) DO UPDATE SET tms_status = EXCLUDED.tms_status, updated_at = now()
     RETURNING (xmax = 0) AS inserted`,
    [n.ndr_id, tenantId, n.awb, n.brand, n.reason_code, n.courier_remark, n.attempt_no, n.attempted_at,
      n.payment_mode, n.cod_amount, n.customer, n.address, JSON.stringify(n.items || []), n.status || 'open'],
  );
  if (r.inserted) {
    await addTimeline({ tenantId, awb: n.awb, type: 'NDR_RECEIVED', detail: { ndr_id: n.ndr_id, reason_code: n.reason_code, attempt_no: n.attempt_no } });
  }
  return r.inserted;
}

const cursors = new Map();
const totals = new Map();

// The feed has no sort or "since" filter and appends new NDRs at the end. So each tick reads the
// last two pages first (new NDRs are seen within a minute), then spends the rest of its budget on a
// rotating sweep that backfills everything else. Budget: pagesPerTick reads out of 28/min per key.
export async function pollTick(client, { pagesPerTick = 6, perPage = 50, tailPages = 2, onNew } = {}) {
  const tenantId = client.tenantId;
  let page = cursors.get(tenantId) || 1;
  let fresh = 0;
  let seen = 0;
  let reads = 0;
  const done = new Set();
  await query(`INSERT INTO poll_state (tenant_id, last_run_at) VALUES ($1, now())
               ON CONFLICT (tenant_id) DO UPDATE SET last_run_at = now()`, [tenantId]);
  const read = async (p) => {
    const res = await client.listNdrPage({ status: 'open', page: p, perPage });
    reads++;
    done.add(p);
    if (res.total != null) totals.set(tenantId, res.total);
    for (const n of res.data || []) {
      seen++;
      if (await upsertNdr(tenantId, n)) { fresh++; await onNew?.(n); }
    }
    return res;
  };
  try {
    const total = totals.get(tenantId);
    if (total != null) {
      const last = Math.max(1, Math.ceil(total / perPage));
      for (let p = last; p > Math.max(0, last - tailPages); p--) await read(p);
    }
    while (reads < pagesPerTick) {
      if (done.has(page)) { page = page + 1; if (page > Math.ceil((totals.get(tenantId) || 1) / perPage)) page = 1; if (done.has(page)) break; continue; }
      const res = await read(page);
      page = res.next_page || 1; // wrap around at the end
    }
    cursors.set(tenantId, page);
    await query(`UPDATE poll_state SET last_ok_at = now(), last_error = NULL, ndrs_seen = ndrs_seen + $2 WHERE tenant_id = $1`, [tenantId, fresh]);
  } catch (err) {
    cursors.set(tenantId, page);
    await query(`UPDATE poll_state SET last_error = $2 WHERE tenant_id = $1`, [tenantId, err.message]);
    throw err;
  }
  return { seen, fresh, nextPage: page, reads };
}

// Single shipment fetch, used by the eval hook (it names an AWB and a key; we may never have polled it).
export async function ensureNdr(client, awb) {
  const { rows: [existing] } = await query('SELECT * FROM ndr WHERE tenant_id=$1 AND awb=$2 ORDER BY attempted_at DESC NULLS LAST LIMIT 1', [client.tenantId, awb]);
  if (existing) return existing;
  const n = await client.getNdrByAwb(awb);
  if (!n) return null;
  await upsertNdr(client.tenantId, n);
  const { rows: [row] } = await query('SELECT * FROM ndr WHERE ndr_id=$1', [n.ndr_id]);
  return row;
}
