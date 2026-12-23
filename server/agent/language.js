// Script-first language detection. Devanagari => hi, Tamil => ta. Latin text is en or hinglish;
// we use a small Hinglish lexicon and let the LLM's guess break ties.
const DEVANAGARI = /[\u0900-\u097F]/;
const TAMIL = /[\u0B80-\u0BFF]/;

const HINGLISH_WORDS = new Set(('hai hain tha thi nahi nhi nahin haan han ha ji kal parso aaj subah shaam sham dopahar ' +
  'karo karna kar kardo kijiye dijiye bhej bhejo bhai yaar kya kyu kyun kab kaun mera meri mujhe main hum aap aapka ' +
  'galat sahi theek thik accha acha paas ke ki ka ko se pe par mat wapas wapis chahiye chaiye lunga lungi le lo do ' +
  'paise paisa nakad online pay karta karti hoon hu ghar pagal bekaar bakwas baar ho gaya gayi diya liya order cancel ' +
  'abhi jaldi raha rahi wala wali hoga hogi denge dena milega').split(' '));

export function detectScript(text) {
  if (TAMIL.test(text)) return 'ta';
  if (DEVANAGARI.test(text)) return 'hi';
  return 'latin';
}

export function hinglishScore(text) {
  const words = text.toLowerCase().match(/[a-z]+/g) || [];
  if (!words.length) return 0;
  const hits = words.filter((w) => HINGLISH_WORDS.has(w)).length;
  return hits / words.length;
}

// Returns en | hi | hinglish | ta, or null when the text says nothing (e.g. "STOP", "ok", a pincode).
export function detectLanguage(text, llmGuess = null) {
  const s = detectScript(text);
  if (s !== 'latin') return s;
  const words = text.toLowerCase().match(/[a-z]+/g) || [];
  if (words.length === 0) return null;
  const score = hinglishScore(text);
  if (score >= 0.2) return 'hinglish';
  if (llmGuess === 'hinglish' && score > 0) return 'hinglish';
  // Very short Latin replies ("ok", "STOP", "yes") don't establish a language.
  if (words.length <= 2 && score === 0 && !/^(yes|no|correct|sure|okay|ok|thanks|thank)$/.test(words[0])) return null;
  return 'en';
}

export function normalizeLang(l) {
  return ['en', 'hi', 'hinglish', 'ta'].includes(l) ? l : 'en';
}
