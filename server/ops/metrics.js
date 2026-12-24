// Ops metrics: contacted, resolved, rescued %, time to resolve, contact speed, cost per rescue.
import { query } from '../db/index.js';
import { USD_TO_INR } from '../agent/llm.js';

export async function metrics({ channel } = {}) {
  const where = channel ? 'WHERE c.channel = $1' : '';
  const params = channel ? [channel] : [];
  const { rows: [m] } = await query(`
    SELECT
      count(*)::int AS contacted,
      count(*) FILTER (WHERE c.last_customer_at IS NOT NULL)::int AS replied,
      count(*) FILTER (WHERE c.state = 'resolved')::int AS rescued,
      count(*) FILTER (WHERE c.state = 'rto')::int AS rto_confirmed,
      count(*) FILTER (WHERE c.state IN ('resolved','rto'))::int AS resolved,
      count(*) FILTER (WHERE c.state = 'opted_out')::int AS opted_out,
      count(*) FILTER (WHERE c.state = 'handed_to_ops' OR c.handled_by = 'human')::int AS with_ops,
      count(*) FILTER (WHERE c.state IN ('opened','collecting','confirming','writing'))::int AS in_progress,
      count(*) FILTER (WHERE c.state = 'closed')::int AS closed,
      count(*) FILTER (WHERE c.reminder_sent_at IS NOT NULL)::int AS reminded,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM c.resolved_at - c.created_at))
        FILTER (WHERE c.resolved_at IS NOT NULL) AS median_resolve_s,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM c.created_at - n.first_seen_at))
        FILTER (WHERE c.channel IN ('web','demo')) AS median_contact_s
    FROM conversation c JOIN ndr n ON n.ndr_id = c.ndr_id ${where}`, params);

  const { rows: byReason } = await query(`
    SELECT c.reason_code,
           count(*)::int AS contacted,
           count(*) FILTER (WHERE c.state = 'resolved')::int AS rescued,
           count(*) FILTER (WHERE c.state = 'rto')::int AS rto
      FROM conversation c ${where} GROUP BY 1 ORDER BY 2 DESC`, params);

  const { rows: byOutcome } = await query(`
    SELECT c.outcome->>'action' AS action, count(*)::int AS n
      FROM conversation c ${where ? `${where} AND` : 'WHERE'} c.outcome IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`, params);

  const { rows: [cost] } = await query(`
    SELECT COALESCE(sum(u.cost_usd), 0)::float AS usd, count(*)::int AS calls
      FROM llm_usage u ${channel ? 'JOIN conversation c ON c.id = u.conversation_id WHERE c.channel = $1' : ''}`, params);

  const { rows: [ndrs] } = await query(`SELECT count(*)::int AS total FROM ndr`);
  const { rows: [writes] } = await query(`
    SELECT count(*) FILTER (WHERE status='succeeded')::int AS ok,
           count(*) FILTER (WHERE status='pending')::int AS pending,
           count(*) FILTER (WHERE status='failed')::int AS rejected
      FROM tms_write`);

  const inr = cost.usd * USD_TO_INR;
  return {
    ndrs: ndrs.total,
    ...m,
    rescued_pct: m.contacted ? m.rescued / m.contacted : 0,
    reply_rate: m.contacted ? m.replied / m.contacted : 0,
    median_resolve_minutes: m.median_resolve_s != null ? m.median_resolve_s / 60 : null,
    median_contact_minutes: m.median_contact_s != null ? m.median_contact_s / 60 : null,
    llm: { calls: cost.calls, inr, inr_per_rescue: m.rescued ? inr / m.rescued : null },
    tms_writes: writes,
    by_reason: byReason,
    by_outcome: byOutcome,
  };
}
