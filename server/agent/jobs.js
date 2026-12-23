// Background jobs for conversations:
// - one reminder after REMINDER_AFTER_MINUTES of silence, then hand to the ops desk after
//   HANDOFF_AFTER_MINUTES more (Ritu: "One reminder. Then it comes to my team. We don't spam.")
// - conversations parked in 'writing' (TMS was down) are completed once the ledger write succeeds.
import { query } from '../db/index.js';
import { say } from './templates.js';
import { addTimeline } from '../lib/timeline.js';
import { optedOutFor, loadConversation, withLock } from './service.js';
import { afterWrite } from './engine.js';

const REMINDER_AFTER = Number(process.env.REMINDER_AFTER_MINUTES || 60);
const HANDOFF_AFTER = Number(process.env.HANDOFF_AFTER_MINUTES || 120);
const ACTIVE = `('opened','collecting','confirming')`;

export async function runReminders({ onNoReply } = {}) {
  // 1. First reminder.
  const { rows: due } = await query(
    `SELECT c.id FROM conversation c
      WHERE c.state IN ${ACTIVE} AND c.handled_by='bot' AND c.reminder_sent_at IS NULL
        AND (c.last_customer_at IS NULL OR c.last_customer_at < c.last_agent_at)
        AND c.last_agent_at < now() - make_interval(mins => $1)
      ORDER BY c.last_agent_at LIMIT 50`, [REMINDER_AFTER]);
  for (const { id } of due) {
    await withLock(id, async () => {
      const { conv, ndr } = await loadConversation(id);
      if (conv.reminder_sent_at || !['opened', 'collecting', 'confirming'].includes(conv.state)) return;
      if (await optedOutFor({ channel: conv.channel, tenantId: conv.tenant_id, awb: conv.awb, phone: ndr.customer?.phone })) {
        await query(`UPDATE conversation SET state='opted_out', updated_at=now() WHERE id=$1`, [id]);
        return;
      }
      const text = say('reminder', conv.language, { name: String(ndr.customer?.name || '').split(/\s+/)[0], brand: conv.brand, item: ndr.items?.[0]?.name || 'your order' });
      await query('INSERT INTO message (conversation_id, role, text, meta) VALUES ($1,$2,$3,$4)', [id, 'agent', text, { key: 'reminder' }]);
      await query('UPDATE conversation SET reminder_sent_at=now(), last_agent_at=now(), updated_at=now() WHERE id=$1', [id]);
      await addTimeline({ tenantId: conv.tenant_id, awb: conv.awb, conversationId: id, type: 'REMINDER_SENT' });
    });
  }

  // 2. Still silent after the reminder: hand to the desk (and, if configured, try a voice call).
  const { rows: silent } = await query(
    `SELECT c.id FROM conversation c
      WHERE c.state IN ${ACTIVE} AND c.handled_by='bot' AND c.reminder_sent_at IS NOT NULL
        AND (c.last_customer_at IS NULL OR c.last_customer_at < c.reminder_sent_at)
        AND c.reminder_sent_at < now() - make_interval(mins => $1)
      LIMIT 50`, [HANDOFF_AFTER]);
  for (const { id } of silent) {
    await withLock(id, async () => {
      const { conv } = await loadConversation(id);
      if (!['opened', 'collecting', 'confirming'].includes(conv.state)) return;
      await query(`UPDATE conversation SET state='handed_to_ops', updated_at=now() WHERE id=$1`, [id]);
      await addTimeline({ tenantId: conv.tenant_id, awb: conv.awb, conversationId: id, type: 'HANDED_TO_OPS', detail: { why: 'no_reply_after_reminder' } });
      await onNoReply?.(conv);
    });
  }
  return { reminded: due.length, handedOff: silent.length };
}

// Conversations waiting on a TMS write that the retry job has since completed.
export async function reconcileWritingConversations() {
  const { rows } = await query(
    `SELECT DISTINCT c.id FROM conversation c JOIN tms_write w ON w.conversation_id = c.id
      WHERE c.state='writing' AND w.status='succeeded'`);
  for (const { id } of rows) {
    await withLock(id, async () => {
      const { conv, ndr } = await loadConversation(id);
      if (conv.state !== 'writing' || !conv.pending) return;
      const snap = { brand: conv.brand, item: ndr.items?.[0]?.name, cod: Number(ndr.cod_amount), customerFirstName: String(ndr.customer?.name || '').split(/\s+/)[0], now: new Date() };
      const d = afterWrite(snap, { replies: [], events: [], language: conv.language, pending: conv.pending, draft: conv.draft, write: { action: conv.pending.action } }, { ok: true, idempotencyKey: 'reconciled' });
      for (const r of d.replies) await query('INSERT INTO message (conversation_id, role, text, meta) VALUES ($1,$2,$3,$4)', [id, 'agent', r.text, { key: r.key }]);
      await query(`UPDATE conversation SET state=$2, outcome=$3, pending=NULL, resolved_at=now(), last_agent_at=now(), updated_at=now() WHERE id=$1`, [id, d.state, d.outcome]);
      await addTimeline({ tenantId: conv.tenant_id, awb: conv.awb, conversationId: id, type: 'OUTCOME_WRITTEN_LATE' });
    });
  }
  return rows.length;
}
