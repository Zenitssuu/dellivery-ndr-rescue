import { test } from 'node:test';
import assert from 'node:assert/strict';
import { speakable, digitsToText, voiceOpening, voiceFor } from '../voice/speech.js';
import { withinCallingHours, callParams } from '../voice/calls.js';

test('chat replies become sayable text', () => {
  const s = speakable('Booked: Friday, 26 Dec, evening (5–9 PM) for Mattress (₹1,299). Reply YES / NO 👍', 'en');
  assert.equal(s, 'Booked: Friday, 26 Dec, evening 5 to 9 PM for Mattress 1,299 rupees. Reply YES or NO');
  assert.match(speakable('₹499 कैश', 'hi'), /499 रुपये/);
});

test('keypad 1/2 map to yes/no in the call language', () => {
  assert.equal(digitsToText('1', 'hi'), 'हाँ');
  assert.equal(digitsToText('2', 'ta'), 'இல்லை');
  assert.equal(digitsToText('9', 'en'), '');
});

test('spoken opening asks the right question per reason', () => {
  const ctx = { name: 'Asha', brand: 'Wakefit', item: 'Mattress' };
  assert.match(voiceOpening('ADDRESS_ISSUE', 'en', ctx), /full address/);
  assert.match(voiceOpening('CUSTOMER_NOT_REACHABLE', 'hinglish', ctx), /kal shaam/);
  assert.match(voiceOpening('COD_NOT_READY', 'en', ctx), /pay online/);
  assert.equal(voiceFor('ta').speech, 'ta-IN');
});

test('automatic calls only in calling hours (IST)', () => {
  assert.equal(withinCallingHours(new Date('2026-12-26T05:00:00Z')), true);  // 10:30 IST
  assert.equal(withinCallingHours(new Date('2026-12-26T16:00:00Z')), false); // 21:30 IST
  assert.equal(withinCallingHours(new Date('2026-12-26T03:00:00Z')), false); // 08:30 IST
});

test('the call request carries only what a Twilio trial accepts', () => {
  const p = callParams({ to: '+910000000000', from: '+10000000000', base: 'https://x.test/api/voice/tok', callId: 7 });
  assert.deepEqual(Object.keys(p).sort(), ['from', 'statusCallback', 'to', 'url']);
  assert.equal(p.url, 'https://x.test/api/voice/tok/answer?call=7');
  assert.equal(p.statusCallback, 'https://x.test/api/voice/tok/status?call=7');
});
