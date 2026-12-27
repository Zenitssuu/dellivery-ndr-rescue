import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, mergeExtractions, pendingToWrite } from '../agent/engine.js';
import { extractByRules, parseAddress } from '../agent/rules.js';
import { resolveCity, areaOf, cleanCity, splitCity } from '../lib/cities.js';
import { shipmentReflects } from '../tms/writes.js';

const MONDAY = new Date('2026-12-28T06:00:00Z');
const MUMBAI = { city: 'Mumbai', pincode: '400013' };
const start = (over = {}) => ({ state: 'opened', draft: {}, reasonCode: 'ADDRESS_ISSUE', brand: 'B', cod: 399, now: MONDAY, language: 'en', ...MUMBAI, ...over });
const ok = async (pin) => ({ pincode: pin, valid: true, serviceable: true });

// Plays messages through the engine; `llm` optionally supplies Claude's reading for a message.
async function play(conv, turns, llm = {}) {
  let c = { ...conv };
  let d;
  for (const t of turns) {
    const rules = extractByRules(t, { now: MONDAY, state: c.state, reason: c.reasonCode });
    d = await decide(c, t, mergeExtractions(t, rules, llm[t]), { checkPincode: ok });
    c = { ...c, state: d.state, pending: d.pending, draft: d.draft, unclearCount: d.unclearCount };
  }
  return d;
}
const key = (d) => d.replies.at(-1)?.key;
const reading = (address, over = {}) => ({ language: 'en', intent: 'address_change', confirmation: 'none', day_offset: null, slot: null, address: { line1: null, landmark: null, pincode: null, city: null, ...address }, ...over });
const ADDR = 'Flat 302, Shanti Apartments, Sector 21, near SBI ATM';

test('a new pincode in another city never keeps the old city, in the read-back or the write', async () => {
  const d = await play(start(), [`${ADDR}, pincode 411021`]);
  assert.equal(key(d), 'confirm_address');
  assert.match(d.replies[0].text, /Pune, 411021/);
  assert.doesNotMatch(d.replies[0].text, /Mumbai/);
  const yes = await play(start(), [`${ADDR}, pincode 411021`, 'yes']);
  assert.equal(yes.write.payload.city, 'Pune');
});

test('rejected 5-digit pincode, then the right one, resolves the new city', async () => {
  const d = await play(start(), [`${ADDR}, pincode 41102`, 'Sorry, 411021 hai', 'yes']);
  assert.deepEqual(d.write.payload, { line1: 'Flat 302, Shanti Apartments, Sector 21', landmark: 'SBI ATM', city: 'Pune', pincode: '411021' });
});

test('same area keeps the city on file, even one the table does not know', async () => {
  assert.equal((await play(start(), [`${ADDR}, pincode 400050`])).pending.city, 'Mumbai');
  assert.equal(resolveCity({ pincode: '422002', onFile: { city: 'Nashik', pincode: '422001' } }), 'Nashik');
});

test('one 3-digit area can hold two cities: Thane and Tiruppur are asked about, not guessed', async () => {
  assert.equal(resolveCity({ pincode: '400601', onFile: MUMBAI }), null);
  assert.equal(resolveCity({ pincode: '641601', onFile: { city: 'Coimbatore', pincode: '641012' } }), null);
  assert.equal(resolveCity({ pincode: '400602', onFile: { city: 'Thane', pincode: '400601' } }), 'Thane');
  assert.equal(key(await play(start(), [`${ADDR}, pincode 400601`])), 'ask_city');
});

test('city on file is ignored when its pincode is missing or malformed', () => {
  assert.equal(resolveCity({ pincode: '422001', onFile: { city: 'Mumbai' } }), null);
  assert.equal(resolveCity({ pincode: '422001', onFile: { city: 'Mumbai', pincode: '4000' } }), null);
  assert.equal(resolveCity({ pincode: '422001' }), null);
  assert.equal(resolveCity({ pincode: '400013', onFile: { city: '', pincode: '400013' } }), 'Mumbai');
  assert.equal(resolveCity({ pincode: 400014, onFile: { city: 'Mumbai', pincode: 400013 } }), 'Mumbai');
  assert.equal(areaOf('011021'), null);
});

test('unknown area: ask, take the answer, then confirm and write it (Claude down)', async () => {
  for (const answer of ['Nashik', 'Nashik hai', 'nashik.']) {
    const d = await play(start(), [`${ADDR}, pincode 422001`, answer]);
    assert.equal(key(d), 'confirm_address', answer);
    assert.match(d.pending.city, /^nashik$/i);
  }
  const yes = await play(start(), [`${ADDR}, pincode 422001`, 'Nashik', 'yes']);
  assert.equal(yes.write.payload.city, 'Nashik');
});

test('unknown area: the answer read by Claude is used', async () => {
  const d = await play(start(), [`${ADDR}, pincode 422001`, 'it is in Nashik'], { 'it is in Nashik': reading({ city: 'Nashik' }) });
  assert.equal(d.pending.city, 'Nashik');
});

test('unknown area: a non-answer never becomes a city and ends with ops, not a guess', async () => {
  const unclear = reading({}, { intent: 'unclear' });
  const again = await play(start(), [`${ADDR}, pincode 422001`, 'no idea'], { 'no idea': unclear });
  assert.equal(key(again), 'ask_city');
  const d = await play(start(), [`${ADDR}, pincode 422001`, 'yes', '12345 ???', 'yes', 'yes'], { '12345 ???': unclear });
  assert.equal(d.write, null);
  const h = await play(start(), [`${ADDR}, pincode 422001`, 'a?', 'b?', 'c?'], { 'a?': unclear, 'b?': unclear, 'c?': unclear });
  assert.equal(h.state, 'handed_to_ops');
});

test('STOP, HELP and rescheduling still work while we wait for the city', async () => {
  const first = `${ADDR}, pincode 422001`;
  assert.equal((await play(start(), [first, 'STOP'])).state, 'opted_out');
  assert.equal((await play(start(), [first, 'help'])).state, 'handed_to_ops');
  assert.equal(key(await play(start(), [first, 'tomorrow evening'])), 'confirm_reattempt');
});

test('a city the customer gives is used, not repeated in line1', async () => {
  for (const t of [`${ADDR}, Pune, 411021`, `${ADDR}, Pune 411021`, `${ADDR}, Pune - 411021`, `${ADDR}, Pune pincode 411021`]) {
    const a = parseAddress(t);
    assert.deepEqual([a.line1, a.city, a.pincode], ['Flat 302, Shanti Apartments, Sector 21', 'Pune', '411021'], t);
  }
  const msg = `${ADDR}, Pune, 411021`;
  const d = await play(start(), [msg], { [msg]: reading({ line1: 'Flat 302, Sector 21, Pune', landmark: 'SBI ATM', pincode: '411021' }) });
  assert.equal(d.pending.line1, 'Flat 302, Sector 21');
  assert.equal(d.replies[0].text.match(/Pune/g).length, 1);
  assert.equal(splitCity('Pune').line1, 'Pune');
  assert.deepEqual(splitCity('Flat 3, Pune Road'), { line1: 'Flat 3, Pune Road', city: null });
});

test('customer wording: aliases, suburbs, and a city that contradicts the pincode', () => {
  assert.equal(cleanCity('bangalore'), 'Bengaluru');
  assert.equal(cleanCity('पुणे'), 'Pune');
  assert.equal(cleanCity('<NUM_1>'), null);
  assert.equal(cleanCity(' '), null);
  assert.equal(resolveCity({ pincode: '411018', stated: 'Pimpri', onFile: MUMBAI }), 'Pimpri');
  assert.equal(resolveCity({ pincode: '400601', stated: 'Thane', onFile: MUMBAI }), 'Thane');
  assert.equal(resolveCity({ pincode: '411021', stated: 'Mumbai', onFile: MUMBAI }), 'Pune');
});

test('changing the pincode or city while confirming re-resolves and asks for a fresh yes', async () => {
  const pin = await play(start(), [`${ADDR}, Pune, 411021`, 'pincode is 560038']);
  assert.equal(pin.write, null);
  assert.equal(pin.pending.city, 'Bengaluru');
  const msg = 'yes but the city is Pimpri';
  const city = await play(start(), [`${ADDR}, 411018`, msg], { [msg]: reading({ city: 'Pimpri' }) });
  assert.equal(city.write, null);
  assert.equal(city.pending.city, 'Pimpri');
  const same = 'yes deliver to Pune';
  const yes = await play(start(), [`${ADDR}, 411021`, same], { [same]: reading({ city: 'Pune' }, { intent: 'confirm' }) });
  assert.equal(yes.write?.payload.city, 'Pune');
});

test('a landmark-only change keeps the resolved city', async () => {
  const d = await play(start(), [`${ADDR}, 411021`, 'landmark City Mall']);
  assert.equal(d.pending.city, 'Pune');
  assert.equal(d.pending.landmark, 'City Mall');
});

test('read-back after a lost response does not accept the old city as success', () => {
  const p = pendingToWrite({ action: 'address', line1: 'Flat 1', landmark: null, pincode: '411021', city: 'Pune' }).payload;
  assert.equal(shipmentReflects('address', p, { address: { line1: 'Flat 1', pincode: '411021', city: 'Mumbai' } }), false);
  assert.equal(shipmentReflects('address', p, { address: { line1: 'Flat 1', pincode: 411021, city: 'Pune' } }), true);
});

test('a pincode Claude repeats as line1 never replaces the street address', async () => {
  const fix = 'Sorry, 411021 hai';
  for (const line1 of ['411021', 'pincode 411021', 'Pin: 411021.']) {
    const d = await play(start(), [`${ADDR}, pincode 41102`, fix], { [fix]: reading({ line1, pincode: '411021' }) });
    assert.equal(d.pending.line1, 'Flat 302, Shanti Apartments, Sector 21', line1);
  }
  const m = (line1) => mergeExtractions('x', extractByRules('x', { now: MONDAY }), reading({ line1 })).address.line1;
  assert.equal(m('302'), '302');
  assert.equal(m('Plot 12345'), 'Plot 12345');
});

test('"no landmark" goes on to the read-back instead of asking again', async () => {
  for (const no of ['no', 'no landmark', 'nahi hai', 'नहीं']) {
    const d = await play(start(), ['Flat 7, Rose Villa, pincode 411021', no], { [no]: reading({}, { intent: 'unclear' }) });
    assert.equal(key(d), 'confirm_address', no);
    assert.equal(d.pending.landmark, null);
    assert.equal(d.write, null);
  }
});
