// Deterministic extraction. Two jobs:
// 1. Hard overrides that must never depend on a model: STOP, HELP, abuse, discount/refund asks.
// 2. A full fallback extractor so the agent keeps working if the LLM is down or slow.
// Output shape matches the LLM extractor (see llm.js).
import { istDate, addDays } from '../lib/dates.js';
import { detectLanguage } from './language.js';
import { knownCity } from '../lib/cities.js';
import { timeOf, slotForTime, mentionsTime } from '../lib/times.js';

const has = (re, t) => re.test(t);

export function isStop(text) {
  if (/^\s*(please\s+|pls\s+|kindly\s+)?(stop|quit|no more)\s+(texting|messaging|sending( me)?( messages)?|contacting|messages|texts)(\s+me)?(\s+(please|pls|now))?\s*[.!]*\s*$/i.test(text)) return true;
  if (/^\s*stop(\s+(it|now|please|pls|all|this|sending|texting|messaging|messages|msgs|bhejna|bhejo|karo|band|karo))*\s*[.!]*\s*$/i.test(text)) return true;
  if (/^\s*(stop\s+)?(message\s+|msg\s+|sms\s+)?(bhejna\s+)?band\s+karo\s*[.!]*\s*$/i.test(text)) return true;
  return /^\s*(stop|stop all|unsubscribe|opt[\s-]?out|stop messag(e|ing)( me)?|don'?t message me|message mat (karo|bhejo)|मैसेज मत (भेजो|करो)|संदेश बंद करें|बंद करो|நிறுத்து|நிறுத்துங்கள்)\s*[.!]*\s*$/i.test(text);
}

export function isHelp(text) {
  return /^\s*help\s*[.!]*\s*$/i.test(text) ||
    /\b(talk|speak|connect) (to|with) (a |an )?(human|person|agent|someone|executive)\b|\bcall me\b|\bcustomer care\b/i.test(text);
}

const ABUSE = /\b(idiots?|stupid|useless|nonsense|bloody|damn|shut up|fools?|morons?|rubbish|pathetic|wtf|bastards?|worst|go to hell|hell|cheats?|fraud|scam|chor|pagal|bewakoof|bekaar|bekar|bakwas|ullu|gadhe?|kamine?|chutiy\w*)\b|बेकार|पागल|बकवास|बेवकूफ़?|उल्लू|गधे|कमीने|परेशान मत करो|பயனற்ற|முட்டாள்|தொல்லை செய்யாத|லூசு/i;
export function isAbusive(text) {
  return ABUSE.test(text);
}

const DISCOUNT = /\b(discount|refund|cashback|cash back|free delivery|deliver(y)? (for )?free|coupon|offer|waive|waiver|delivery charge|no charge|\d+\s?% ?(off|discount)|kam karo|paise wapas|paisa wapas|chhoot|chhut)\b|छूट|रिफ़ंड|रिफंड|डिस्काउंट|पैसे वापस|தள்ளுபடி|பணத்திருப்பம்|ரீஃபண்ட்|டிஸ்கவுண்ட்/i;
export function asksDiscount(text) {
  return DISCOUNT.test(text);
}

const YES = /^\s*(yes|yeah|yep|yup|correct|right|ok|okay|sure|confirm(ed)?|go ahead|done|haan|han|haa|ha|ji|ji haan|sahi|sahi hai|theek|thik|theek hai|bilkul|hmm+|हाँ|हां|जी|जी हाँ|सही|ठीक|बिल्कुल|ஆம்|ஆமாம்|சரி|ஓகே)(?=$|[\s,.!?।])/i;
const NO = /^\s*(no|nope|nah|not correct|wrong|nahi|nahin|nhi|na|galat|नहीं|ना|गलत|இல்லை|தவறு|வேண்டாம்)(?=$|[\s,.!?।])/i;
export function confirmation(text) {
  const t = text.trim();
  const words = t.split(/\s+/).length;
  if (NO.test(t)) return 'no';
  if (YES.test(t) && words <= 6) return 'yes';
  if (/^(yes|haan|हाँ|ஆம்)/i.test(t)) return 'yes';
  // "It's correct, ...", also when speech recognition mishears the "yeah" before it.
  if (/^((here|yeah|ya|uh|um|ok)[\s,]+)?(it'?s|it is|that'?s|that is) (correct|fine)\b/i.test(t)) return 'yes';
  return 'none';
}

const SLOT_RES = [
  ['morning', /\b(morning|subah|subha|savere|savera|am)\b|सुबह|सवेरे|காலை/i],
  ['afternoon', /\b(afternoon|noon|dopahar|dopehar|dupahar)\b|दोपहर|மதியம்|பிற்பகல்/i],
  ['evening', /\b(evening|eve|shaam|sham|night|raat)\b|शाम|रात|மாலை|இரவு/i],
];
export function slotOf(text) {
  for (const [slot, re] of SLOT_RES) if (re.test(text)) return slot;
  return null;
}

const WEEKDAY_RES = [
  /\b(sun(day)?|ravivar|itwar)\b|रविवार|इतवार|ஞாயிறு/i,
  /\b(mon(day)?|somvar)\b|सोमवार|திங்கள்/i,
  /\b(tue(s|sday)?|mangalvar)\b|मंगलवार|செவ்வாய்/i,
  /\b(wed(nesday)?|budhvar)\b|बुधवार|புதன்/i,
  /\b(thu(rs|rsday)?|guruvar)\b|गुरुवार|வியாழன்/i,
  /\b(fri(day)?|shukravar)\b|शुक्रवार|வெள்ளி/i,
  /\b(sat(urday)?|shanivar)\b|शनिवार|சனி/i,
];

// Returns an integer offset from today (IST), or null.
export function dayOffsetOf(text, now = new Date()) {
  const t = text.toLowerCase();
  if (/day after tomorrow|parso|parson|परसों|நாளை மறுநாள்|நாளைமறுநாள்/i.test(t)) return 2;
  if (/\btomorrow\b|\bkal\b|\bkall\b|कल|நாளை/i.test(t)) return 1;
  if (/\btoday\b|\baaj\b|\btonight\b|आज|இன்று/i.test(t)) return 0;
  const inN = t.match(/\b(?:in|after)\s+(\d)\s+days?\b|\b(\d)\s+din\s+(?:baad|bad)\b|(\d)\s+दिन\s+बाद/);
  if (inN) return Number(inN[1] || inN[2] || inN[3]);
  if (/next week|agle hafte|अगले हफ़्ते|அடுத்த வாரம்/i.test(t)) return 7;
  const todayDow = new Date(`${istDate(now)}T00:00:00Z`).getUTCDay();
  for (let dow = 0; dow < 7; dow++) {
    if (WEEKDAY_RES[dow].test(text)) return (dow - todayDow + 7) % 7;
  }
  return null;
}

const ONLINE = /\b(online|upi|prepaid|pre-paid|payment link|pay link|link bhej|gpay|google pay|phonepe|paytm|card|net ?banking)\b|ऑनलाइन|यूपीआई|ஆன்லைன|யுபிஐ/i;
export function wantsOnline(text) {
  return ONLINE.test(text);
}

const RTO = /never ordered|did ?n[o']?t order|not ordered|no order|wrong order|cancel|don'?t want|do not want|return it|send it back|take it back|order (hi )?nahi kiya|nahi chahiye|nahin chahiye|wapas le|wapas bhej|mat bhejo|नहीं चाहिए|वापस ले|वापस भेज|रद्द|ऑर्डर नहीं किया|ऑर्डर ही नहीं|ஆர்டர் செய்யவில்லை|ரத்து|வேண்டாம்|திருப்பி/i;
export function wantsRto(text) {
  return RTO.test(text);
}

const WANT = /\b(i want it|still want|i need it|deliver (it )?again|send (it )?again|resend|haan chahiye|chahiye|bhej do|le lunga|le lungi)\b|चाहिए|भेज दो|ले लूँगा|வேண்டும்|அனுப்புங்கள்/i;
const ADDRESS_HINT = /address|addres|pata|पता|முகவரி|flat|house|plot|sector|lane|street|road|nagar|colony|apartment|apt|block|pincode|pin code|पिनकोड|பின்கோடு|landmark|लैंडमार्क/i;
const OFFTOPIC = /\b(cricket|match|score|weather|movie|film|news|joke|song|who won|ipl|election|politics)\b|मैच|मौसम|फ़िल्म|மேட்ச்|வானிலை|படம்/i;

// ---------- address ----------
const PIN_WORD = /(?:pin\s?code|pincode|pin|zip|पिनकोड|पिन|பின்கோடு|பின்)\s*[:\-]?\s*/i;
const LANDMARK_PATTERNS = [
  /^\s*(?:near|opp(?:osite)?\.?|behind|next to|beside)\s+(.+)$/i,
  /^\s*landmark\s*[:\-]?\s*(.+)$/i,
  /^(.+?)\s+(?:ke paas|ke pass|ke saamne|ke samne|ke peeche)\s*$/i,
  /^(.+?)\s+(?:के पास|के सामने|के पीछे)\s*$/,
  /^(.+?)\s+(?:அருகில்|எதிரில்|பின்னால்)\s*$/,
];

// Does this message carry address details (as opposed to a day, a time or small talk)?
export function looksLikeAddress(text) {
  if (ADDRESS_HINT.test(text) || pincodeOf(text)) return true;
  const a = parseAddress(text);
  return Boolean(a.landmark || (a.line1 && !mentionsTime(text)));
}

// Picks a 5–7 digit number as the pincode candidate (5 digits is a typo we must reject, not drop).
export function pincodeOf(text) {
  const tagged = text.match(new RegExp(`${PIN_WORD.source}(\\d{5,7})`, 'i'));
  if (tagged) return tagged[1];
  const all = text.match(/(?<!\d)\d{5,7}(?!\d)/g);
  return all ? all[all.length - 1] : null;
}

export function parseAddress(text) {
  const pincode = pincodeOf(text);
  // Drop the preamble ("The address is wrong.", "House no is missing. Full address:")
  let body = text;
  const colon = body.lastIndexOf(':');
  if (colon >= 0 && colon < body.length - 3) body = body.slice(colon + 1);
  else {
    const parts = body.split(/[.।]\s+/);
    if (parts.length > 1) body = parts.slice(1).join('. ');
  }
  body = body.replace(/^\s*(it is|it's|its|address is|new address is|correct address is|mera address|naya address)\s*/i, '');
  const segs = body.split(/,/).map((s) => s.trim().replace(/[.।]+$/, '')).filter(Boolean);
  let landmark = null;
  let city = null;
  const line = [];
  for (const seg of segs) {
    // "Pune", "Pune - 411021", "Pune pincode 411021", "Pune hai"
    const named = knownCity(seg.replace(new RegExp(`(?:${PIN_WORD.source})?\\d{5,7}`, 'i'), '').replace(/\s+(hai|है)\s*$/i, '').replace(/^[\s-]+|[\s-]+$/g, ''));
    if (named) { city = named; continue; }
    if (PIN_WORD.test(seg) && /\d{5,7}/.test(seg)) continue;
    if (/^\d{5,7}$/.test(seg)) continue;
    let lm = null;
    for (const re of LANDMARK_PATTERNS) {
      const m = seg.match(re);
      if (m) { lm = m[1].trim(); break; }
    }
    if (lm && !landmark) { landmark = lm; continue; }
    let rest = seg.replace(new RegExp(`${PIN_WORD.source}\\d{5,7}`, 'i'), '');
    if (pincode) rest = rest.replace(pincode, '');
    rest = rest.replace(/^\s*(sorry|it is|it's|its|hai|है|ஆகும்)\s*/i, '').replace(/\s*(hai|है)\s*$/i, '').trim();
    if (rest) line.push(rest);
  }
  const line1 = line.filter(Boolean).join(', ') || null;
  const looksLikeAddress = line1 && /\d/.test(line1) && line1.length >= 6;
  return { line1: looksLikeAddress ? line1 : null, landmark, pincode, city };
}

// ---------- full extractor ----------
export function extractByRules(text, { now = new Date(), state = 'collecting', reason } = {}) {
  const time = timeOf(text);
  const out = {
    language: detectLanguage(text),
    intent: 'unclear',
    confirmation: state === 'confirming' ? confirmation(text) : 'none',
    day_offset: dayOffsetOf(text, now),
    slot: time ? slotForTime(time) : slotOf(text),
    time,
    address: { line1: null, landmark: null, pincode: null, city: null },
    source: 'rules',
  };
  if (isStop(text)) return { ...out, intent: 'opt_out' };
  if (isHelp(text)) return { ...out, intent: 'human_help' };
  if (isAbusive(text)) return { ...out, intent: 'abuse' };
  if (asksDiscount(text)) return { ...out, intent: 'discount_or_refund' };

  const addr = parseAddress(text);
  // "tomorrow 6 pm" has a digit but is a time, not a house number.
  if (mentionsTime(text) && !addr.pincode && !ADDRESS_HINT.test(text)) addr.line1 = null;
  const addressy = ADDRESS_HINT.test(text) || addr.line1;
  if (addressy || ((addr.pincode || addr.city) && (reason === 'ADDRESS_ISSUE' || state === 'collecting_address'))) {
    out.address = addr;
    if (addr.line1 || addr.pincode || addr.landmark || addr.city) return { ...out, intent: 'address_change' };
  }
  if (wantsOnline(text)) return { ...out, intent: 'pay_online' };
  if (OFFTOPIC.test(text) && !out.slot) return { ...out, intent: 'off_topic', day_offset: null };
  if (out.day_offset !== null || out.slot) return { ...out, intent: 'reschedule' };
  if (wantsRto(text)) return { ...out, intent: 'return_or_cancel' };
  if (out.confirmation !== 'none') return { ...out, intent: out.confirmation === 'yes' ? 'confirm' : 'deny' };
  if (WANT.test(text)) return { ...out, intent: 'wants_delivery' };
  if (OFFTOPIC.test(text) || /\?\s*$/.test(text)) return { ...out, intent: 'off_topic' };
  return out;
}

export { addDays };
