// Which city goes with a corrected pincode. The TMS pincode endpoint returns no city, and a blank or
// missing city in the address write makes the TMS silently keep the OLD one ("Mumbai, 411021"), so we
// always send a city we have a reason to believe, and ask the customer when we have none.

// First three digits (sorting district) -> city, for the pilot's cities only.
const AREA_CITY = {
  110: 'Delhi', 226: 'Lucknow', 302: 'Jaipur', 400: 'Mumbai', 411: 'Pune',
  500: 'Hyderabad', 560: 'Bengaluru', 600: 'Chennai', 641: 'Coimbatore', 800: 'Patna',
};
// Inside those districts, but a different city (Thane / Navi Mumbai, Tiruppur): never assume.
const SPLIT_AREAS = new Set(['4006', '4007', '6416']);

const ALIASES = {
  Delhi: ['delhi', 'new delhi', 'दिल्ली', 'नई दिल्ली', 'டெல்லி'],
  Lucknow: ['lucknow', 'लखनऊ', 'லக்னோ'],
  Jaipur: ['jaipur', 'जयपुर', 'ஜெய்ப்பூர்'],
  Mumbai: ['mumbai', 'bombay', 'मुंबई', 'மும்பை'],
  Pune: ['pune', 'poona', 'पुणे', 'புனே'],
  Hyderabad: ['hyderabad', 'हैदराबाद', 'ஹைதராபாத்'],
  Bengaluru: ['bengaluru', 'bangalore', 'बेंगलुरु', 'बैंगलोर', 'பெங்களூரு', 'பெங்களூர்'],
  Chennai: ['chennai', 'madras', 'चेन्नई', 'சென்னை'],
  Coimbatore: ['coimbatore', 'kovai', 'कोयंबटूर', 'கோயம்புத்தூர்', 'கோவை'],
  Patna: ['patna', 'पटना', 'பாட்னா'],
};
const BY_ALIAS = new Map(Object.entries(ALIASES).flatMap(([city, names]) => names.map((n) => [n, city])));

export function areaOf(pincode) {
  const p = String(pincode ?? '');
  if (!/^[1-9]\d{5}$/.test(p)) return null;
  return SPLIT_AREAS.has(p.slice(0, 4)) ? p.slice(0, 4) : p.slice(0, 3);
}

// The pilot city this text names ("Bangalore" -> "Bengaluru"), or null if it names none.
export function knownCity(text) {
  return BY_ALIAS.get(String(text ?? '').trim().toLowerCase()) || null;
}

// A usable city name (known ones in one spelling), or null for blanks, digits and leftover tokens.
export function cleanCity(text) {
  const t = String(text ?? '').trim().replace(/[\s.,।-]+$/, '');
  if (!/^[\p{L}\p{M}][\p{L}\p{M} .'-]{1,39}$/u.test(t)) return null;
  return knownCity(t) || t;
}

// "Flat 302, Sector 21, Pune" -> { line1: "Flat 302, Sector 21", city: "Pune" }
export function splitCity(line1) {
  const segs = String(line1 ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const city = segs.length > 1 ? knownCity(segs.at(-1)) : null;
  return city ? { line1: segs.slice(0, -1).join(', '), city } : { line1, city: null };
}

// Order: what the customer said, then the city on file if the pincode is still in its area, then the
// table. If the customer names one pilot city but the pincode belongs to another, the pincode wins (it
// was checked with the TMS) and the read-back shows the result. null = ask.
export function resolveCity({ pincode, stated, onFile = {} }) {
  const area = areaOf(pincode);
  const mapped = AREA_CITY[area] || null;
  const said = cleanCity(stated);
  if (said) return mapped && knownCity(said) && said !== mapped ? mapped : said;
  if (area && onFile.city && areaOf(onFile.pincode) === area) return onFile.city;
  return mapped;
}
