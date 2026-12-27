// A clock time the customer prefers ("around 6 PM"). The TMS books only a slot, so the time travels in
// the booking's note and replies say we ASKED the courier for it; they never promise it.
import { istDate } from './dates.js';

const EVENING = /\b(evening|eve|shaam|sham|night|raat)\b|शाम|रात|மாலை|இரவு/i;
const MORNING = /\b(morning|subah|subha|savere|savera)\b|सुबह|सवेरे|காலை/i;
const AFTERNOON = /\b(afternoon|noon|dopahar|dopehar|dupahar)\b|दोपहर|மதியம்|பிற்பகல்/i;

// Ranges, limits, refusals and past events aren't a "come around X" request: leave those to the slot.
const NOT_A_PREFERENCE = /\d\s*(?:am|pm|baje|बजे|மணி)?\s*(?:-|–|to|se|से|and|or|ya|या)\s*\d|\b(?:after|before|until|till|not|never|don'?t|can'?t|cannot|won'?t|nahi|nahin|mat|ke baad|se pehle|tak|came|called|yesterday|aaya|aaye)\b|नहीं|मत|के बाद|से पहले|तक|आया|பிறகு|முன்|வேண்டாம்|இல்லை|வந்த/i;

const CLOCK = [
  /(?<![\d:.])(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\b|p\.?m\b)/i,
  /(?<![\d:.])(\d{1,2})(?:[:.](\d{2}))?\s*(?:baje|bajey|o'?clock|बजे|மணி)/i,
  /(?<![\d:.])(\d{1,2}):(\d{2})(?![\d:])/,
  /\b(?:at|around|about|by)\s+(\d{1,2})(?:[:.](\d{2}))?\s*(?=$|[.,!?]|\b(?:please|pls|today|tomorrow|kal|in the)\b)/i,
];

export function slotForTime(hhmm) {
  const h = Number(String(hhmm).slice(0, 2));
  if (h >= 9 && h < 13) return 'morning';
  if (h >= 13 && h < 17) return 'afternoon';
  if (h >= 17 && h < 21) return 'evening';
  return null;
}

// Does the text mention a clock time at all, usable or not ("after 6 pm", "10 pm")?
export const mentionsTime = (text) => CLOCK.some((re) => re.test(text));

// "18:00" for "6 PM", "shaam 6 baje", "around 6"; null if there is no single usable time in our hours.
export function timeOf(text) {
  if (NOT_A_PREFERENCE.test(text.replace(/day after tomorrow/gi, ''))) return null;
  const m = CLOCK.map((re) => text.match(re)).find(Boolean);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (h > 23 || min > 59) return null;
  const half = /^a/i.test(m[3] || '') ? 'am' : /^p/i.test(m[3] || '') ? 'pm' : null;
  if (h >= 1 && h <= 12) {
    // No am/pm: use the words around it, else the reading that falls in delivery hours.
    const pm = half ? half === 'pm' : EVENING.test(text) || AFTERNOON.test(text) ? true : MORNING.test(text) ? h === 12 : h === 12 || h < 9;
    h = (h % 12) + (pm ? 12 : 0);
  } else if (half) return null;
  const time = `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  const slot = slotForTime(time);
  // "morning, 6 PM" contradicts itself: trust the slot word, which gets read back.
  const said = MORNING.test(text) ? 'morning' : AFTERNOON.test(text) ? 'afternoon' : EVENING.test(text) ? 'evening' : null;
  return slot && (!said || said === slot) ? time : null;
}

export function timeHasPassed(date, time, now = new Date()) {
  return date === istDate(now) && time <= new Date(now.getTime() + 330 * 60_000).toISOString().slice(11, 16);
}

export function fmtTime(hhmm, lang) {
  const [h, m] = hhmm.split(':').map(Number);
  const n = `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
  if (lang === 'hinglish') return `${n} baje`;
  if (lang === 'hi') return `${n} बजे`;
  if (lang === 'ta') return `${n} மணி`;
  return `${n} ${h < 12 ? 'AM' : 'PM'}`;
}
