// What the agent says on a phone call. Chat templates are written to be read; these are written to be
// heard (short, no brackets or slashes), and speakable() turns any chat reply into something a
// text-to-speech voice can read aloud. Same rule as chat: fixed sentences, never free LLM text.

const REATTEMPT_ASK = {
  en: 'When should we deliver again? Just say a day and a time, like tomorrow evening.',
  hinglish: 'Dobara kab deliver karein? Bas din aur time boliye, jaise kal shaam.',
  hi: 'हम दोबारा कब डिलीवर करें? बस दिन और समय बोलिए, जैसे कल शाम।',
  ta: 'மீண்டும் எப்போது டெலிவரி செய்யலாம்? நாளும் நேரமும் சொல்லுங்கள், உதாரணமாக நாளை மாலை.',
};
const ASK = {
  CUSTOMER_NOT_REACHABLE: REATTEMPT_ASK,
  FUTURE_DELIVERY_REQUESTED: REATTEMPT_ASK,
  COD_NOT_READY_CASH: REATTEMPT_ASK,
  ADDRESS_ISSUE: {
    en: 'The courier could not find your address. Please say your full address with the house number, a nearby landmark and the pincode.',
    hinglish: 'Courier ko aapka address nahi mila. Please poora address boliye, house number, paas ka landmark aur pincode.',
    hi: 'कूरियर को आपका पता नहीं मिला। कृपया पूरा पता बोलिए, मकान नंबर, पास का लैंडमार्क और पिनकोड।',
    ta: 'கூரியரால் உங்கள் முகவரியைக் கண்டுபிடிக்க முடியவில்லை. வீட்டு எண், அருகிலுள்ள அடையாளம் மற்றும் பின்கோடுடன் முழு முகவரியைச் சொல்லுங்கள்.',
  },
  CUSTOMER_REFUSED: {
    en: 'It was marked as refused. If you still want it, say a day to deliver again. Or say return.',
    hinglish: 'Yeh refuse mark hua tha. Agar abhi bhi chahiye to dobara delivery ka din boliye. Ya return boliye.',
    hi: 'इसे लेने से मना दर्ज हुआ था। अगर अब भी चाहिए तो दोबारा डिलीवरी का दिन बोलिए। या रिटर्न बोलिए।',
    ta: 'இது மறுக்கப்பட்டதாகப் பதிவானது. இன்னும் வேண்டுமென்றால் மீண்டும் டெலிவரி செய்ய ஒரு நாளைச் சொல்லுங்கள். அல்லது திருப்பி அனுப்பு என்று சொல்லுங்கள்.',
  },
  COD_NOT_READY: {
    en: 'The cash was not ready at delivery. Say pay online and we will send a secure payment link, or say a day to pay cash.',
    hinglish: 'Delivery ke time cash ready nahi tha. Online pay boliye to hum secure payment link bhejenge, ya cash ke liye din boliye.',
    hi: 'डिलीवरी के समय नकद तैयार नहीं था। ऑनलाइन पेमेंट बोलिए तो हम सुरक्षित लिंक भेजेंगे, या नकद के लिए दिन बोलिए।',
    ta: 'டெலிவரியின் போது பணம் தயாராக இல்லை. ஆன்லைன் பேமெண்ட் என்று சொன்னால் பாதுகாப்பான லிங்க் அனுப்புவோம், அல்லது பணம் செலுத்த ஒரு நாளைச் சொல்லுங்கள்.',
  },
};

const LINES = {
  greeting: {
    en: (c) => `Hello ${c.name}, this is ${c.brand} delivery support, calling about your order, ${c.item}. We could not deliver it, and we did not hear back on WhatsApp.`,
    hinglish: (c) => `Namaste ${c.name}, ${c.brand} delivery support se call hai, aapke order ${c.item} ke baare mein. Order deliver nahi ho paya, aur WhatsApp pe aapka reply nahi aaya.`,
    hi: (c) => `नमस्ते ${c.name}, ${c.brand} डिलीवरी सपोर्ट से कॉल है, आपके ऑर्डर ${c.item} के बारे में। ऑर्डर डिलीवर नहीं हो पाया, और व्हाट्सऐप पर आपका जवाब नहीं आया।`,
    ta: (c) => `வணக்கம் ${c.name}, ${c.brand} டெலிவரி உதவியிலிருந்து அழைக்கிறோம், உங்கள் ஆர்டர் ${c.item} பற்றி. அதை வழங்க முடியவில்லை, வாட்ஸ்அப்பிலும் பதில் வரவில்லை.`,
  },
  stop_hint: {
    en: () => 'To stop calls and messages, say stop.',
    hinglish: () => 'Call aur message band karne ke liye stop boliye.',
    hi: () => 'कॉल और संदेश बंद करने के लिए स्टॉप बोलिए।',
    ta: () => 'அழைப்புகளையும் செய்திகளையும் நிறுத்த ஸ்டாப் என்று சொல்லுங்கள்.',
  },
  retry: {
    en: () => 'Sorry, I did not catch that. Please say it again.',
    hinglish: () => 'Sorry, samajh nahi aaya. Please phir se boliye.',
    hi: () => 'माफ़ कीजिए, समझ नहीं आया। कृपया फिर से बोलिए।',
    ta: () => 'மன்னிக்கவும், புரியவில்லை. மீண்டும் சொல்லுங்கள்.',
  },
  no_input: {
    en: () => 'We did not hear anything. Your WhatsApp chat stays open, reply there any time. Goodbye.',
    hinglish: () => 'Kuch sunai nahi diya. Aapka WhatsApp chat khula hai, wahan kabhi bhi reply kijiye. Dhanyavaad.',
    hi: () => 'कुछ सुनाई नहीं दिया। आपकी व्हाट्सऐप चैट खुली है, वहाँ कभी भी जवाब दीजिए। धन्यवाद।',
    ta: () => 'எதுவும் கேட்கவில்லை. உங்கள் வாட்ஸ்அப் உரையாடல் திறந்தே உள்ளது, எப்போது வேண்டுமானாலும் பதில் அனுப்புங்கள். நன்றி.',
  },
  goodbye: {
    en: () => 'Goodbye.',
    hinglish: () => 'Namaste.',
    hi: () => 'नमस्ते।',
    ta: () => 'வணக்கம்.',
  },
  with_team: {
    en: () => 'Our support team has your request and will reply on WhatsApp. Goodbye.',
    hinglish: () => 'Hamari support team aapki request dekh rahi hai, WhatsApp pe reply karegi. Dhanyavaad.',
    hi: () => 'हमारी सपोर्ट टीम आपका अनुरोध देख रही है, व्हाट्सऐप पर जवाब देगी। धन्यवाद।',
    ta: () => 'எங்கள் உதவிக் குழு உங்கள் கோரிக்கையைப் பார்க்கிறது, வாட்ஸ்அப்பில் பதில் அளிக்கும். நன்றி.',
  },
};

const L = (lang) => (['en', 'hi', 'hinglish', 'ta'].includes(lang) ? lang : 'en');

export function voiceLine(key, lang, ctx = {}) {
  return LINES[key][L(lang)](ctx);
}

export function voiceOpening(reasonKey, lang, ctx) {
  const ask = (ASK[reasonKey] || REATTEMPT_ASK)[L(lang)];
  return `${voiceLine('greeting', lang, ctx)} ${ask} ${voiceLine('stop_hint', lang)}`;
}

const RUPEES = { en: 'rupees', hinglish: 'rupees', hi: 'रुपये', ta: 'ரூபாய்' };
const OR = { en: 'or', hinglish: 'ya', hi: 'या', ta: 'அல்லது' };

// Make a chat reply sayable: no emoji, no brackets, "₹499" -> "499 rupees", "a / b" -> "a or b".
export function speakable(text, lang) {
  const l = L(lang);
  return String(text)
    .replace(/https?:\/\/\S+/g, '')
    .replace(/₹\s?([\d,]+)/g, `$1 ${RUPEES[l]}`)
    .replace(/\s\/\s/g, ` ${OR[l]} `)
    .replace(/[()[\]*_~]/g, ' ')
    .replace(/(\d)\s?–\s?(\d)/g, `$1 ${l === 'en' ? 'to' : '-'} $2`)
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s*\n+\s*/g, '. ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,!?।])/g, '$1')
    .trim();
}

// Twilio <Say> voice and <Gather> speech language per conversation language.
// Hinglish is read by a bilingual Indian English/Hindi voice and recognised as Hindi.
export const VOICES = {
  en: { voice: 'Polly.Raveena', language: 'en-IN', speech: 'en-IN' },
  hinglish: { voice: 'Polly.Aditi', language: 'hi-IN', speech: 'hi-IN' },
  hi: { voice: 'Polly.Aditi', language: 'hi-IN', speech: 'hi-IN' },
  ta: { voice: 'Google.ta-IN-Standard-A', language: 'ta-IN', speech: 'ta-IN' },
};
export const voiceFor = (lang) => VOICES[L(lang)];

// Keypad fallback for noisy lines: 1 = yes, 2 = no.
const KEYS = { en: ['yes', 'no'], hinglish: ['haan', 'nahi'], hi: ['हाँ', 'नहीं'], ta: ['ஆம்', 'இல்லை'] };
export function digitsToText(digits, lang) {
  const [yes, no] = KEYS[L(lang)];
  if (digits === '1') return yes;
  if (digits === '2') return no;
  return '';
}
