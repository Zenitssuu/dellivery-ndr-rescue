// Ops console API (auth required): live list with filters, conversation view, human takeover,
// manual actions, metrics, per-brand config, and a "simulate NDR" helper for demos.
import { Router } from 'express';
import { query } from '../db/index.js';
import { resolveCity } from '../lib/cities.js';
import { login, requireOps } from '../lib/auth.js';
import { metrics } from '../ops/metrics.js';
import { clientFor, mainTenant } from '../tms/tenants.js';
import { performWrite } from '../tms/writes.js';
import { upsertNdr } from '../tms/ingest.js';
import { addTimeline, getTimeline } from '../lib/timeline.js';
import { startConversation, loadConversation, withLock, brandConfig } from '../agent/service.js';
import { pendingToWrite, afterWrite } from '../agent/engine.js';
import { validateSlot, SLOTS } from '../lib/dates.js';
import { placeCall, voiceConfigured } from '../voice/calls.js';

export const opsRouter = Router();
export const demoRouter = Router();

opsRouter.post('/login', (req, res) => {
  const token = login(req.body?.email, req.body?.password);
  if (!token) return res.status(401).json({ error: 'invalid_credentials' });
  res.json({ token, email: String(req.body.email).toLowerCase() });
});

opsRouter.use(requireOps);

opsRouter.get('/metrics', async (req, res, next) => {
  try { res.json(await metrics({ channel: req.query.channel || null })); } catch (e) { next(e); }
});

const STATES = ['opened', 'collecting', 'confirming', 'writing', 'resolved', 'rto', 'opted_out', 'closed', 'handed_to_ops'];

opsRouter.get('/conversations', async (req, res, next) => {
  try {
    const where = [];
    const params = [];
    const add = (sql, v) => { params.push(v); where.push(sql.replace(/[?§]/g, `$${params.length}`)); };
    if (req.query.state && STATES.includes(req.query.state)) add('c.state = ?', req.query.state);
    if (req.query.attention === '1') where.push(`(c.state IN ('handed_to_ops','writing') OR c.handled_by = 'human')`);
    if (req.query.reason) add('c.reason_code = ?', req.query.reason);
    if (req.query.brand) add('c.brand = ?', req.query.brand);
    if (req.query.language) add('c.language = ?', req.query.language);
    if (req.query.channel) add('c.channel = ?', req.query.channel);
    if (req.query.q) add(`(c.awb ILIKE ? OR n.customer->>'name' ILIKE ?)`.replace('?', '§').replace('?', '§'), `%${req.query.q}%`);
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const offset = Number(req.query.offset) || 0;
    const sql = `
      SELECT c.id, c.awb, c.brand, c.reason_code, c.channel, c.language, c.state, c.handled_by, c.outcome,
             c.created_at, c.updated_at, c.reminder_sent_at, c.resolved_at,
             n.customer->>'name' AS customer_name, n.address->>'city' AS city, n.cod_amount,
             (SELECT json_build_object('role', m.role, 'text', left(m.text, 140), 'at', m.created_at)
                FROM message m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_message
        FROM conversation c JOIN ndr n ON n.ndr_id = c.ndr_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY c.updated_at DESC LIMIT ${limit} OFFSET ${offset}`;
    const { rows } = await query(sql, params);
    const { rows: [{ total }] } = await query(`SELECT count(*)::int AS total FROM conversation c JOIN ndr n ON n.ndr_id = c.ndr_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`, params);
    res.json({ total, rows });
  } catch (e) { next(e); }
});

opsRouter.get('/conversations/:id', async (req, res, next) => {
  try {
    const loaded = await loadConversation(req.params.id);
    if (!loaded) return res.status(404).json({ error: 'not_found' });
    const { conv, ndr } = loaded;
    const [{ rows: messages }, timeline, { rows: writes }, { rows: [cost] }, { rows: calls }] = await Promise.all([
      query('SELECT id, role, text, meta, created_at FROM message WHERE conversation_id=$1 ORDER BY id', [conv.id]),
      getTimeline({ tenantId: conv.tenant_id, awb: conv.awb }),
      query('SELECT action, payload, status, attempts, last_error, idempotency_key, created_at, updated_at FROM tms_write WHERE tenant_id=$1 AND awb=$2 ORDER BY id', [conv.tenant_id, conv.awb]),
      query('SELECT COALESCE(sum(cost_usd),0)::float AS usd, count(*)::int AS calls FROM llm_usage WHERE conversation_id=$1', [conv.id]),
      query('SELECT id, trigger, to_masked, status, duration_s, turns, error, created_at FROM voice_call WHERE conversation_id=$1 ORDER BY id', [conv.id]),
    ]);
    // Console never needs the full number: ops reach the customer through this chat (or the voice bridge).
    const phone = String(ndr.customer?.phone || '');
    const safeNdr = { ...ndr, customer: { ...ndr.customer, phone: phone ? `${phone.slice(0, 2)}xxxxxx${phone.slice(-2)}` : '' } };
    res.json({ conversation: { ...conv, access_token: undefined, phone_hash: undefined }, chat_path: `/c/${conv.access_token}`, ndr: safeNdr, messages, timeline, writes, llm: cost, calls, voice_enabled: voiceConfigured(), brand: await brandConfig(conv.brand) });
  } catch (e) { next(e); }
});

// Live shipment state straight from the TMS (on demand: it spends rate budget).
opsRouter.get('/conversations/:id/tms', async (req, res, next) => {
  try {
    const loaded = await loadConversation(req.params.id);
    if (!loaded) return res.status(404).json({ error: 'not_found' });
    const client = await clientFor(loaded.conv.tenant_id);
    res.json(await client.getShipment(loaded.conv.awb));
  } catch (e) { next(e); }
});

// Ring the customer now (bonus voice). The bot runs the call; a human who has taken over must release first.
opsRouter.post('/conversations/:id/call', async (req, res, next) => {
  try {
    const loaded = await loadConversation(req.params.id);
    if (!loaded) return res.status(404).json({ error: 'not_found' });
    if (loaded.conv.handled_by === 'human') return res.status(409).json({ error: 'release_to_bot_first' });
    const r = await placeCall(req.params.id, { trigger: 'ops' });
    if (!r.ok) return res.status(r.reason === 'twilio_error' ? 502 : 409).json({ error: r.reason, detail: r.error });
    res.json(r);
  } catch (e) { next(e); }
});

opsRouter.post('/conversations/:id/takeover', async (req, res, next) => {
  try {
    await withLock(req.params.id, async () => {
      const { rows: [c] } = await query(`UPDATE conversation SET handled_by='human', updated_at=now() WHERE id=$1 RETURNING tenant_id, awb`, [req.params.id]);
      if (c) await addTimeline({ tenantId: c.tenant_id, awb: c.awb, conversationId: req.params.id, type: 'HUMAN_TAKEOVER', detail: { by: req.user.sub } });
    });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

opsRouter.post('/conversations/:id/release', async (req, res, next) => {
  try {
    await withLock(req.params.id, async () => {
      const { rows: [c] } = await query(
        `UPDATE conversation SET handled_by='bot', state = CASE WHEN state='handed_to_ops' THEN 'collecting' ELSE state END, unclear_count=0, updated_at=now()
          WHERE id=$1 RETURNING tenant_id, awb`, [req.params.id]);
      if (c) await addTimeline({ tenantId: c.tenant_id, awb: c.awb, conversationId: req.params.id, type: 'RETURNED_TO_BOT', detail: { by: req.user.sub } });
    });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// Humans can say anything, but we stop them from making the promises brands bill us for.
const PROMISE = /\b(discount|refund|cashback|cash back|free delivery|deliver(y)? (for )?free|waive|coupon|\d+\s?% ?off)\b|छूट|रिफ़ंड|तள்ளுபடி|தள்ளுபடி/i;

opsRouter.post('/conversations/:id/messages', async (req, res, next) => {
  try {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'text is required' });
    if (PROMISE.test(text) && !req.body?.override) {
      return res.status(409).json({ error: 'possible_promise', message: 'This mentions a discount, refund or free delivery. Brands do not allow promises like this. Send anyway only if you are not promising one.' });
    }
    await withLock(req.params.id, async () => {
      const { rows: [c] } = await query(`UPDATE conversation SET handled_by='human', last_agent_at=now(), updated_at=now() WHERE id=$1 AND state <> 'opted_out' RETURNING tenant_id, awb`, [req.params.id]);
      if (!c) { const e = new Error('conversation not found or opted out'); e.status = 409; throw e; }
      await query('INSERT INTO message (conversation_id, role, text, meta) VALUES ($1,$2,$3,$4)', [req.params.id, 'ops', text, { by: req.user.sub }]);
      await addTimeline({ tenantId: c.tenant_id, awb: c.awb, conversationId: req.params.id, type: 'OPS_MESSAGE', detail: { by: req.user.sub } });
    });
    res.json({ ok: true });
  } catch (e) {
    if (e.status === 409) return res.status(409).json({ error: e.message });
    next(e);
  }
});

// Ops books the outcome directly (same idempotent write path as the bot).
opsRouter.post('/conversations/:id/actions', async (req, res, next) => {
  try {
    const b = req.body || {};
    let pending;
    if (b.action === 'reattempt') {
      if (!SLOTS.includes(b.slot) || !validateSlot({ date: b.date, slot: b.slot }).ok) return res.status(422).json({ error: 'date must be today..+3 days (IST), not Sunday; slot morning|afternoon|evening' });
      pending = { action: 'reattempt', date: b.date, slot: b.slot };
    } else if (b.action === 'address') {
      if (!b.line1 || !/^[1-9]\d{5}$/.test(String(b.pincode || ''))) return res.status(422).json({ error: 'line1 and a 6-digit pincode are required' });
      pending = { action: 'address', line1: b.line1, landmark: b.landmark || null, pincode: String(b.pincode) };
    } else if (b.action === 'prepaid') pending = { action: 'prepaid' };
    else if (b.action === 'rto') pending = { action: 'rto', reason: b.reason || 'ops_confirmed' };
    else return res.status(400).json({ error: 'unknown action' });

    const out = await withLock(req.params.id, async () => {
      const { conv, ndr } = await loadConversation(req.params.id);
      const client = await clientFor(conv.tenant_id);
      if (pending.action === 'address') {
        const pin = await client.checkPincode(pending.pincode);
        if (!pin.valid || pin.serviceable === false) return { status: 422, body: { error: `pincode ${pending.pincode} is not serviceable` } };
        pending.city = resolveCity({ pincode: pending.pincode, stated: b.city, onFile: ndr.address || {} });
        if (!pending.city) return { status: 422, body: { error: `enter the city for pincode ${pending.pincode}` } };
      }
      const write = pendingToWrite(pending);
      const result = await performWrite({ client, awb: conv.awb, action: write.action, payload: write.payload, conversationId: conv.id });
      await addTimeline({ tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'OPS_ACTION', detail: { by: req.user.sub, action: pending.action, ok: result.ok } });
      if (!result.ok) return { status: result.rejected ? 422 : 503, body: { error: result.message || 'TMS write failed', pending: result.pending } };
      const snap = { brand: conv.brand, item: ndr.items?.[0]?.name, cod: Number(ndr.cod_amount), customerFirstName: String(ndr.customer?.name || '').split(/\s+/)[0], now: new Date() };
      const d = afterWrite(snap, { replies: [], events: [], language: conv.language, pending, draft: conv.draft, write }, result);
      if (conv.state !== 'opted_out') {
        for (const r of d.replies) await query('INSERT INTO message (conversation_id, role, text, meta) VALUES ($1,$2,$3,$4)', [conv.id, 'agent', r.text, { key: r.key, by: req.user.sub }]);
      }
      await query(`UPDATE conversation SET state = CASE WHEN state='opted_out' THEN state ELSE $2 END, outcome=$3, intent=$4, pending=NULL,
                     resolved_at=COALESCE(resolved_at, now()), last_agent_at=now(), updated_at=now() WHERE id=$1`,
        [conv.id, d.state, d.outcome, pending.action]);
      return { status: 200, body: { ok: true, deduped: result.deduped || false, state: d.state } };
    });
    res.status(out.status).json(out.body);
  } catch (e) { next(e); }
});

opsRouter.get('/shipments/:awb/timeline', async (req, res, next) => {
  try {
    const { rows } = await query('SELECT tenant_id FROM conversation WHERE awb=$1 LIMIT 1', [req.params.awb]);
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    res.json(await getTimeline({ tenantId: rows[0].tenant_id, awb: req.params.awb }));
  } catch (e) { next(e); }
});

// ---------- brand config (G2) ----------
opsRouter.get('/brands', async (_req, res, next) => {
  try {
    const { rows } = await query(`
      SELECT b.brand, COALESCE(c.tone, 'friendly') AS tone,
             COALESCE(c.allowed_actions, ARRAY['reattempt','address_update','prepaid','rto']) AS allowed_actions,
             COALESCE(c.languages, ARRAY['en','hi','hinglish','ta']) AS languages,
             (c.brand IS NOT NULL) AS customised
        FROM (SELECT DISTINCT brand FROM ndr UNION SELECT brand FROM brand_config) b
        LEFT JOIN brand_config c ON c.brand = b.brand ORDER BY b.brand`);
    res.json(rows);
  } catch (e) { next(e); }
});

const ACTIONS = ['reattempt', 'address_update', 'prepaid', 'rto'];
const LANGS = ['en', 'hi', 'hinglish', 'ta'];
const TONES = ['friendly', 'formal', 'concise'];
opsRouter.put('/brands/:brand', async (req, res, next) => {
  try {
    const tone = TONES.includes(req.body?.tone) ? req.body.tone : 'friendly';
    const actions = (req.body?.allowed_actions || []).filter((a) => ACTIONS.includes(a));
    const langs = (req.body?.languages || []).filter((l) => LANGS.includes(l));
    if (!langs.includes('en')) langs.unshift('en'); // always keep a fallback language
    await query(`INSERT INTO brand_config (brand, tone, allowed_actions, languages) VALUES ($1,$2,$3,$4)
                 ON CONFLICT (brand) DO UPDATE SET tone=$2, allowed_actions=$3, languages=$4, updated_at=now()`,
      [req.params.brand, tone, actions, langs]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ---------- demo helper: create a fresh NDR in the TMS sandbox and open a chat for it ----------
const REASONS = ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY'];
// Public "try it as a customer" (landing page). Globally rate-limited: it spends TMS budget.
let demoHits = [];
demoRouter.post('/start', async (req, res, next) => {
  const now = Date.now();
  demoHits = demoHits.filter((t) => now - t < 60_000);
  if (demoHits.length >= Number(process.env.DEMO_PER_MINUTE || 6)) return res.status(429).json({ error: 'Too many demo chats right now, try again in a minute.' });
  demoHits.push(now);
  req.body = { ...req.body, customer_name: req.body?.customer_name || 'Guest' };
  return simulate(req, res, next);
});
opsRouter.post('/simulate', (req, res, next) => simulate(req, res, next));
async function simulate(req, res, next) {
  try {
    const client = await mainTenant();
    if (!client) return res.status(503).json({ error: 'TMS_API_KEY not configured' });
    const reason = REASONS.includes(req.body?.reason_code) ? req.body.reason_code : 'CUSTOMER_NOT_REACHABLE';
    const language = ['en', 'hi', 'hinglish', 'ta'].includes(req.body?.language) ? req.body.language : 'en';
    const name = String(req.body?.customer_name || 'Demo Customer').slice(0, 40);
    // The TMS only stores en/hi/ta. Hinglish is normally picked up from how the customer writes;
    // for the demo we store Hindi in the TMS and open the chat in Hinglish.
    const ndr = await client.createSandboxNdr({ reason_code: reason, language: language === 'hinglish' ? 'hi' : language, customer_name: name });
    await upsertNdr(client.tenantId, ndr);
    const { rows: [row] } = await query('SELECT * FROM ndr WHERE ndr_id=$1', [ndr.ndr_id]);
    const out = await startConversation({ client, ndr: row, channel: 'demo', language: language === 'hinglish' ? 'hinglish' : undefined });
    res.json({ conversation_id: out.conversation.id, chat_path: `/c/${out.conversation.access_token}`, awb: ndr.awb });
  } catch (e) { next(e); }
}
