// Test hooks for the organisers' automated grader. Paths and shapes are fixed by the brief:
//   POST /api/eval/conversations              {awb, tms_api_key} -> {conversation_id, messages:[{text}]}
//   POST /api/eval/conversations/:id/messages {text}             -> {messages:[{text}]}
// Enabled only when EVAL_HOOKS_ENABLED=true.
import { Router } from 'express';
import { clientForKey, clientFor } from '../tms/tenants.js';
import { startConversation, handleCustomerMessage } from '../agent/service.js';

export const evalRouter = Router();

evalRouter.use((req, res, next) => {
  if (process.env.EVAL_HOOKS_ENABLED !== 'true') return res.status(404).json({ error: 'not_found' });
  next();
});

evalRouter.post('/conversations', async (req, res, next) => {
  try {
    const { awb, tms_api_key: apiKey } = req.body || {};
    if (!awb || !apiKey) return res.status(400).json({ error: 'awb and tms_api_key are required' });
    const client = await clientForKey(String(apiKey), { label: 'eval' });
    const out = await startConversation({ client, awb: String(awb), channel: 'eval' });
    if (out.error) return res.status(404).json({ error: out.error });
    res.json({ conversation_id: out.conversation.id, messages: out.messages });
  } catch (err) { next(err); }
});

evalRouter.post('/conversations/:id/messages', async (req, res, next) => {
  try {
    const text = req.body?.text;
    if (typeof text !== 'string') return res.status(400).json({ error: 'text is required' });
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const out = await handleCustomerMessage({ conversationId: req.params.id, text, clientFor });
    if (out.error) return res.status(404).json({ error: out.error });
    res.json({ messages: out.messages });
  } catch (err) { next(err); }
});
