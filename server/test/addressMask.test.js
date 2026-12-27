import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { buildLlmInput } from '../agent/llmInput.js';
import { maskForLog } from '../agent/pii.js';
import { extractByRules } from '../agent/rules.js';
import { decide } from '../agent/engine.js';
import { simulate } from '../eval/harness.js';
import { TmsClient } from '../tms/client.js';

const now = new Date('2026-12-28T06:00:00Z');
const input = (text, over = {}) => {
  const c = { state: 'opened', reasonCode: 'ADDRESS_ISSUE', draft: {}, pending: null, ...over };
  const rules = extractByRules(text, { now, state: c.state, reason: c.reasonCode });
  return buildLlmInput({ text, rules, now, customer: { name: 'Asha Verma', phone: '919876543210' }, addressOnFile: '108, Civil Lines', ...c });
};

test('no part of a typed address reaches the model, in any language, and it all comes back', () => {
  const cases = [
    ['Flat 12, Shanti Apartments, Sector 21, near SBI ATM, pincode 411021', /\b12\b|Shanti|\b21\b|SBI|ATM|411021/i],
    ['my house is B-17 Green Park Extension opposite to Hanuman temple 600020', /B-17|Green|Park|Hanuman|temple|600020/i],
    ['Address galat hai. House 14, 2nd Cross, Kamaraj Nagar, Government school ke paas, pincode 400021', /\b14\b|2nd|Kamaraj|Government|school|400021/i],
    ['पता गलत है। फ्लैट 7, शांति विहार, हनुमान मंदिर के पास, पिनकोड 226010', /7|शांति|विहार|हनुमान|मंदिर|226010/],
    ['முகவரி தவறு. 5/2, காந்தி தெரு, முருகன் கோவில் அருகில், பின்கோடு 600020', /5\/2|காந்தி|முருகன்|கோவில்|600020/],
  ];
  for (const [text, secret] of cases) {
    const { maskedText, masker } = input(text);
    assert.doesNotMatch(maskedText.replace(/<[A-Z_]+_\d+>/g, '#'), secret, maskedText);
    assert.equal(masker.unmask(maskedText), text);
  }
});

test('the words the model needs stay readable', () => {
  const { maskedText } = input('Flat 12, Shanti Vihar, near SBI ATM, Pune 411021, come tomorrow at 6 pm');
  assert.equal(maskedText, 'Flat <NUM_1>, <ADDR_1>, near <ADDR_2>, Pune <NUM_2>, come tomorrow at 6 pm');
});

test('names with an everyday word in them are hidden whole', () => {
  assert.equal(input('flat 12 rose villa mg road behind city mall bangalore 560038').maskedText, 'flat <NUM_1> <ADDR_1> behind <ADDR_2> bangalore <NUM_2>');
  assert.equal(input('the city is wrong, pincode 411021').maskedText, 'the city is wrong, pincode <NUM_1>');
});

test('an apology with a corrected pincode stays readable, and can never become the street', async () => {
  for (const t of ['माफ़ कीजिए, 800012 है', 'மன்னிக்கவும், 641012', 'Sorry, 411021 hai']) assert.doesNotMatch(input(t).maskedText, /ADDR/, t);
  const conv = { state: 'collecting', draft: { address: { line1: 'Plot 9, Lane 4', landmark: 'School' } }, reasonCode: 'ADDRESS_ISSUE', brand: 'B', now, language: 'en' };
  const ex = { intent: 'address_change', confirmation: 'none', day_offset: null, slot: null, address: { line1: 'माफ़ कीजिए', landmark: null, pincode: '411021', city: null } };
  assert.equal((await decide(conv, 'x', ex)).pending.line1, 'Plot 9, Lane 4');
  const moved = { ...ex, address: { ...ex.address, line1: 'Flat 3, Rose Villa' } };
  assert.equal((await decide(conv, 'x', moved)).pending.line1, 'Flat 3, Rose Villa');
});

test('bare answers to our address questions are hidden; a bare city is not', () => {
  const draft = { address: { line1: 'Flat 1, Rose Villa', pincode: '411021', askedLandmark: true } };
  assert.doesNotMatch(input('Reliance Fresh', { state: 'collecting', draft }).maskedText, /Reliance|Fresh/);
  assert.equal(input('Nashik', { state: 'collecting', draft: { address: { line1: 'Flat 1', pincode: '422001', cityAsks: 1 } } }).maskedText, 'Nashik');
});

test('the address we read back and the one on file are hidden in the context too', () => {
  const pending = { action: 'address', line1: 'Flat 9, Rose Villa', landmark: 'City Mall', city: 'Pune', pincode: '411021' };
  const { context } = input('change it', { state: 'confirming', pending, lastAgentText: 'Confirm: Flat 9, Rose Villa, (City Mall), Pune, 411021. Old: 108, Civil Lines. Asha?' });
  assert.doesNotMatch(JSON.stringify(context), /Rose|Villa|City Mall|411021|Civil|Asha/);
  assert.match(context.lastAgentMessage, /Pune/);
});

test('messages that are not addresses are left readable', () => {
  for (const t of ['tomorrow evening please', 'my brother ordered it, send it back', 'can I GPay instead?', 'come around 6 pm']) {
    assert.equal(input(t, { reasonCode: 'CUSTOMER_NOT_REACHABLE' }).maskedText, t);
  }
});

test('logs hide addresses, and pincodes in TMS paths', async () => {
  assert.doesNotMatch(maskForLog('Flat 12, Shanti Apartments, near SBI ATM, 411021'), /12|Shanti|SBI|411021/);
  assert.equal(maskForLog('call me on 9876543210'), 'call me on <PHONE>');
  const logs = [];
  let n = 0;
  const c = new TmsClient({ baseUrl: 'http://x', apiKey: 'k-log', sleep: async () => {}, logger: { warn: (m, d) => logs.push(d) },
    fetchImpl: async () => (n++ ? new Response('{"valid":true}', { status: 200 }) : new Response('{}', { status: 500 })) });
  await c.checkPincode('411021');
  assert.equal(logs.length, 1);
  assert.doesNotMatch(JSON.stringify(logs), /411021/);
});

const samplesPath = new URL('../../pilot_pack/sample_conversations.jsonl', import.meta.url);
test('across the 300 samples, no house number, street, landmark or pincode is sent to the model', { skip: !existsSync(samplesPath) && 'pilot pack not present' }, async () => {
  const samples = readFileSync(samplesPath, 'utf8').trim().split('\n').map(JSON.parse).filter((s) => s.gold.action === 'address_update');
  assert.ok(samples.length > 40);
  for (const s of samples) {
    const sent = [];
    await simulate(s, { now, extract: 'llm', llm: async (t, ctx) => { sent.push(t, ctx.lastAgentMessage, ctx.pending || ''); throw new Error('capture only'); } });
    const all = sent.join('\n');
    for (const secret of [s.gold.landmark, s.gold.pincode, ...s.gold.line1.split(',').map((x) => x.trim())]) {
      assert.ok(!all.includes(secret), `${s.conversation_id}: "${secret}" in ${all}`);
    }
  }
});
