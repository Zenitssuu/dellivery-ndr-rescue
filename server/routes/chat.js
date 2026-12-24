// Customer chat (the WhatsApp-style page). The unguessable token in the link is the only credential,
// like a tracking link; it exposes this one conversation and nothing else.
import { Router } from 'express';
import { query } from '../db/index.js';
import { handleCustomerMessage } from '../agent/service.js';
import { clientFor } from '../tms/tenants.js';

export const chatRouter = Router();

const hits = new Map();
function rateLimited(key, max = 20, windowMs = 60_000) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  hits.set(key, arr);
  return arr.length > max;
}

async function byToken(token) {
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(token)) return null;
  const { rows: [c] } = await query(
    `SELECT c.id, c.brand, c.state, c.handled_by, c.language, n.items, n.cod_amount, n.customer->>'name' AS name
       FROM conversation c JOIN ndr n ON n.ndr_id = c.ndr_id WHERE c.access_token = $1`, [token]);
  return c || null;
}

chatRouter.get('/:token', async (req, res, next) => {
  try {
    const c = await byToken(req.params.token);
    if (!c) return res.status(404).json({ error: 'not_found' });
    const after = Number(req.query.after) || 0;
    const { rows } = await query(
      `SELECT id, role, text, created_at FROM message WHERE conversation_id=$1 AND id > $2 ORDER BY id`, [c.id, after]);
    res.json({
      brand: c.brand,
      first_name: String(c.name || '').split(/\s+/)[0],
      item: c.items?.[0]?.name || null,
      state: c.state,
      with_human: c.handled_by === 'human' || c.state === 'handed_to_ops',
      messages: rows.map((m) => ({ id: Number(m.id), from: m.role === 'customer' ? 'customer' : m.role === 'ops' ? 'support' : 'bot', text: m.text, at: m.created_at })),
    });
  } catch (e) { next(e); }
});

chatRouter.post('/:token/messages', async (req, res, next) => {
  try {
    const c = await byToken(req.params.token);
    if (!c) return res.status(404).json({ error: 'not_found' });
    if (rateLimited(req.params.token)) return res.status(429).json({ error: 'slow_down' });
    const text = String(req.body?.text || '').trim().slice(0, 1000);
    if (!text) return res.status(400).json({ error: 'text is required' });
    const out = await handleCustomerMessage({ conversationId: c.id, text, clientFor });
    res.json({ ok: true, state: out.state });
  } catch (e) { next(e); }
});
