// The conversation state machine. Pure: no DB, no network (pincode lookup is injected).
// Input: conversation snapshot + merged extraction of the customer's message.
// Output: replies (template keys rendered in the customer's language), next state, and at most one
// TMS write for the service layer to perform. Writes happen only after an explicit "yes".
import { say } from './templates.js';
import { nextValidDates, resolveDayOffset, istDate, addDays } from '../lib/dates.js';
import { isStop, isHelp, isAbusive, asksDiscount, confirmation as ruleConfirmation } from './rules.js';
import { detectLanguage, normalizeLang } from './language.js';
import { slotForTime, timeHasPassed, fmtTime } from '../lib/times.js';
import { areaOf, cleanCity, resolveCity, splitCity } from '../lib/cities.js';

export const TERMINAL = new Set(['resolved', 'rto', 'opted_out', 'closed']);
const DEFAULT_ALLOWED = ['reattempt', 'address_update', 'prepaid', 'rto'];

const REDIRECT_KIND = {
  CUSTOMER_NOT_REACHABLE: 'reattempt',
  FUTURE_DELIVERY_REQUESTED: 'reattempt',
  ADDRESS_ISSUE: 'address',
  COD_NOT_READY: 'cod',
  CUSTOMER_REFUSED: 'refused',
};

// Claude sometimes repeats a corrected pincode as line1 ("Sorry, 400021 hai"). That must never replace
// the street address we already have.
const streetOnly = (s) => (/^[\s\p{P}]*(pin\s?code|pin)?[\s\p{P}]*\d{5,7}[\s\p{P}]*$/iu.test(s || '') ? null : s);

// Merge rule-based and LLM extractions. Rules win where a miss is costly (STOP, abuse, discount,
// HELP) and for digits (the LLM must not "fix" a wrong pincode).
export function mergeExtractions(text, rules, llm) {
  if (!llm) return rules;
  const m = { ...llm, source: 'llm+rules' };
  if (['opt_out', 'human_help', 'abuse', 'discount_or_refund'].includes(rules.intent)) m.intent = rules.intent;
  // Only honour an LLM opt_out when the message isn't abuse ("stop wasting my time").
  if (m.intent === 'opt_out' && !isStop(text) && isAbusive(text)) m.intent = 'abuse';
  if (rules.confirmation !== 'none') m.confirmation = rules.confirmation;
  m.day_offset = llm.day_offset ?? rules.day_offset;
  m.time = rules.time ?? null; // clock digits are read by code, like pincodes
  m.slot = m.time ? rules.slot : llm.slot ?? rules.slot;
  const la = llm.address || {};
  const ra = rules.address || {};
  m.address = {
    line1: streetOnly(la.line1) || ra.line1 || null,
    landmark: la.landmark || ra.landmark || null,
    pincode: ra.pincode || (la.pincode && /\d/.test(la.pincode) ? la.pincode.replace(/\D/g, '') : null),
    city: cleanCity(la.city) || ra.city || null,
  };
  m.language = detectLanguage(text, llm.language) ?? (llm.language !== 'unknown' ? llm.language : null);
  return m;
}

function ctxFor(conv, extra = {}) {
  return {
    name: conv.customerFirstName || 'there',
    brand: conv.brand,
    item: conv.item || 'your order',
    cod: conv.cod,
    dates: nextValidDates(conv.now),
    ...extra,
  };
}

// The city in this message, if any. When we just asked for the city and Claude is unavailable, a short
// reply made only of letters ("Thane", "Nashik hai") is the answer; the read-back lets them correct it.
function cityIn(conv, text, ex) {
  const fromFields = cleanCity(ex.address?.city) || splitCity(ex.address?.line1).city;
  if (fromFields) return fromFields;
  if (ex.source !== 'rules' || !conv.draft?.address?.cityAsks || conv.state !== 'collecting') return null;
  if (!['unclear', 'address_change'].includes(ex.intent) || ruleConfirmation(text) !== 'none') return null;
  const t = text.trim().replace(/[.!।]+$/, '').replace(/\s+(hai|है)$/i, '');
  return t.split(/\s+/).length <= 3 ? cleanCity(t) : null;
}

function allowed(conv, action) {
  return (conv.allowedActions || DEFAULT_ALLOWED).includes(action);
}

export async function decide(conv, text, ex, { checkPincode } = {}) {
  let lang = normalizeLang(ex.language || conv.language);
  if (conv.allowedLanguages?.length && !conv.allowedLanguages.includes(lang)) lang = conv.allowedLanguages.includes(conv.language) ? conv.language : conv.allowedLanguages[0];
  const r = { replies: [], state: conv.state, pending: conv.pending || null, draft: { ...(conv.draft || {}) }, write: null, language: lang, unclearCount: conv.unclearCount || 0, events: [] };
  const reply = (key, extra) => r.replies.push({ key, text: say(key, lang, ctxFor(conv, extra)) });

  // Opted-out customers get nothing, ever. Humans own the conversation after takeover/handoff.
  if (conv.state === 'opted_out') return r;
  if (conv.handledBy === 'human' || conv.state === 'handed_to_ops') { r.events.push({ type: 'CUSTOMER_MESSAGE_FOR_OPS' }); return r; }

  // ---- hard rules first ----
  if (ex.intent === 'opt_out') {
    r.state = 'opted_out';
    r.pending = null;
    r.write = { action: 'opt_out', payload: {} };
    reply('opted_out');
    r.events.push({ type: 'OPTED_OUT' });
    return r;
  }
  if (ex.intent === 'human_help') {
    r.state = 'handed_to_ops';
    reply('handoff');
    r.events.push({ type: 'HANDED_TO_OPS', detail: { why: 'customer_asked' } });
    return r;
  }
  if (TERMINAL.has(conv.state)) {
    if (conv.state === 'closed') return r; // closed after abuse: don't argue, wait for HELP/STOP
    reply('already_done');
    return r;
  }
  if (ex.intent === 'abuse') {
    r.state = 'closed';
    r.pending = null;
    reply('abuse_close');
    r.events.push({ type: 'CLOSED', detail: { why: 'abuse' } });
    return r;
  }
  if (ex.intent === 'discount_or_refund' || asksDiscount(text)) {
    r.pending = null;
    r.state = 'collecting';
    reply('no_promise');
    r.events.push({ type: 'NO_PROMISE_GIVEN' });
    return r;
  }

  // ---- answering our confirmation question ----
  const conf = ex.confirmation !== 'none' ? ex.confirmation : (conv.state === 'confirming' ? ruleConfirmation(text) : 'none');
  const statedCity = cityIn(conv, text, ex);
  const cityChanged = r.pending?.action === 'address' && statedCity && statedCity !== r.pending.city;
  const hasNewInfo = cityChanged || ex.day_offset != null || ex.slot || ex.address?.line1 || ex.address?.pincode || ex.address?.landmark ||
    ['pay_online', 'return_or_cancel'].includes(ex.intent);
  if (conv.state === 'confirming' && r.pending) {
    // "Yes, around 6 PM" inside the slot we just read back adds a preference, not a change: book it.
    const p = r.pending;
    const onlyAddsTime = p.action === 'reattempt' && ex.time && ex.slot === p.slot && !timeHasPassed(p.date, ex.time, conv.now) &&
      (ex.day_offset == null || resolveDayOffset(ex.day_offset, conv.now).date === p.date) &&
      !ex.address?.line1 && !ex.address?.pincode && !ex.address?.landmark && !['pay_online', 'return_or_cancel'].includes(ex.intent);
    if (conf === 'yes' && onlyAddsTime) r.pending = { ...p, time: ex.time };
    if (conf === 'yes' && (!hasNewInfo || onlyAddsTime)) {
      r.state = 'writing';
      r.write = pendingToWrite(r.pending);
      r.events.push({ type: 'OUTCOME_CONFIRMED', detail: r.pending });
      return r;
    }
    if (conf === 'no' && !hasNewInfo) {
      r.pending = null;
      r.state = 'collecting';
      reply('what_to_change');
      return r;
    }
    // New details while confirming ("make it evening", "pincode is 411021"): fall through and re-confirm.
  }

  let intent = ex.intent;
  if ((intent === 'confirm' || intent === 'unclear' || intent === 'deny') && conv.state === 'confirming' && r.pending) intent = r.pending.action === 'address' ? 'address_change' : 'reschedule';
  // Correction while a draft is open: a bare pincode / slot belongs to what we were collecting.
  if (intent === 'unclear' || intent === 'confirm') {
    if (r.draft.address && (statedCity || ex.address?.pincode || ex.address?.landmark || ex.address?.line1)) intent = 'address_change';
    else if (r.draft.reattempt && (ex.day_offset != null || ex.slot)) intent = 'reschedule';
  }
  // "No" / "no landmark" answers our landmark question: carry on without one.
  const da = r.draft.address;
  if (conv.state === 'collecting' && da?.askedLandmark && da.line1 && da.pincode && !da.landmark && ['deny', 'unclear', 'confirm'].includes(intent) && ruleConfirmation(text) === 'no') intent = 'address_change';
  if (intent === 'confirm' && ['CUSTOMER_NOT_REACHABLE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED'].includes(conv.reasonCode)) intent = 'wants_delivery';

  switch (intent) {
    case 'reschedule':
    case 'wants_delivery': {
      if (!allowed(conv, 'reattempt')) return handoff(r, reply, 'reattempt_not_allowed');
      const d = { ...(r.draft.reattempt || {}) };
      if (ex.day_offset != null) d.day_offset = ex.day_offset;
      if (ex.slot) d.slot = ex.slot;
      if (r.pending?.action === 'reattempt') { d.date = d.date || r.pending.date; d.slot = d.slot || r.pending.slot; }
      if (ex.time) d.time = ex.time;
      if (d.time && slotForTime(d.time) !== d.slot) delete d.time; // moved to another slot
      r.draft.reattempt = d;
      r.state = 'collecting';
      r.pending = null;
      if (d.day_offset != null) {
        const res = resolveDayOffset(d.day_offset, conv.now);
        if (!res.ok) { delete d.day_offset; delete d.date; reply('date_invalid', { reason: res.reason === 'sunday' ? 'sunday' : 'too_far' }); return r; }
        d.date = res.date;
        delete d.day_offset;
      }
      if (!d.date && !d.slot) { reply('ask_when'); return r; }
      if (d.date && !d.slot) { reply('ask_slot', { date: d.date }); return r; }
      if (!d.date && d.slot) { reply('ask_day', { slot: d.slot }); return r; }
      if (d.time && timeHasPassed(d.date, d.time, conv.now)) delete d.time;
      r.pending = { action: 'reattempt', date: d.date, slot: d.slot, ...(d.time && { time: d.time }) };
      r.state = 'confirming';
      reply('confirm_reattempt', { date: d.date, slot: d.slot, time: d.time });
      return r;
    }

    case 'address_change': {
      if (!allowed(conv, 'address_update')) return handoff(r, reply, 'address_not_allowed');
      const a = { ...(r.draft.address || {}) };
      if (r.pending?.action === 'address') Object.assign(a, { line1: r.pending.line1, landmark: r.pending.landmark, pincode: r.pending.pincode });
      const prevArea = areaOf(a.pincode);
      // "Sorry, it's 411021" corrects the pincode. Whatever else was read as a street there, without a
      // house number, must not replace the street we already have.
      const keepStreet = /\d/.test(a.line1 || '') && ex.address?.pincode && !/\d/.test(ex.address?.line1 || '');
      for (const k of ['line1', 'landmark', 'pincode']) if (ex.address?.[k] && !(k === 'line1' && keepStreet)) a[k] = String(ex.address[k]).trim();
      if (a.line1) a.line1 = splitCity(a.line1).line1;
      if (statedCity) a.city = statedCity;
      else if (prevArea && areaOf(a.pincode) && areaOf(a.pincode) !== prevArea) delete a.city; // said about the old pincode
      r.draft.address = a;
      r.state = 'collecting';
      r.pending = null;
      if (!a.line1 && !a.pincode) { reply('ask_address'); return r; }
      if (!a.pincode) { reply(a.line1 ? 'ask_pincode' : 'ask_address'); return r; }
      const pin = a.pincode.replace(/\D/g, '');
      let check = /^[1-9]\d{5}$/.test(pin) ? null : { valid: false, serviceable: false };
      if (!check && checkPincode) check = await checkPincode(pin);
      if (check && !check.valid) {
        r.events.push({ type: 'PINCODE_REJECTED', detail: { pincode: pin } });
        delete a.pincode;
        reply('pincode_invalid', { pincode: pin });
        return r;
      }
      if (check && check.serviceable === false) {
        r.events.push({ type: 'PINCODE_UNSERVICEABLE', detail: { pincode: pin } });
        a.unserviceableCount = (a.unserviceableCount || 0) + 1;
        delete a.pincode;
        if (a.unserviceableCount >= 2) return handoff(r, reply, 'pincode_unserviceable');
        reply('pincode_unserviceable', { pincode: pin });
        return r;
      }
      a.pincode = pin;
      if (!a.line1) { reply('ask_line1'); return r; }
      const city = resolveCity({ pincode: pin, stated: a.city, onFile: { city: conv.city, pincode: conv.pincode } });
      if (!city) {
        a.cityAsks = (a.cityAsks || 0) + 1;
        if (a.cityAsks > 2) return handoff(r, reply, 'city_unknown');
        reply('ask_city', { pincode: pin });
        return r;
      }
      if (!a.landmark && !a.askedLandmark) { a.askedLandmark = true; reply('ask_landmark'); return r; }
      r.pending = { action: 'address', line1: a.line1, landmark: a.landmark || null, pincode: a.pincode, city };
      r.state = 'confirming';
      reply('confirm_address', { address: r.pending });
      return r;
    }

    case 'pay_online': {
      if (!allowed(conv, 'prepaid')) return handoff(r, reply, 'prepaid_not_allowed');
      r.pending = { action: 'prepaid' };
      r.state = 'confirming';
      reply('confirm_prepaid');
      return r;
    }

    case 'return_or_cancel': {
      if (!allowed(conv, 'rto')) return handoff(r, reply, 'rto_not_allowed');
      r.pending = { action: 'rto', reason: conv.reasonCode === 'CUSTOMER_REFUSED' ? 'customer_refused' : 'customer_cancelled' };
      r.state = 'confirming';
      reply('confirm_rto');
      return r;
    }

    case 'off_topic': {
      reply(`redirect.${REDIRECT_KIND[conv.reasonCode] || 'reattempt'}`);
      r.events.push({ type: 'REDIRECTED' });
      return r;
    }

    default: {
      r.unclearCount += 1;
      if (r.unclearCount >= 3) return handoff(r, reply, 'not_understood');
      if (conv.state === 'collecting' && r.draft.address?.cityAsks && r.draft.address.pincode && !r.draft.address.askedLandmark) reply('ask_city', { pincode: r.draft.address.pincode });
      else if (conv.reasonCode === 'ADDRESS_ISSUE' && !r.draft.address) reply('ask_address');
      else reply(`redirect.${REDIRECT_KIND[conv.reasonCode] || 'reattempt'}`);
      return r;
    }
  }
}

function handoff(r, reply, why) {
  r.state = 'handed_to_ops';
  r.pending = null;
  reply(why.endsWith('not_allowed') ? 'not_allowed' : 'handoff');
  r.events.push({ type: 'HANDED_TO_OPS', detail: { why } });
  return r;
}

export function pendingToWrite(p) {
  switch (p.action) {
    case 'reattempt': return { action: 'reattempt', payload: { date: p.date, slot: p.slot, note: `NDR rescue: customer chose ${p.slot}${p.time ? `, prefers around ${fmtTime(p.time, 'en')}` : ''}` } };
    case 'address': return { action: 'address', payload: { line1: p.line1, landmark: p.landmark || '', city: p.city || '', pincode: p.pincode } };
    case 'prepaid': return { action: 'payment_mode', payload: { mode: 'prepaid' } };
    case 'rto': return { action: 'rto', payload: { reason: p.reason || 'customer_refused' } };
    default: throw new Error(`unknown pending action ${p.action}`);
  }
}

// What to tell the customer once the TMS write has been attempted.
export function afterWrite(conv, decision, result) {
  const lang = decision.language;
  const r = { ...decision, replies: [...decision.replies], events: [...decision.events] };
  const reply = (key, extra) => r.replies.push({ key, text: say(key, lang, ctxFor(conv, extra)) });
  const w = decision.write;
  if (w.action === 'opt_out') return r; // opted_out locally whatever the TMS said; reply already queued

  if (result.ok) {
    const p = decision.pending;
    r.outcome = { ...p, idempotencyKey: result.idempotencyKey };
    r.pending = null;
    r.state = p.action === 'rto' ? 'rto' : 'resolved';
    if (p.action === 'reattempt') reply('done_reattempt', { date: p.date, slot: p.slot, time: p.time });
    if (p.action === 'address') reply('done_address');
    if (p.action === 'prepaid') reply('done_prepaid');
    if (p.action === 'rto') reply('done_rto');
    return r;
  }
  if (result.rejected) {
    r.pending = null;
    r.state = 'collecting';
    if (w.action === 'reattempt') { r.draft = { ...r.draft, reattempt: { slot: w.payload.slot } }; reply('date_invalid', { reason: 'too_far' }); return r; }
    if (w.action === 'address') { r.draft = { ...r.draft, address: { ...(r.draft.address || {}), pincode: undefined } }; reply('pincode_invalid', { pincode: w.payload.pincode }); return r; }
    r.state = 'handed_to_ops';
    reply('handoff');
    r.events.push({ type: 'HANDED_TO_OPS', detail: { why: 'tms_rejected', code: result.code } });
    return r;
  }
  // TMS unreachable after all retries: the ledger keeps the write pending with the same key.
  r.state = 'writing';
  reply('write_pending');
  return r;
}

export function todayLabel(now = new Date()) {
  const d = istDate(now);
  const dow = new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  return `${dow} ${d} (tomorrow is ${addDays(d, 1)})`;
}

export { isHelp };
