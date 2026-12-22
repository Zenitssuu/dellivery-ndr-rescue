import { query } from '../db/index.js';

export async function addTimeline({ tenantId, awb, conversationId = null, type, detail = {} }) {
  await query(
    'INSERT INTO timeline_event (tenant_id, awb, conversation_id, type, detail) VALUES ($1,$2,$3,$4,$5)',
    [tenantId, awb, conversationId, type, detail],
  );
}

export async function getTimeline({ tenantId, awb }) {
  const { rows } = await query(
    'SELECT id, conversation_id, type, detail, created_at FROM timeline_event WHERE tenant_id=$1 AND awb=$2 ORDER BY id',
    [tenantId, awb],
  );
  return rows;
}
