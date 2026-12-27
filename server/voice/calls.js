// Outbound voice (bonus): when a customer ignores the chat and the reminder, call them once.
// The call runs the same agent as the chat: Twilio's speech recognition turns what they say into
// text, handleCustomerMessage decides and writes to the TMS, and the reply is read back. So a call
// can book a slot, fix an address or opt out exactly like a chat message, with the same safety.
//
// Guard rails:
//  - one call per conversation for the automatic path (ops may call again by hand)
//  - calling hours (default 9:00-20:00 IST) for automatic calls
//  - a daily cap on automatic calls (VOICE_MAX_AUTO_CALLS_PER_DAY)
//  - opt-out is checked before every call; saying "stop" on the call opts out
//  - TWILIO_VERIFIED_TO_NUMBER: on a Twilio trial every call goes to this one verified number.
//    Sandbox customers' numbers are not real, so the demo never dials them.
import twilio from 'twilio';
import { query } from '../db/index.js';
import { addTimeline } from '../lib/timeline.js';
import { optedOutFor, loadConversation } from '../agent/service.js';

const env = (k) => (process.env[k] || '').trim().replace(/^"|"$/g, '');

export function publicBaseUrl() {
  return (env('PUBLIC_BASE_URL') || env('RENDER_EXTERNAL_URL')).replace(/\/$/, '');
}

export function voiceConfigured() {
  return Boolean(env('TWILIO_ACCOUNT_SID') && env('TWILIO_API_KEY_SID') && env('TWILIO_API_KEY_SECRET') && env('TWILIO_FROM_NUMBER') && publicBaseUrl())
    && process.env.VOICE_ENABLED !== 'false';
}

let cached;
function client() {
  cached ||= twilio(env('TWILIO_API_KEY_SID'), env('TWILIO_API_KEY_SECRET'), { accountSid: env('TWILIO_ACCOUNT_SID') });
  return cached;
}

function e164India(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.length === 10) return `+91${d}`;
  if (d.length === 12 && d.startsWith('91')) return `+${d}`;
  return `+${d}`;
}
const mask = (p) => (p ? `${p.slice(0, 3)}xxxxxx${p.slice(-2)}` : '');

export function withinCallingHours(now = new Date()) {
  const [from, to] = (process.env.VOICE_CALL_HOURS || '9-20').split('-').map(Number);
  const istHour = new Date(now.getTime() + 330 * 60_000).getUTCHours();
  return istHour >= from && istHour < to;
}

// Only these four: a Twilio trial refuses the whole request if it carries anything else (method,
// timeout, statusCallbackEvent...). Twilio's defaults are what we want: POST, and a status callback
// when the call ends.
export function callParams({ to, from, base, callId }) {
  return { to, from, url: `${base}/answer?call=${callId}`, statusCallback: `${base}/status?call=${callId}` };
}

// Returns { ok, call_sid } or { ok:false, reason }.
export async function placeCall(conversationId, { trigger }) {
  if (!voiceConfigured()) return { ok: false, reason: 'voice_not_configured' };
  const loaded = await loadConversation(conversationId);
  if (!loaded) return { ok: false, reason: 'not_found' };
  const { conv, ndr } = loaded;
  if (await optedOutFor({ channel: conv.channel, tenantId: conv.tenant_id, awb: conv.awb, phone: ndr.customer?.phone })) return { ok: false, reason: 'opted_out' };
  if (['resolved', 'rto', 'opted_out', 'closed'].includes(conv.state)) return { ok: false, reason: 'conversation_closed' };

  if (trigger === 'no_reply') {
    if (process.env.VOICE_AUTO_CALLS === 'false') return { ok: false, reason: 'auto_calls_off' };
    if (!withinCallingHours()) return { ok: false, reason: 'outside_calling_hours' };
    const { rows: [{ n }] } = await query(`SELECT count(*)::int AS n FROM voice_call WHERE trigger='no_reply' AND created_at > now() - interval '24 hours'`);
    if (n >= Number(process.env.VOICE_MAX_AUTO_CALLS_PER_DAY || 3)) return { ok: false, reason: 'daily_cap' };
    const { rows: prior } = await query(`SELECT 1 FROM voice_call WHERE conversation_id=$1 AND trigger='no_reply'`, [conv.id]);
    if (prior.length) return { ok: false, reason: 'already_called' };
  }

  const to = env('TWILIO_VERIFIED_TO_NUMBER') || e164India(ndr.customer?.phone);
  if (!to) return { ok: false, reason: 'no_number' };
  const { rows: [row] } = await query(
    `INSERT INTO voice_call (conversation_id, trigger, to_masked) VALUES ($1,$2,$3) RETURNING id`, [conv.id, trigger, mask(to)]);
  const base = `${publicBaseUrl()}/api/voice/${conv.access_token}`;
  try {
    const call = await client().calls.create(callParams({ to, from: env('TWILIO_FROM_NUMBER'), base, callId: row.id }));
    await query(`UPDATE voice_call SET provider_sid=$2, status=$3, updated_at=now() WHERE id=$1`, [row.id, call.sid, call.status || 'queued']);
    await addTimeline({ tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'CALL_PLACED', detail: { trigger, to: mask(to) } });
    return { ok: true, call_sid: call.sid, id: Number(row.id) };
  } catch (err) {
    await query(`UPDATE voice_call SET status='failed', error=$2, updated_at=now() WHERE id=$1`, [row.id, String(err.message).slice(0, 300)]);
    await addTimeline({ tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'CALL_FAILED', detail: { trigger, error: String(err.message).slice(0, 120) } });
    return { ok: false, reason: 'twilio_error', error: err.message };
  }
}

// Hook for the reminder job: a customer stayed silent after the reminder.
export async function callNonResponder(conv) {
  const r = await placeCall(conv.id, { trigger: 'no_reply' });
  if (!r.ok && r.reason !== 'voice_not_configured' && r.reason !== 'auto_calls_off') {
    await addTimeline({ tenantId: conv.tenant_id, awb: conv.awb, conversationId: conv.id, type: 'CALL_SKIPPED', detail: { why: r.reason } });
  }
  return r;
}
