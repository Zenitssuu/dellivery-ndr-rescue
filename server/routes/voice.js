// Twilio voice webhooks. Twilio fetches /answer when the customer picks up, then /turn after each
// thing they say; we answer with TwiML. The conversation's access token in the path scopes the
// webhook to one conversation (same as the chat link). If TWILIO_AUTH_TOKEN is set, Twilio's request
// signature is checked as well.
import express, { Router } from 'express';
import twilio from 'twilio';
import { query } from '../db/index.js';
import { addTimeline } from '../lib/timeline.js';
import { handleCustomerMessage, addMessage, brandConfig, loadConversation } from '../agent/service.js';
import { clientFor } from '../tms/tenants.js';
import { publicBaseUrl } from '../voice/calls.js';
import { voiceOpening, voiceLine, speakable, voiceFor, digitsToText } from '../voice/speech.js';

export const voiceRouter = Router();
voiceRouter.use(express.urlencoded({ extended: false }));

const MAX_TURNS = 8;
const ACTIVE = ['opened', 'collecting', 'confirming'];
const DONE = ['resolved', 'rto', 'opted_out', 'closed'];

voiceRouter.use((req, res, next) => {
  const authToken = (process.env.TWILIO_AUTH_TOKEN || '').trim();
  if (!authToken) return next();
  const ok = twilio.validateRequest(authToken, req.get('X-Twilio-Signature') || '', `${publicBaseUrl()}${req.originalUrl}`, req.body || {});
  return ok ? next() : res.status(403).send('bad signature');
});

async function convByToken(token) {
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(token)) return null;
  const { rows: [c] } = await query('SELECT id FROM conversation WHERE access_token=$1', [token]);
  return c ? loadConversation(c.id) : null;
}

function twiml(res, build) {
  const vr = new twilio.twiml.VoiceResponse();
  build(vr);
  res.type('text/xml').send(vr.toString());
}

const say = (node, text, lang) => {
  const v = voiceFor(lang);
  node.say({ voice: v.voice, language: v.language }, text);
};

function gather(vr, req, lang, { callId, miss = 0 }, sayText) {
  const g = vr.gather({
    input: 'speech dtmf',
    language: voiceFor(lang).speech,
    speechTimeout: 'auto',
    timeout: 6,
    numDigits: 1,
    actionOnEmptyResult: true,
    method: 'POST',
    action: `${publicBaseUrl()}/api/voice/${req.params.token}/turn?call=${callId}&miss=${miss}`,
  });
  if (sayText) say(g, sayText, lang);
}

function openingKey(conv, brand) {
  if (conv.reason_code === 'COD_NOT_READY' && !brand.allowed_actions.includes('prepaid')) return 'COD_NOT_READY_CASH';
  return conv.reason_code;
}

// What the agent says when the customer picks up (Twilio call or the browser phone). A customer who
// was parked with the ops desk for not replying comes back to the bot by answering.
// Returns { text, lang, end } where end means "say this and hang up".
export async function beginCall({ conv, ndr }, via) {
  const lang = conv.language;
  await addTimeline({ tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'CALL_ANSWERED', detail: { via } });
  if (DONE.includes(conv.state)) return { text: voiceLine('goodbye', lang), lang, end: true };
  if (conv.handled_by === 'human') return { text: voiceLine('with_team', lang), lang, end: true };
  if (conv.state === 'handed_to_ops') {
    const back = conv.pending ? 'confirming' : 'collecting';
    await query(`UPDATE conversation SET state=$2, updated_at=now() WHERE id=$1`, [conv.id, back]);
    await addTimeline({ tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'RETURNED_TO_BOT', detail: { via } });
    conv = { ...conv, state: back };
  }
  const brand = await brandConfig(conv.brand);
  const ctx = { name: String(ndr.customer?.name || '').split(/\s+/)[0] || '', brand: conv.brand, item: ndr.items?.[0]?.name || 'your order' };
  let text;
  if (conv.state === 'confirming' || conv.last_customer_at) {
    // Mid-conversation: greet, then repeat the bot's last question.
    const { rows: [last] } = await query(`SELECT text FROM message WHERE conversation_id=$1 AND role='agent' AND coalesce(meta->>'key','') NOT IN ('reminder','voice.opening') ORDER BY id DESC LIMIT 1`, [conv.id]);
    text = `${voiceLine('greeting', lang, ctx)} ${speakable(last?.text || '', lang)}`;
  } else {
    text = voiceOpening(openingKey(conv, brand), lang, ctx);
  }
  await addMessage(conv.id, 'agent', text, { key: 'voice.opening', via });
  return { text, lang, end: false };
}

voiceRouter.post('/:token/answer', async (req, res, next) => {
  try {
    const loaded = await convByToken(req.params.token);
    const callId = Number(req.query.call) || 0;
    if (!loaded) return twiml(res, (vr) => vr.hangup());
    await query(`UPDATE voice_call SET status='in-progress', updated_at=now() WHERE id=$1 AND conversation_id=$2`, [callId, loaded.conv.id]);
    const { text, lang, end } = await beginCall(loaded, 'voice');
    twiml(res, (vr) => {
      if (end) { say(vr, text, lang); return vr.hangup(); }
      gather(vr, req, lang, { callId }, text);
      vr.redirect({ method: 'POST' }, `${publicBaseUrl()}/api/voice/${req.params.token}/turn?call=${callId}&miss=0`);
    });
  } catch (e) { next(e); }
});

voiceRouter.post('/:token/turn', async (req, res, next) => {
  try {
    const loaded = await convByToken(req.params.token);
    const callId = Number(req.query.call) || 0;
    const miss = Number(req.query.miss) || 0;
    if (!loaded) return twiml(res, (vr) => vr.hangup());
    const { conv } = loaded;
    let lang = conv.language;
    const text = String(req.body?.SpeechResult || '').trim() || digitsToText(String(req.body?.Digits || ''), lang);

    if (!text) {
      if (miss >= 1) return twiml(res, (vr) => { say(vr, voiceLine('no_input', lang), lang); vr.hangup(); });
      return twiml(res, (vr) => {
        gather(vr, req, lang, { callId, miss: miss + 1 }, voiceLine('retry', lang));
        vr.redirect({ method: 'POST' }, `${publicBaseUrl()}/api/voice/${req.params.token}/turn?call=${callId}&miss=${miss + 1}`);
      });
    }

    const { rows: [vc] } = await query(`UPDATE voice_call SET turns = turns + 1, updated_at=now() WHERE id=$1 AND conversation_id=$2 RETURNING turns`, [callId, conv.id]);
    const out = await handleCustomerMessage({ conversationId: conv.id, text: text.slice(0, 500), clientFor, via: 'voice' });
    lang = out.language || lang;
    const spoken = (out.messages || []).map((m) => speakable(m.text, lang)).join(' ');
    const { rows: [now] } = await query('SELECT state, handled_by FROM conversation WHERE id=$1', [conv.id]);

    twiml(res, (vr) => {
      if (DONE.includes(now.state)) {
        if (spoken) say(vr, spoken, lang);
        say(vr, voiceLine('goodbye', lang), lang);
        return vr.hangup();
      }
      if (!ACTIVE.includes(now.state) || now.handled_by === 'human' || (vc?.turns || 0) >= MAX_TURNS) {
        if (spoken) say(vr, spoken, lang);
        say(vr, voiceLine('with_team', lang), lang);
        return vr.hangup();
      }
      gather(vr, req, lang, { callId }, spoken || voiceLine('retry', lang));
      vr.redirect({ method: 'POST' }, `${publicBaseUrl()}/api/voice/${req.params.token}/turn?call=${callId}&miss=0`);
    });
  } catch (e) { next(e); }
});

const FINAL = new Set(['completed', 'busy', 'no-answer', 'failed', 'canceled']);

voiceRouter.post('/:token/status', async (req, res, next) => {
  try {
    const loaded = await convByToken(req.params.token);
    const callId = Number(req.query.call) || 0;
    if (!loaded) return res.sendStatus(204);
    const { conv } = loaded;
    const status = String(req.body?.CallStatus || '').slice(0, 20);
    const duration = Number(req.body?.CallDuration) || null;
    const { rows: [vc] } = await query(
      `UPDATE voice_call SET status=$3, duration_s=COALESCE($4, duration_s), updated_at=now() WHERE id=$1 AND conversation_id=$2 RETURNING trigger, turns`,
      [callId, conv.id, status, duration]);
    if (vc && FINAL.has(status)) {
      await addTimeline({ tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'CALL_ENDED', detail: { status, duration_s: duration, turns: vc.turns } });
      // The automatic call didn't settle it: back to the ops desk, which is where it was before the call.
      if (vc.trigger === 'no_reply' && ACTIVE.includes(conv.state) && conv.handled_by === 'bot') {
        await query(`UPDATE conversation SET state='handed_to_ops', updated_at=now() WHERE id=$1`, [conv.id]);
        await addTimeline({ tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'HANDED_TO_OPS', detail: { why: 'call_ended_unresolved' } });
      }
    }
    res.sendStatus(204);
  } catch (e) { next(e); }
});
