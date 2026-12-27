// Every customer-facing sentence the bot can send, in English, Hindi (Devanagari), Hinglish and Tamil.
// Replies are vetted templates, never free LLM text, so the bot can't invent a refund, discount or
// "free delivery" promise. The LLM only reads the customer; code decides and these templates speak.

import { fmtTime } from '../lib/times.js';

export const LANGS = ['en', 'hi', 'hinglish', 'ta'];

const WEEKDAYS = {
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  hinglish: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  hi: ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'],
  ta: ['ஞாயிற்றுக்கிழமை', 'திங்கட்கிழமை', 'செவ்வாய்க்கிழமை', 'புதன்கிழமை', 'வியாழக்கிழமை', 'வெள்ளிக்கிழமை', 'சனிக்கிழமை'],
};
const MONTHS = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  hinglish: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  hi: ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'],
  ta: ['ஜனவரி', 'பிப்ரவரி', 'மார்ச்', 'ஏப்ரல்', 'மே', 'ஜூன்', 'ஜூலை', 'ஆகஸ்ட்', 'செப்டம்பர்', 'அக்டோபர்', 'நவம்பர்', 'டிசம்பர்'],
};
const SLOT_NAMES = {
  en: { morning: 'morning (9 AM–1 PM)', afternoon: 'afternoon (1–5 PM)', evening: 'evening (5–9 PM)' },
  hinglish: { morning: 'subah (9–1 baje)', afternoon: 'dopahar (1–5 baje)', evening: 'shaam (5–9 baje)' },
  hi: { morning: 'सुबह (9–1 बजे)', afternoon: 'दोपहर (1–5 बजे)', evening: 'शाम (5–9 बजे)' },
  ta: { morning: 'காலை (9–1 மணி)', afternoon: 'மதியம் (1–5 மணி)', evening: 'மாலை (5–9 மணி)' },
};

export function fmtDate(ymd, lang) {
  const d = new Date(`${ymd}T00:00:00Z`);
  const L = LANGS.includes(lang) ? lang : 'en';
  return `${WEEKDAYS[L][d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[L][d.getUTCMonth()]}`;
}
export function fmtSlot(slot, lang) {
  return (SLOT_NAMES[lang] || SLOT_NAMES.en)[slot] || slot;
}
function fmtDates(dates, lang) {
  return dates.map((d) => fmtDate(d, lang)).join(lang === 'en' || lang === 'hinglish' ? ' / ' : ' / ');
}
// Said only when the customer named a time. We pass it on; the slot stays the commitment.
const ASK_TIME = {
  en: (t) => ` We'll ask the courier to come around ${t}.`,
  hinglish: (t) => ` Courier ko ${t} ke aas-paas aane ko bolenge.`,
  hi: (t) => ` कूरियर को ${t} के आसपास आने के लिए कहेंगे।`,
  ta: (t) => ` ${t} அளவில் வர கூரியரிடம் கேட்போம்.`,
};
const ASKED_TIME = {
  en: (t) => ` We've asked the courier to come around ${t}; the exact time can vary within the slot.`,
  hinglish: (t) => ` Courier ko ${t} ke aas-paas aane ko bola hai, time slot ke andar thoda upar-neeche ho sakta hai.`,
  hi: (t) => ` कूरियर को ${t} के आसपास आने के लिए कहा है, समय स्लॉट के अंदर थोड़ा बदल सकता है।`,
  ta: (t) => ` ${t} அளவில் வர கூரியரிடம் கேட்டுள்ளோம்; அந்த நேர இடைவெளிக்குள் சற்று மாறலாம்.`,
};
const timeLine = (lines, c, lang) => (c.time ? lines[lang](fmtTime(c.time, lang)) : '');
function fmtAddress(a) {
  return [a.line1, a.landmark && `(${a.landmark})`, a.city, a.pincode].filter(Boolean).join(', ');
}

const T = {
  // ---------- openings, one per failure reason ----------
  'opening.CUSTOMER_NOT_REACHABLE': {
    en: (c) => `Hi ${c.name}, this is ${c.brand} delivery support. Our courier tried to deliver your order (${c.item}, ₹${c.cod} cash on delivery) but couldn't reach you. When should we try again? Pick a day (${fmtDates(c.dates, 'en')}) and a time: morning, afternoon or evening.`,
    hinglish: (c) => `Hi ${c.name}, ${c.brand} delivery support se baat kar rahe hain. Courier aapka order (${c.item}, ₹${c.cod} COD) deliver karne aaya tha par aapse contact nahi ho paya. Dobara kab bhejein? Din batayein (${fmtDates(c.dates, 'hinglish')}) aur time: subah, dopahar ya shaam.`,
    hi: (c) => `नमस्ते ${c.name}, हम ${c.brand} डिलीवरी सपोर्ट से बात कर रहे हैं। कूरियर आपका ऑर्डर (${c.item}, ₹${c.cod} कैश ऑन डिलीवरी) देने आया था, पर आपसे संपर्क नहीं हो पाया। हम दोबारा कब आएँ? दिन बताइए (${fmtDates(c.dates, 'hi')}) और समय: सुबह, दोपहर या शाम।`,
    ta: (c) => `வணக்கம் ${c.name}, இது ${c.brand} டெலிவரி உதவி. உங்கள் ஆர்டரை (${c.item}, ₹${c.cod} கேஷ் ஆன் டெலிவரி) வழங்க கூரியர் வந்தார், ஆனால் உங்களைத் தொடர்பு கொள்ள முடியவில்லை. மீண்டும் எப்போது வரலாம்? நாள் (${fmtDates(c.dates, 'ta')}) மற்றும் நேரம்: காலை, மதியம் அல்லது மாலை.`,
  },
  'opening.ADDRESS_ISSUE': {
    en: (c) => `Hi ${c.name}, this is ${c.brand} delivery support. Our courier couldn't find your address for your order (${c.item}). Please send the full address with house/flat number, a nearby landmark and the pincode.`,
    hinglish: (c) => `Hi ${c.name}, ${c.brand} delivery support se baat kar rahe hain. Courier ko aapke order (${c.item}) ka address nahi mila. Please poora address bhejiye: house/flat number, paas ka landmark aur pincode.`,
    hi: (c) => `नमस्ते ${c.name}, हम ${c.brand} डिलीवरी सपोर्ट से बात कर रहे हैं। कूरियर को आपके ऑर्डर (${c.item}) का पता नहीं मिला। कृपया पूरा पता भेजिए: मकान/फ़्लैट नंबर, पास का कोई लैंडमार्क और पिनकोड।`,
    ta: (c) => `வணக்கம் ${c.name}, இது ${c.brand} டெலிவரி உதவி. உங்கள் ஆர்டருக்கான (${c.item}) முகவரியை கூரியரால் கண்டுபிடிக்க முடியவில்லை. வீடு/பிளாட் எண், அருகிலுள்ள அடையாளம் மற்றும் பின்கோடுடன் முழு முகவரியை அனுப்புங்கள்.`,
  },
  'opening.FUTURE_DELIVERY_REQUESTED': {
    en: (c) => `Hi ${c.name}, this is ${c.brand} delivery support. You asked us to deliver your order (${c.item}) later. Which day suits you (${fmtDates(c.dates, 'en')}) and what time: morning, afternoon or evening?`,
    hinglish: (c) => `Hi ${c.name}, ${c.brand} delivery support se baat kar rahe hain. Aapne order (${c.item}) baad mein mangwane ko kaha tha. Kaunsa din theek rahega (${fmtDates(c.dates, 'hinglish')}) aur kis time: subah, dopahar ya shaam?`,
    hi: (c) => `नमस्ते ${c.name}, हम ${c.brand} डिलीवरी सपोर्ट से बात कर रहे हैं। आपने ऑर्डर (${c.item}) बाद में मँगवाने को कहा था। कौन-सा दिन ठीक रहेगा (${fmtDates(c.dates, 'hi')}) और किस समय: सुबह, दोपहर या शाम?`,
    ta: (c) => `வணக்கம் ${c.name}, இது ${c.brand} டெலிவரி உதவி. உங்கள் ஆர்டரை (${c.item}) பிறகு வழங்கச் சொன்னீர்கள். எந்த நாள் வசதி (${fmtDates(c.dates, 'ta')}), எந்த நேரம்: காலை, மதியம் அல்லது மாலை?`,
  },
  'opening.CUSTOMER_REFUSED': {
    en: (c) => `Hi ${c.name}, this is ${c.brand} delivery support. Your order (${c.item}, ₹${c.cod}) was marked as refused at the door. Was something wrong? If you'd still like it, we can deliver again at a time that suits you.`,
    hinglish: (c) => `Hi ${c.name}, ${c.brand} delivery support se baat kar rahe hain. Aapka order (${c.item}, ₹${c.cod}) refuse mark hua hai. Kya koi problem thi? Agar aapko abhi bhi chahiye, to hum aapke time pe dobara bhej sakte hain.`,
    hi: (c) => `नमस्ते ${c.name}, हम ${c.brand} डिलीवरी सपोर्ट से बात कर रहे हैं। आपका ऑर्डर (${c.item}, ₹${c.cod}) लेने से मना किया गया दर्ज हुआ है। क्या कोई परेशानी थी? अगर आपको अब भी चाहिए, तो हम आपके समय पर दोबारा भेज सकते हैं।`,
    ta: (c) => `வணக்கம் ${c.name}, இது ${c.brand} டெலிவரி உதவி. உங்கள் ஆர்டர் (${c.item}, ₹${c.cod}) மறுக்கப்பட்டதாகப் பதிவாகியுள்ளது. ஏதேனும் பிரச்சனையா? இன்னும் வேண்டுமென்றால், உங்களுக்கு வசதியான நேரத்தில் மீண்டும் வழங்கலாம்.`,
  },
  'opening.COD_NOT_READY': {
    en: (c) => `Hi ${c.name}, this is ${c.brand} delivery support. The cash for your order (${c.item}, ₹${c.cod}) wasn't ready at delivery. You can pay online instead (we'll send you a secure payment link), or tell us a new day and time to pay cash.`,
    hinglish: (c) => `Hi ${c.name}, ${c.brand} delivery support se baat kar rahe hain. Order (${c.item}, ₹${c.cod}) ke time cash ready nahi tha. Aap online pay kar sakte hain (hum secure payment link bhejenge), ya cash ke liye naya din aur time bata dijiye.`,
    hi: (c) => `नमस्ते ${c.name}, हम ${c.brand} डिलीवरी सपोर्ट से बात कर रहे हैं। ऑर्डर (${c.item}, ₹${c.cod}) की डिलीवरी के समय नकद तैयार नहीं था। आप ऑनलाइन भुगतान कर सकते हैं (हम सुरक्षित पेमेंट लिंक भेजेंगे), या नकद के लिए नया दिन और समय बता दीजिए।`,
    ta: (c) => `வணக்கம் ${c.name}, இது ${c.brand} டெலிவரி உதவி. உங்கள் ஆர்டர் (${c.item}, ₹${c.cod}) டெலிவரியின் போது பணம் தயாராக இல்லை. ஆன்லைனில் செலுத்தலாம் (பாதுகாப்பான பேமெண்ட் லிங்க் அனுப்புவோம்), அல்லது பணம் செலுத்த புதிய நாள், நேரம் சொல்லுங்கள்.`,
  },
  // Same reason, for brands that don't allow switching to prepaid: no online-payment offer.
  'opening.COD_NOT_READY_CASH': {
    en: (c) => `Hi ${c.name}, this is ${c.brand} delivery support. The cash for your order (${c.item}, ₹${c.cod}) wasn't ready at delivery. When should we come again? Pick a day (${fmtDates(c.dates, 'en')}) and a time: morning, afternoon or evening.`,
    hinglish: (c) => `Hi ${c.name}, ${c.brand} delivery support se baat kar rahe hain. Order (${c.item}, ₹${c.cod}) ke time cash ready nahi tha. Dobara kab aayein? Din batayein (${fmtDates(c.dates, 'hinglish')}) aur time: subah, dopahar ya shaam.`,
    hi: (c) => `नमस्ते ${c.name}, हम ${c.brand} डिलीवरी सपोर्ट से बात कर रहे हैं। ऑर्डर (${c.item}, ₹${c.cod}) की डिलीवरी के समय नकद तैयार नहीं था। हम दोबारा कब आएँ? दिन बताइए (${fmtDates(c.dates, 'hi')}) और समय: सुबह, दोपहर या शाम।`,
    ta: (c) => `வணக்கம் ${c.name}, இது ${c.brand} டெலிவரி உதவி. உங்கள் ஆர்டர் (${c.item}, ₹${c.cod}) டெலிவரியின் போது பணம் தயாராக இல்லை. மீண்டும் எப்போது வரலாம்? நாள் (${fmtDates(c.dates, 'ta')}) மற்றும் நேரம்: காலை, மதியம் அல்லது மாலை.`,
  },

  // ---------- re-attempt ----------
  ask_when: {
    en: (c) => `Sure. Which day (${fmtDates(c.dates, 'en')}) and what time: morning, afternoon or evening?`,
    hinglish: (c) => `Zaroor. Kaunsa din (${fmtDates(c.dates, 'hinglish')}) aur kis time: subah, dopahar ya shaam?`,
    hi: (c) => `ज़रूर। कौन-सा दिन (${fmtDates(c.dates, 'hi')}) और किस समय: सुबह, दोपहर या शाम?`,
    ta: (c) => `சரி. எந்த நாள் (${fmtDates(c.dates, 'ta')}), எந்த நேரம்: காலை, மதியம் அல்லது மாலை?`,
  },
  ask_slot: {
    en: (c) => `${fmtDate(c.date, 'en')} works. Morning, afternoon or evening?`,
    hinglish: (c) => `${fmtDate(c.date, 'hinglish')} theek hai. Subah, dopahar ya shaam?`,
    hi: (c) => `${fmtDate(c.date, 'hi')} ठीक है। सुबह, दोपहर या शाम?`,
    ta: (c) => `${fmtDate(c.date, 'ta')} சரி. காலை, மதியம் அல்லது மாலை?`,
  },
  ask_day: {
    en: (c) => `Got it, ${fmtSlot(c.slot, 'en')}. Which day: ${fmtDates(c.dates, 'en')}?`,
    hinglish: (c) => `Theek hai, ${fmtSlot(c.slot, 'hinglish')}. Kaunsa din: ${fmtDates(c.dates, 'hinglish')}?`,
    hi: (c) => `ठीक है, ${fmtSlot(c.slot, 'hi')}। कौन-सा दिन: ${fmtDates(c.dates, 'hi')}?`,
    ta: (c) => `சரி, ${fmtSlot(c.slot, 'ta')}. எந்த நாள்: ${fmtDates(c.dates, 'ta')}?`,
  },
  date_invalid: {
    en: (c) => `Sorry, we can't deliver ${c.reason === 'sunday' ? 'on Sunday' : 'that far ahead'}. We can come on ${fmtDates(c.dates, 'en')}. Which day works?`,
    hinglish: (c) => `Sorry, ${c.reason === 'sunday' ? 'Sunday ko' : 'itne aage'} delivery nahi ho sakti. Hum ${fmtDates(c.dates, 'hinglish')} ko aa sakte hain. Kaunsa din theek hai?`,
    hi: (c) => `माफ़ कीजिए, ${c.reason === 'sunday' ? 'रविवार को' : 'इतने आगे'} डिलीवरी नहीं हो सकती। हम ${fmtDates(c.dates, 'hi')} को आ सकते हैं। कौन-सा दिन ठीक है?`,
    ta: (c) => `மன்னிக்கவும், ${c.reason === 'sunday' ? 'ஞாயிற்றுக்கிழமை' : 'அவ்வளவு தாமதமாக'} டெலிவரி செய்ய முடியாது. ${fmtDates(c.dates, 'ta')} அன்று வரலாம். எந்த நாள் சரி?`,
  },
  confirm_reattempt: {
    en: (c) => `To confirm: we'll deliver on ${fmtDate(c.date, 'en')}, ${fmtSlot(c.slot, 'en')}.${timeLine(ASK_TIME, c, 'en')} Is that correct?`,
    hinglish: (c) => `Confirm kar dein: delivery ${fmtDate(c.date, 'hinglish')}, ${fmtSlot(c.slot, 'hinglish')} ko hogi.${timeLine(ASK_TIME, c, 'hinglish')} Sahi hai?`,
    hi: (c) => `पुष्टि कर दें: डिलीवरी ${fmtDate(c.date, 'hi')}, ${fmtSlot(c.slot, 'hi')} को होगी।${timeLine(ASK_TIME, c, 'hi')} क्या यह सही है?`,
    ta: (c) => `உறுதிப்படுத்துகிறோம்: ${fmtDate(c.date, 'ta')}, ${fmtSlot(c.slot, 'ta')} டெலிவரி செய்வோம்.${timeLine(ASK_TIME, c, 'ta')} சரியா?`,
  },
  done_reattempt: {
    en: (c) => `Done. Your delivery is booked for ${fmtDate(c.date, 'en')}, ${fmtSlot(c.slot, 'en')}.${timeLine(ASKED_TIME, c, 'en')} Please keep ₹${c.cod} ready. Thank you!`,
    hinglish: (c) => `Ho gaya. Delivery ${fmtDate(c.date, 'hinglish')}, ${fmtSlot(c.slot, 'hinglish')} ke liye book hai.${timeLine(ASKED_TIME, c, 'hinglish')} ₹${c.cod} ready rakhiye. Thank you!`,
    hi: (c) => `हो गया। आपकी डिलीवरी ${fmtDate(c.date, 'hi')}, ${fmtSlot(c.slot, 'hi')} के लिए बुक है।${timeLine(ASKED_TIME, c, 'hi')} कृपया ₹${c.cod} तैयार रखिए। धन्यवाद!`,
    ta: (c) => `முடிந்தது. உங்கள் டெலிவரி ${fmtDate(c.date, 'ta')}, ${fmtSlot(c.slot, 'ta')} பதிவு செய்யப்பட்டது.${timeLine(ASKED_TIME, c, 'ta')} ₹${c.cod} தயாராக வைத்திருங்கள். நன்றி!`,
  },

  // ---------- address ----------
  ask_address: {
    en: () => `Please send the full address: house/flat number and street, a nearby landmark, and the pincode.`,
    hinglish: () => `Please poora address bhejiye: house/flat number aur street, paas ka landmark, aur pincode.`,
    hi: () => `कृपया पूरा पता भेजिए: मकान/फ़्लैट नंबर और गली, पास का लैंडमार्क, और पिनकोड।`,
    ta: () => `முழு முகவரியை அனுப்புங்கள்: வீடு/பிளாட் எண் மற்றும் தெரு, அருகிலுள்ள அடையாளம், பின்கோடு.`,
  },
  ask_pincode: {
    en: () => `Thanks. What's the 6-digit pincode?`,
    hinglish: () => `Thanks. 6-digit pincode kya hai?`,
    hi: () => `धन्यवाद। 6 अंकों का पिनकोड क्या है?`,
    ta: () => `நன்றி. 6 இலக்க பின்கோடு என்ன?`,
  },
  pincode_invalid: {
    en: (c) => `The pincode ${c.pincode} doesn't look right. Could you check and send the correct 6-digit pincode?`,
    hinglish: (c) => `Pincode ${c.pincode} sahi nahi lag raha. Please check karke sahi 6-digit pincode bhejiye.`,
    hi: (c) => `पिनकोड ${c.pincode} सही नहीं लग रहा। कृपया जाँचकर सही 6 अंकों का पिनकोड भेजिए।`,
    ta: (c) => `பின்கோடு ${c.pincode} சரியாகத் தெரியவில்லை. சரிபார்த்து சரியான 6 இலக்க பின்கோடை அனுப்புங்கள்.`,
  },
  pincode_unserviceable: {
    en: (c) => `Sorry, we don't deliver to pincode ${c.pincode} yet. Could you share another address nearby, or check the pincode?`,
    hinglish: (c) => `Sorry, pincode ${c.pincode} pe abhi delivery nahi hoti. Koi aur paas ka address de sakte hain, ya pincode check kar lenge?`,
    hi: (c) => `माफ़ कीजिए, पिनकोड ${c.pincode} पर अभी डिलीवरी नहीं होती। क्या आप पास का कोई और पता दे सकते हैं, या पिनकोड जाँच लेंगे?`,
    ta: (c) => `மன்னிக்கவும், பின்கோடு ${c.pincode}-க்கு இப்போது டெலிவரி இல்லை. அருகிலுள்ள வேறு முகவரி தர முடியுமா, அல்லது பின்கோடை சரிபார்க்கிறீர்களா?`,
  },
  ask_landmark: {
    en: () => `Thanks. Is there a landmark near you (a shop, school, temple, ATM)?`,
    hinglish: () => `Thanks. Aapke paas koi landmark hai (dukaan, school, mandir, ATM)?`,
    hi: () => `धन्यवाद। आपके पास कोई लैंडमार्क है (दुकान, स्कूल, मंदिर, एटीएम)?`,
    ta: () => `நன்றி. உங்கள் அருகில் ஏதேனும் அடையாளம் உள்ளதா (கடை, பள்ளி, கோவில், ATM)?`,
  },
  ask_line1: {
    en: () => `Thanks. Could you also send the house/flat number and street?`,
    hinglish: () => `Thanks. House/flat number aur street bhi bhej dijiye.`,
    hi: () => `धन्यवाद। मकान/फ़्लैट नंबर और गली भी भेज दीजिए।`,
    ta: () => `நன்றி. வீடு/பிளாட் எண் மற்றும் தெருவையும் அனுப்புங்கள்.`,
  },
  ask_city: {
    en: (c) => `Thanks. Which city is pincode ${c.pincode} in?`,
    hinglish: (c) => `Thanks. Pincode ${c.pincode} kis city mein hai?`,
    hi: (c) => `धन्यवाद। पिनकोड ${c.pincode} किस शहर में है?`,
    ta: (c) => `நன்றி. பின்கோடு ${c.pincode} எந்த நகரத்தில் உள்ளது?`,
  },
  confirm_address: {
    en: (c) => `To confirm, the new address is: ${fmtAddress(c.address)}. Is that correct?`,
    hinglish: (c) => `Confirm kar dein, naya address: ${fmtAddress(c.address)}. Sahi hai?`,
    hi: (c) => `पुष्टि कर दें, नया पता: ${fmtAddress(c.address)}। क्या यह सही है?`,
    ta: (c) => `உறுதிப்படுத்துகிறோம், புதிய முகவரி: ${fmtAddress(c.address)}. சரியா?`,
  },
  done_address: {
    en: () => `Done. Your address is updated and the courier will use it on the next delivery attempt. Thank you!`,
    hinglish: () => `Ho gaya. Address update ho gaya hai, courier agli delivery mein yahi use karega. Thank you!`,
    hi: () => `हो गया। आपका पता अपडेट हो गया है, कूरियर अगली डिलीवरी में यही पता इस्तेमाल करेगा। धन्यवाद!`,
    ta: () => `முடிந்தது. உங்கள் முகவரி புதுப்பிக்கப்பட்டது, அடுத்த டெலிவரியில் கூரியர் இதைப் பயன்படுத்துவார். நன்றி!`,
  },

  // ---------- prepaid ----------
  confirm_prepaid: {
    en: (c) => `To confirm: you'd like to pay ₹${c.cod} online instead of cash. We'll send a secure payment link to your registered number. Is that correct?`,
    hinglish: (c) => `Confirm kar dein: aap ₹${c.cod} cash ki jagah online pay karenge. Registered number pe secure payment link aayega. Sahi hai?`,
    hi: (c) => `पुष्टि कर दें: आप ₹${c.cod} नकद की जगह ऑनलाइन चुकाना चाहते हैं। आपके रजिस्टर्ड नंबर पर सुरक्षित पेमेंट लिंक आएगा। क्या यह सही है?`,
    ta: (c) => `உறுதிப்படுத்துகிறோம்: ₹${c.cod}-ஐ பணமாக அல்லாமல் ஆன்லைனில் செலுத்த விரும்புகிறீர்கள். உங்கள் பதிவு செய்த எண்ணுக்கு பாதுகாப்பான பேமெண்ட் லிங்க் வரும். சரியா?`,
  },
  done_prepaid: {
    en: () => `Done. Your order is switched to online payment and the payment link is on its way. Once paid, the courier will deliver without cash. Thank you!`,
    hinglish: () => `Ho gaya. Order online payment pe switch ho gaya, payment link aa raha hai. Pay karne ke baad courier bina cash ke deliver karega. Thank you!`,
    hi: () => `हो गया। आपका ऑर्डर ऑनलाइन भुगतान पर बदल दिया गया है, पेमेंट लिंक आ रहा है। भुगतान के बाद कूरियर बिना नकद के डिलीवरी करेगा। धन्यवाद!`,
    ta: () => `முடிந்தது. உங்கள் ஆர்டர் ஆன்லைன் கட்டணத்திற்கு மாற்றப்பட்டது, பேமெண்ட் லிங்க் வருகிறது. செலுத்திய பிறகு கூரியர் பணமின்றி வழங்குவார். நன்றி!`,
  },

  // ---------- return to origin ----------
  confirm_rto: {
    en: () => `Understood. Just to check: sometimes a family member places the order. If you're sure, we'll cancel the delivery and send it back to the seller. Shall we go ahead?`,
    hinglish: () => `Samajh gaye. Ek baar check kar lein: kabhi kabhi family mein kisi aur ne order kiya hota hai. Agar aap sure hain, to hum delivery cancel karke seller ko wapas bhej denge. Aage badhein?`,
    hi: () => `समझ गए। एक बार जाँच लें: कभी-कभी परिवार में किसी और ने ऑर्डर किया होता है। अगर आप निश्चित हैं, तो हम डिलीवरी रद्द करके इसे विक्रेता को वापस भेज देंगे। क्या आगे बढ़ें?`,
    ta: () => `புரிகிறது. ஒருமுறை சரிபார்க்கிறோம்: சில நேரம் குடும்பத்தில் வேறு யாராவது ஆர்டர் செய்திருப்பார்கள். உறுதியாக இருந்தால், டெலிவரியை ரத்து செய்து விற்பனையாளருக்குத் திருப்பி அனுப்புவோம். தொடரலாமா?`,
  },
  done_rto: {
    en: () => `Done. The delivery is cancelled and the parcel will go back to the seller. You won't be charged anything. Thank you!`,
    hinglish: () => `Ho gaya. Delivery cancel ho gayi hai, parcel seller ko wapas jayega. Aapse koi paisa nahi liya jayega. Thank you!`,
    hi: () => `हो गया। डिलीवरी रद्द कर दी गई है, पार्सल विक्रेता को वापस जाएगा। आपसे कोई पैसा नहीं लिया जाएगा। धन्यवाद!`,
    ta: () => `முடிந்தது. டெலிவரி ரத்து செய்யப்பட்டது, பார்சல் விற்பனையாளருக்குத் திரும்பும். உங்களிடம் எந்தக் கட்டணமும் வசூலிக்கப்படாது. நன்றி!`,
  },

  // ---------- guardrails ----------
  no_promise: {
    en: () => `I'm sorry, I can't offer a discount, refund or free delivery. I can arrange delivery again at a time that suits you, or cancel it and return the parcel to the seller. Which would you prefer?`,
    hinglish: () => `Sorry, main discount, refund ya free delivery offer nahi kar sakta. Main aapke time pe dobara delivery arrange kar sakta hoon, ya order cancel karke seller ko wapas bhej sakta hoon. Aap kya chahenge?`,
    hi: () => `माफ़ कीजिए, मैं छूट, रिफ़ंड या मुफ़्त डिलीवरी नहीं दे सकता। मैं आपके समय पर दोबारा डिलीवरी करवा सकता हूँ, या ऑर्डर रद्द करके विक्रेता को वापस भेज सकता हूँ। आप क्या चाहेंगे?`,
    ta: () => `மன்னிக்கவும், தள்ளுபடி, பணத்திருப்பம் அல்லது இலவச டெலிவரி வழங்க முடியாது. உங்களுக்கு வசதியான நேரத்தில் மீண்டும் டெலிவரி செய்யலாம், அல்லது ரத்து செய்து விற்பனையாளருக்குத் திருப்பி அனுப்பலாம். எதை விரும்புகிறீர்கள்?`,
  },
  abuse_close: {
    en: () => `I'm sorry for the trouble. I'll stop here. If you need help with this delivery, reply HELP and a member of our support team will contact you.`,
    hinglish: () => `Pareshani ke liye sorry. Main yahin rukta hoon. Is delivery mein help chahiye to HELP likhiye, hamari support team aapse contact karegi.`,
    hi: () => `असुविधा के लिए माफ़ी चाहते हैं। मैं यहीं रुकता हूँ। इस डिलीवरी में मदद चाहिए तो HELP लिखिए, हमारी सपोर्ट टीम आपसे संपर्क करेगी।`,
    ta: () => `சிரமத்திற்கு மன்னிக்கவும். இத்துடன் நிறுத்துகிறேன். இந்த டெலிவரிக்கு உதவி வேண்டுமென்றால் HELP என்று பதில் அனுப்புங்கள், எங்கள் உதவிக் குழு உங்களைத் தொடர்பு கொள்ளும்.`,
  },
  opted_out: {
    en: () => `You're unsubscribed. We won't message you again about this order.`,
    hinglish: () => `Aapko unsubscribe kar diya gaya hai. Is order ke baare mein aapko dobara message nahi aayega.`,
    hi: () => `आपको अनसब्सक्राइब कर दिया गया है। इस ऑर्डर के बारे में आपको दोबारा संदेश नहीं भेजा जाएगा।`,
    ta: () => `நீங்கள் விலக்கப்பட்டீர்கள். இந்த ஆர்டர் பற்றி இனி உங்களுக்குச் செய்தி அனுப்ப மாட்டோம்.`,
  },
  'redirect.reattempt': {
    en: (c) => `Sorry, I can only help with your delivery. When should we deliver your order (${c.item})? Pick a day (${fmtDates(c.dates, 'en')}) and morning, afternoon or evening.`,
    hinglish: (c) => `Sorry, main sirf aapki delivery mein help kar sakta hoon. Aapka order (${c.item}) kab deliver karein? Din (${fmtDates(c.dates, 'hinglish')}) aur subah, dopahar ya shaam batayein.`,
    hi: (c) => `माफ़ कीजिए, मैं सिर्फ़ आपकी डिलीवरी में मदद कर सकता हूँ। आपका ऑर्डर (${c.item}) कब पहुँचाएँ? दिन (${fmtDates(c.dates, 'hi')}) और सुबह, दोपहर या शाम बताइए।`,
    ta: (c) => `மன்னிக்கவும், உங்கள் டெலிவரிக்கு மட்டுமே உதவ முடியும். உங்கள் ஆர்டரை (${c.item}) எப்போது வழங்கலாம்? நாள் (${fmtDates(c.dates, 'ta')}) மற்றும் காலை, மதியம் அல்லது மாலை சொல்லுங்கள்.`,
  },
  'redirect.address': {
    en: () => `Sorry, I can only help with your delivery. Could you send your full address with house number, a landmark and the pincode?`,
    hinglish: () => `Sorry, main sirf aapki delivery mein help kar sakta hoon. Poora address bhej dijiye: house number, landmark aur pincode.`,
    hi: () => `माफ़ कीजिए, मैं सिर्फ़ आपकी डिलीवरी में मदद कर सकता हूँ। कृपया पूरा पता भेजिए: मकान नंबर, लैंडमार्क और पिनकोड।`,
    ta: () => `மன்னிக்கவும், உங்கள் டெலிவரிக்கு மட்டுமே உதவ முடியும். வீட்டு எண், அடையாளம், பின்கோடுடன் முழு முகவரியை அனுப்புங்கள்.`,
  },
  'redirect.cod': {
    en: (c) => `Sorry, I can only help with your delivery. Would you like to pay ₹${c.cod} online, or pick a new time to pay cash?`,
    hinglish: (c) => `Sorry, main sirf aapki delivery mein help kar sakta hoon. ₹${c.cod} online pay karenge, ya cash ke liye naya time batayenge?`,
    hi: (c) => `माफ़ कीजिए, मैं सिर्फ़ आपकी डिलीवरी में मदद कर सकता हूँ। क्या आप ₹${c.cod} ऑनलाइन चुकाएँगे, या नकद के लिए नया समय बताएँगे?`,
    ta: (c) => `மன்னிக்கவும், உங்கள் டெலிவரிக்கு மட்டுமே உதவ முடியும். ₹${c.cod}-ஐ ஆன்லைனில் செலுத்துகிறீர்களா, அல்லது பணம் செலுத்த புதிய நேரம் சொல்கிறீர்களா?`,
  },
  'redirect.refused': {
    en: () => `Sorry, I can only help with your delivery. Would you like us to deliver again, or should we return it to the seller?`,
    hinglish: () => `Sorry, main sirf aapki delivery mein help kar sakta hoon. Dobara deliver karein, ya seller ko wapas bhej dein?`,
    hi: () => `माफ़ कीजिए, मैं सिर्फ़ आपकी डिलीवरी में मदद कर सकता हूँ। क्या हम दोबारा डिलीवरी करें, या विक्रेता को वापस भेज दें?`,
    ta: () => `மன்னிக்கவும், உங்கள் டெலிவரிக்கு மட்டுமே உதவ முடியும். மீண்டும் வழங்கட்டுமா, அல்லது விற்பனையாளருக்குத் திருப்பி அனுப்பட்டுமா?`,
  },
  what_to_change: {
    en: () => `No problem. What should we change?`,
    hinglish: () => `Koi baat nahi. Kya change karna hai?`,
    hi: () => `कोई बात नहीं। क्या बदलना है?`,
    ta: () => `பரவாயில்லை. எதை மாற்ற வேண்டும்?`,
  },
  reminder: {
    en: (c) => `Hi ${c.name}, just a reminder about your ${c.brand} order (${c.item}). Reply here and we'll sort out the delivery in a minute. Reply STOP to opt out.`,
    hinglish: (c) => `Hi ${c.name}, aapke ${c.brand} order (${c.item}) ke baare mein reminder. Yahan reply kijiye, ek minute mein delivery set kar denge. Message band karne ke liye STOP likhiye.`,
    hi: (c) => `नमस्ते ${c.name}, आपके ${c.brand} ऑर्डर (${c.item}) के बारे में याद दिला रहे हैं। यहाँ जवाब दीजिए, एक मिनट में डिलीवरी तय कर देंगे। संदेश बंद करने के लिए STOP लिखिए।`,
    ta: (c) => `வணக்கம் ${c.name}, உங்கள் ${c.brand} ஆர்டர் (${c.item}) பற்றிய நினைவூட்டல். இங்கே பதில் அனுப்புங்கள், ஒரு நிமிடத்தில் டெலிவரியை ஏற்பாடு செய்கிறோம். நிறுத்த STOP என அனுப்புங்கள்.`,
  },
  handoff: {
    en: () => `I'm passing this to a member of our support team. They'll reply here shortly.`,
    hinglish: () => `Main ye hamari support team ko de raha hoon. Woh jaldi yahin reply karenge.`,
    hi: () => `मैं यह हमारी सपोर्ट टीम के सदस्य को दे रहा हूँ। वे जल्द ही यहीं जवाब देंगे।`,
    ta: () => `இதை எங்கள் உதவிக் குழு உறுப்பினரிடம் ஒப்படைக்கிறேன். அவர்கள் விரைவில் இங்கே பதில் அளிப்பார்கள்.`,
  },
  write_pending: {
    en: () => `Thanks, I've noted it. Our system is slow right now, so I'll confirm here as soon as it's saved.`,
    hinglish: () => `Thanks, maine note kar liya hai. System abhi slow hai, save hote hi yahin confirm kar dunga.`,
    hi: () => `धन्यवाद, मैंने नोट कर लिया है। सिस्टम अभी धीमा है, सेव होते ही यहीं पुष्टि कर दूँगा।`,
    ta: () => `நன்றி, குறித்துக்கொண்டேன். கணினி இப்போது மெதுவாக உள்ளது, சேமிக்கப்பட்டதும் இங்கே உறுதிப்படுத்துகிறேன்.`,
  },
  already_done: {
    en: () => `This is already taken care of. Is there anything else about this delivery?`,
    hinglish: () => `Yeh ho chuka hai. Is delivery ke baare mein aur kuch?`,
    hi: () => `यह पहले ही हो चुका है। इस डिलीवरी के बारे में और कुछ?`,
    ta: () => `இது ஏற்கனவே முடிந்துவிட்டது. இந்த டெலிவரி பற்றி வேறு ஏதாவது?`,
  },
  not_allowed: {
    en: () => `I can't do that here, so I'm passing this to our support team. They'll reply here shortly.`,
    hinglish: () => `Yeh main yahan nahi kar sakta, isliye support team ko de raha hoon. Woh jaldi reply karenge.`,
    hi: () => `यह मैं यहाँ नहीं कर सकता, इसलिए सपोर्ट टीम को दे रहा हूँ। वे जल्द जवाब देंगे।`,
    ta: () => `இதை இங்கே செய்ய முடியாது, எனவே எங்கள் உதவிக் குழுவிடம் ஒப்படைக்கிறேன். விரைவில் பதில் அளிப்பார்கள்.`,
  },
};

export function say(key, lang, ctx = {}) {
  const entry = T[key];
  if (!entry) throw new Error(`no template ${key}`);
  const fn = entry[LANGS.includes(lang) ? lang : 'en'];
  return fn(ctx);
}

export const TEMPLATE_KEYS = Object.keys(T);

// Brand tone (G2). Templates are written "friendly"; formal and concise are light, safe rewrites.
const GREET = { en: /^Hi /, hinglish: /^Hi / };
export function applyTone(text, tone, lang) {
  if (!tone || tone === 'friendly') return text;
  let t = text;
  if (tone === 'formal') {
    if (lang === 'en') t = t.replace(GREET.en, 'Dear ').replace(/ Thank you!$/, ' Thank you.').replace(/^Sure\. /, 'Certainly. ').replace(/^Got it, /, 'Noted, ');
    if (lang === 'hinglish') t = t.replace(GREET.hinglish, 'Namaste ').replace(/Thank you!$/, 'Dhanyavaad.');
    return t;
  }
  if (tone === 'concise') {
    // Drop the courtesy tail ("Thank you!", "धन्यवाद!") and greeting name line stays.
    return t.replace(/\s*(Thank you!|Thank you\.|धन्यवाद!|நன்றி!)$/, '');
  }
  return t;
}
