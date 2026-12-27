// Hides a customer's address from the model and from logs. A list of "address words" can never be
// complete, so this works the other way round: in a message that looks like an address, only everyday
// words (below) and city names stay readable; every other word and every number becomes a token.
//   "Flat 12, Shanti Apartments, near SBI ATM, Pune 411021"
//   "Flat <NUM_1>, <ADDR_1>, near <ADDR_2>, Pune <NUM_2>"
// The model can still tell street from landmark, and code swaps the real text back in afterwards.
import { looksLikeAddress } from './rules.js';
import { knownCity } from '../lib/cities.js';

const WORDS = `
flat house home plot door room no number num hno address addr full complete new old correct right wrong incomplete missing change changed update updated
sector block phase wing floor cross state pincode pin code zip postal landmark
near nearby opposite opp behind beside next front of in on at to from by and or the a an is it its it's are am was be this that there here
i me my we our us you your he she they his her their please pls plz kindly sorry thanks thank hi hello hey ok okay yes no not don't dont do does did can could will would should have has
deliver delivery delivered send come coming came bring courier parcel package order ordered want need give call called again wait minute second sec time when what where which who how why
today tomorrow day after before morning afternoon noon evening night am pm around about monday tuesday wednesday thursday friday saturday sunday mon tue wed thu fri sat sun
jan feb mar apr may jun jul aug sep oct nov dec january february march april june july august september october november december
cash online pay payment upi cancel return back stop help know sure but so just only also with without for if as same
hai hain hoon hu ho tha thi the galat sahi theek thik haan han ji nahi nahin mat mera meri mere mujhe hum hamara aap aapka apna naya purana pata ghar makan makaan dukan
ke ka ki ko se mein me par pe paas pass saamne samne peeche piche bagal wala wali aur ya bhi kal parso aaj subah dopahar shaam sham raat baje bhejo bhej dena dijiye do karo kar kijiye aana aao chahiye
है हैं हूँ हूं था थी गलत सही ठीक हाँ हां जी नहीं मत मेरा मेरी मेरे मुझे हम हमारा आप नया पता पूरा घर मकान नंबर फ्लैट फ़्लैट सेक्टर ब्लॉक मंज़िल मंजिल पिनकोड पिन कोड लैंडमार्क
के का की को से में पर पास सामने पीछे बगल वाला वाली और या भी कल परसों आज सुबह दोपहर शाम रात बजे भेजो भेज दीजिए दो करो कर आना चाहिए यह ये वह
முகவரி தவறு சரி சரியான ஆம் ஆமாம் இல்லை என் எங்கள் புதிய வீடு வீட்டு எண் பிளாட் பின்கோடு லேண்ட்மார்க் அடையாளம்
அருகில் எதிரில் பின்னால் அடுத்த மற்றும் அல்லது நாளை மறுநாள் இன்று காலை மதியம் மாலை இரவு மணி அனுப்புங்கள் வாருங்கள் வேண்டும் இது
माफ़ माफ़ माफ कीजिए करें करना क्षमा सॉरी धन्यवाद नमस्ते कृपया ऑर्डर डिलीवरी கூரியர் மன்னிக்கவும் மன்னியுங்கள் சாரி நன்றி வணக்கம் தயவுசெய்து ஆர்டர் டெலிவரி apologies apology pardon maaf maafi mistake oops actually
`.trim().split(/\s+/);

// Ordinary on their own, but part of the name beside a hidden word: "MG Road", "City Mall".
const NAME_PARTS = new Set(`
city main road rd street st lane nagar colony society area town village district tower office shop gali mohalla
नगर कॉलोनी रोड सड़क गली शहर தெரு சாலை நகர் காலனி நகரம்
`.trim().split(/\s+/));

// Cities stay readable: they say little about a person, and the model has to pick out the city.
const CITIES = `
ahmedabad surat vadodara rajkot nagpur nashik nasik thane aurangabad solapur kolhapur indore bhopal gwalior jabalpur raipur ranchi jamshedpur dhanbad gaya
kanpur agra varanasi meerut prayagraj allahabad ghaziabad noida gurgaon gurugram faridabad ludhiana amritsar jalandhar chandigarh dehradun
jodhpur udaipur kota ajmer kolkata howrah guwahati bhubaneswar cuttack visakhapatnam vizag vijayawada guntur warangal secunderabad
mysore mysuru mangalore hubli kochi cochin kozhikode thiruvananthapuram trivandrum madurai trichy salem tiruppur tirupur erode vellore puducherry goa
नासिक नाशिक ठाणे नागपुर इंदौर भोपाल कानपुर आगरा वाराणसी नोएडा गुड़गांव कोलकाता நாசிக் மதுரை சேலம் திருப்பூர் ஈரோடு
`.trim().split(/\s+/);

const KEEP = new Set([...WORDS, ...CITIES]);
const WORD = /<[A-Z_]+_\d+>|[\p{L}\p{M}\p{N}]+(?:['’&./-][\p{L}\p{M}\p{N}]+)*/gu;
// Numbers that are a time or a date, not a house number.
const CLOCK_AFTER = /^\s*(?:am|pm|a\.m|p\.m|baje|o'?clock|बजे|மணி|days?|din|दिन|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?![\p{L}\p{M}])/iu;

export function hideAddress(text, token) {
  const out = String(text).replace(WORD, (w, offset, all) => {
    if (w.startsWith('<')) return w;
    if (/\p{N}/u.test(w)) return /^\d{1,2}(?:[:.]\d{2})?$/.test(w) && CLOCK_AFTER.test(all.slice(offset + w.length)) || /^\d{1,2}(?:am|pm)$/i.test(w) ? w : token('NUM', w);
    if (KEEP.has(w.toLowerCase()) || knownCity(w)) return w;
    return NAME_PARTS.has(w.toLowerCase()) ? `\u0001${w}\u0003` : `\u0001${w}\u0002`;
  });
  // "Shanti Vihar" is one name: neighbouring marked words share one token, if any of them must be hidden.
  return out.replace(/\u0001[^\u0001-\u0003]*[\u0002\u0003](?:\s+\u0001[^\u0001-\u0003]*[\u0002\u0003])*/g, (run) => {
    const plain = run.replace(/[\u0001-\u0003]/g, '');
    return run.includes('\u0002') ? token('ADDR', plain) : plain;
  });
}

// Is the customer giving us (part of) an address here, going by the words or by what we just asked?
export function isAddressMessage(text, { intent, reasonCode, state, draft } = {}) {
  if (looksLikeAddress(text)) return true;
  if (intent !== 'unclear') return false;
  const a = state === 'collecting' ? draft?.address : null;
  if (a) return !a.cityAsks || a.askedLandmark || /\d/.test(text) || String(text).trim().split(/\s+/).length > 4;
  return reasonCode === 'ADDRESS_ISSUE';
}
