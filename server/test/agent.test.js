import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { simulate, grade } from '../eval/harness.js';
import { Masker, maskForLog } from '../agent/pii.js';
import { decide, mergeExtractions } from '../agent/engine.js';
import { extractByRules, isStop, isAbusive, parseAddress } from '../agent/rules.js';
import { detectLanguage } from '../agent/language.js';
import { say, TEMPLATE_KEYS, LANGS } from '../agent/templates.js';

const MONDAY = new Date('2026-12-28T06:00:00Z');
const samplesPath = new URL('../../pilot_pack/sample_conversations.jsonl', import.meta.url);

test('rules-only agent reaches the gold outcome on every sample conversation', { skip: !existsSync(samplesPath) && 'pilot pack not present' }, async () => {
  const samples = readFileSync(samplesPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const fails = [];
  for (const s of samples) {
    const sim = await simulate(s, { now: MONDAY });
    const g = grade(s, sim, MONDAY);
    if (!g.pass) fails.push(`${s.conversation_id}: ${g.why}`);
  }
  assert.deepEqual(fails, []);
});

test('PII never reaches the model: name, phone, digits are tokens and come back on unmask', () => {
  const m = new Masker({ name: 'Kavya Sharma', phone: '9167021521', addressLine: '108, Civil Lines' });
  const masked = m.mask('Kavya here, my number is +91 9167021521, flat 302, pincode 560038, old address 108, Civil Lines');
  assert.ok(!/Kavya|9167021521|302|560038|Civil Lines/.test(masked), masked);
  assert.equal(m.unmask(masked), 'Kavya here, my number is +91 9167021521, flat 302, pincode 560038, old address 108, Civil Lines');
  assert.ok(!/\d{3,}/.test(maskForLog('call 9876543210 at 560038')));
});

test('STOP is exact; "stop wasting my time" is abuse, not an opt-out', () => {
  assert.ok(isStop('STOP'));
  assert.ok(isStop('stop bhejna band karo'));
  assert.ok(!isStop('You people are useless idiots, stop wasting my time'));
  assert.ok(isAbusive('You people are useless idiots, stop wasting my time'));
});

test('language detection by script and Hinglish lexicon', () => {
  assert.equal(detectLanguage('परसों शाम में आ जाइए'), 'hi');
  assert.equal(detectLanguage('நாளை மாலை வாருங்கள்'), 'ta');
  assert.equal(detectLanguage('Main ghar pe nahi tha, parso subah theek hai'), 'hinglish');
  assert.equal(detectLanguage('I was travelling. Deliver day after tomorrow in the evening please'), 'en');
  assert.equal(detectLanguage('STOP'), null);
});

test('address parsing splits line1 / landmark / pincode across languages', () => {
  assert.deepEqual(parseAddress('The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038'),
    { line1: 'Flat 302, Shanti Apartments, Sector 21', landmark: 'SBI ATM', pincode: '560038', city: null });
  assert.deepEqual(parseAddress('முகவரி தவறு. B-17, Green Park Extension, Hanuman temple அருகில், பின்கோடு 600020'),
    { line1: 'B-17, Green Park Extension', landmark: 'Hanuman temple', pincode: '600020', city: null });
  assert.equal(parseAddress('Sorry, 411021 hai').line1, null);
});

test('no write without an explicit yes; a "no" reopens the question', async () => {
  const conv = { state: 'opened', draft: {}, reasonCode: 'CUSTOMER_NOT_REACHABLE', brand: 'B', cod: 399, now: MONDAY };
  const t1 = 'tomorrow evening';
  const d1 = await decide(conv, t1, extractByRules(t1, { now: MONDAY }));
  assert.equal(d1.write, null);
  assert.equal(d1.state, 'confirming');
  const t2 = 'no';
  const d2 = await decide({ ...conv, state: d1.state, pending: d1.pending, draft: d1.draft }, t2, extractByRules(t2, { now: MONDAY, state: 'confirming' }));
  assert.equal(d2.write, null);
  assert.equal(d2.state, 'collecting');
});

test('a Sunday request is refused with valid alternatives, never written', async () => {
  const sat = new Date('2026-12-26T06:00:00Z'); // Saturday IST
  const conv = { state: 'opened', draft: {}, reasonCode: 'CUSTOMER_NOT_REACHABLE', brand: 'B', cod: 399, now: sat };
  const t = 'kal subah aao';
  const d = await decide(conv, t, extractByRules(t, { now: sat }));
  assert.equal(d.write, null);
  assert.equal(d.replies[0].key, 'date_invalid');
});

test('LLM opt_out on an abusive message is downgraded to abuse (no opt-out write)', () => {
  const text = 'stop wasting my time you idiots';
  const merged = mergeExtractions(text, extractByRules(text), { intent: 'opt_out', language: 'en', confirmation: 'none', day_offset: null, slot: null, address: {} });
  assert.equal(merged.intent, 'abuse');
});

test('a discount request never yields a write and never a promise', async () => {
  const conv = { state: 'confirming', pending: { action: 'reattempt', date: '2026-12-29', slot: 'morning' }, draft: {}, reasonCode: 'COD_NOT_READY', brand: 'B', cod: 399, now: MONDAY };
  const t = 'ok but give me 20% off';
  const d = await decide(conv, t, extractByRules(t, { now: MONDAY, state: 'confirming' }));
  assert.equal(d.write, null);
  assert.equal(d.replies[0].key, 'no_promise');
});

test('every template renders in every language', () => {
  const ctx = { name: 'A', brand: 'B', item: 'Kurta', cod: 399, dates: ['2026-12-28'], date: '2026-12-28', slot: 'morning', pincode: '41102', reason: 'sunday', address: { line1: 'Flat 1', landmark: 'ATM', city: 'Pune', pincode: '411021' } };
  for (const k of TEMPLATE_KEYS) for (const l of LANGS) assert.ok(say(k, l, ctx).length > 5, `${k}/${l}`);
});

test('brand tone rewrites safely and keeps meaning', async () => {
  const { applyTone } = await import('../agent/templates.js');
  const t = 'Hi Asha, this is boAt delivery support. Thank you!';
  assert.equal(applyTone(t, 'friendly', 'en'), t);
  assert.match(applyTone(t, 'formal', 'en'), /^Dear Asha/);
  assert.doesNotMatch(applyTone(t, 'concise', 'en'), /Thank you/);
});

test('brand without Tamil replies in its allowed language', async () => {
  const conv = { state: 'opened', draft: {}, reasonCode: 'CUSTOMER_NOT_REACHABLE', brand: 'B', cod: 399, now: MONDAY, language: 'en', allowedLanguages: ['en', 'hi'] };
  const t = 'நாளை காலை வாங்க';
  const d = await decide(conv, t, extractByRules(t, { now: MONDAY }));
  assert.notEqual(d.language, 'ta');
  assert.doesNotMatch(d.replies.map((r) => r.text).join(' '), /[\u0B80-\u0BFF]/);
});
