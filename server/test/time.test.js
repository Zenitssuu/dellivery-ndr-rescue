import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, afterWrite, mergeExtractions } from '../agent/engine.js';
import { extractByRules } from '../agent/rules.js';
import { say, LANGS } from '../agent/templates.js';
import { timeOf, fmtTime, slotForTime } from '../lib/times.js';

const MONDAY = new Date('2026-12-28T06:00:00Z'); // 11:30 IST
const start = (over = {}) => ({ state: 'opened', draft: {}, reasonCode: 'CUSTOMER_NOT_REACHABLE', brand: 'B', cod: 399, now: MONDAY, language: 'en', ...over });
async function play(conv, turns, llm = {}) {
  let c = { ...conv };
  let d;
  for (const t of turns) {
    const rules = extractByRules(t, { now: c.now, state: c.state, reason: c.reasonCode });
    d = await decide(c, t, mergeExtractions(t, rules, llm[t]));
    c = { ...c, state: d.state, pending: d.pending, draft: d.draft };
  }
  return d;
}

test('reads one clock time in all four languages', () => {
  const cases = {
    'come around 6 PM': '18:00', '6pm': '18:00', '6:30 p.m. please': '18:30', '10 am': '10:00', '12 pm': '12:00', '18:15': '18:15',
    'kal shaam 6 baje': '18:00', 'subah 10 baje': '10:00', '3 baje': '15:00', 'कल शाम 6 बजे': '18:00', 'நாளை மாலை 6 மணி': '18:00',
    'tomorrow around 6': '18:00', 'day after tomorrow 6 pm': '18:00', "11 o'clock": '11:00',
  };
  for (const [t, want] of Object.entries(cases)) assert.equal(timeOf(t), want, t);
});

test('does not read a preference where there is none', () => {
  for (const t of ['tomorrow evening', 'between 6 and 7 pm', '6-7 pm', '6 se 8 baje', 'after 6 pm', '6 baje ke baad', 'not 6 pm', '6 baje mat aana',
    'the courier came at 6 pm', '10 pm', '7 am', '25 pm', '6:75 pm', 'morning 6 pm', 'flat 6, sector 21', 'pincode 411021', 'in 2 days', '₹399']) {
    assert.equal(timeOf(t), null, t);
  }
  assert.deepEqual(['09:00', '12:59', '13:00', '17:00', '20:59', '21:00', '08:59'].map(slotForTime), ['morning', 'morning', 'afternoon', 'evening', 'evening', null, null]);
});

test('"yes, around 6 PM" in the slot we read back books at once and tells the courier', async () => {
  const d = await play(start(), ['tomorrow evening', 'yes, come around 6 PM']);
  assert.equal(d.write.payload.slot, 'evening');
  assert.match(d.write.payload.note, /prefers around 6 PM/);
  const done = afterWrite(start(), d, { ok: true }).replies.at(-1).text;
  assert.match(done, /asked the courier to come around 6 PM/);
  assert.match(done, /5–9 PM/);
  assert.doesNotMatch(done, /will (come|deliver|be there) (at|around)/i);
});

test('the call from the screenshot: Claude hears the yes, one confirmation is enough', async () => {
  const t = "Here it's correct you should come around 6 PM";
  const llm = { language: 'en', intent: 'reschedule', confirmation: 'yes', day_offset: null, slot: 'evening', address: {} };
  const d = await play(start(), ['day after tomorrow evening', t], { [t]: llm });
  assert.match(d.write.payload.note, /6 PM/);
  assert.ok((await play(start(), ['day after tomorrow evening', t])).write, 'rules alone hear the yes too');
  for (const no of ["it's not correct, 6 pm", 'come around 6 PM', 'is it correct?']) assert.equal((await play(start(), ['day after tomorrow evening', no])).write, null, no);
  const u = 'come around 6 PM';
  const unsure = await play(start(), ['day after tomorrow evening', u], { [u]: { ...llm, confirmation: 'none' } });
  assert.equal(unsure.write, null);
  assert.match(unsure.replies[0].text, /around 6 PM/);
});

test('a time in another slot or day is a change and needs a fresh yes', async () => {
  const slot = await play(start(), ['tomorrow evening', 'yes, 3 pm']);
  assert.equal(slot.write, null);
  assert.deepEqual([slot.pending.slot, slot.pending.time], ['afternoon', '15:00']);
  const day = await play(start(), ['tomorrow evening', 'yes, day after tomorrow 6 pm']);
  assert.equal(day.write, null);
  assert.equal(day.pending.date, '2026-12-30');
});

test('time first, day later; and moving the slot drops the old time', async () => {
  assert.equal((await play(start(), ['6 pm', 'tomorrow'])).pending.time, '18:00');
  const moved = await play(start(), ['tomorrow 6 pm', 'no, morning']);
  assert.equal(moved.pending.slot, 'morning');
  assert.equal(moved.pending.time, undefined);
});

test('a time already past today is not repeated back; no time leaves the note as before', async () => {
  assert.equal((await play(start(), ['today 10 am'])).pending.time, undefined);
  const d = await play(start(), ['tomorrow evening', 'yes']);
  assert.equal(d.write.payload.note, 'NDR rescue: customer chose evening');
});

test('every language says the time in both messages, and nothing extra without one', () => {
  for (const l of LANGS) for (const k of ['confirm_reattempt', 'done_reattempt']) {
    const c = { date: '2026-12-29', slot: 'evening', cod: 399 };
    assert.ok(say(k, l, { ...c, time: '18:30' }).includes(fmtTime('18:30', l)), `${k} ${l}`);
    assert.doesNotMatch(say(k, l, c), /undefined|18:30|6:30/);
  }
});

test('a time is not mistaken for a house number, and an address with a time still is one', () => {
  const ex = (t) => extractByRules(t, { now: MONDAY, state: 'collecting', reason: 'ADDRESS_ISSUE' });
  assert.deepEqual([ex('tomorrow 6 pm').intent, ex('tomorrow 6 pm').address.line1], ['reschedule', null]);
  for (const t of ['tomorrow after 6 pm', 'tomorrow 10 pm']) assert.equal(ex(t).intent, 'reschedule', t);
  assert.equal(ex('Flat 302, Sector 21, near SBI ATM, pincode 411021, come at 6 pm').intent, 'address_change');
});
