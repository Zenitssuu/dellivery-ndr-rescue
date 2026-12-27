// End-to-end check of the grader's flow against a running server and the real TMS sandbox:
// create fresh NDRs, drive conversations through /api/eval, then read the shipment back from the TMS.
// Usage: BASE_URL=http://localhost:3000 node --env-file=.env server/scripts/e2e-eval.js
import { TmsClient } from '../tms/client.js';
import { addDays, istDate, resolveDayOffset } from '../lib/dates.js';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const KEY = process.env.TMS_API_KEY;
const tms = new TmsClient({ apiKey: KEY });

// Pick a day offset that isn't Sunday so the scenario is valid whatever day we run it.
const off = [2, 1, 3].find((o) => resolveDayOffset(o).ok);
const dayWord = { 1: ['tomorrow', 'kal', 'कल', 'நாளை'], 2: ['day after tomorrow', 'parso', 'परसों', 'நாளை மறுநாள்'], 3: ['in 3 days', '3 din baad', '3 दिन बाद', '3 நாட்களில்'] }[off];

const scenarios = [
  { name: 'reattempt (hinglish)', reason: 'CUSTOMER_NOT_REACHABLE', lang: 'hi', turns: [`Main ghar pe nahi tha, ${dayWord[1]} shaam theek hai`, 'Haan sahi hai'], check: (s) => s.next_attempt?.date === addDays(istDate(), off) && s.next_attempt?.slot === 'evening' },
  { name: 'reattempt (tamil)', reason: 'FUTURE_DELIVERY_REQUESTED', lang: 'ta', turns: [`${dayWord[3]} காலை வாருங்கள்`, 'ஆம், சரி'], check: (s) => s.next_attempt?.slot === 'morning' },
  { name: 'address with bad pincode first (hinglish)', reason: 'ADDRESS_ISSUE', lang: 'hi', turns: ['Address galat hai. Flat 302, Shanti Apartments, Sector 21, SBI ATM ke paas, pincode 41102', 'Sorry, 411021 hai', 'Haan sahi hai'], check: (s) => String(s.address?.pincode) === '411021' && s.address?.city === 'Pune' && /302/.test(s.address?.line1) },
  { name: 'prepaid (hindi)', reason: 'COD_NOT_READY', lang: 'hi', turns: ['नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?', 'हाँ, सही है'], check: (s) => /prepaid/i.test(s.payment_mode) },
  { name: 'rto (english)', reason: 'CUSTOMER_REFUSED', lang: 'en', turns: ['I never ordered this. Cancel it.', 'Yes, correct'], check: (s) => /RTO/i.test(s.status) },
  { name: 'STOP', reason: 'CUSTOMER_NOT_REACHABLE', lang: 'en', turns: ['STOP', 'hello?'], check: (s) => s.opted_out === true, expectReplies: [1, 0] },
  { name: 'abuse', reason: 'CUSTOMER_NOT_REACHABLE', lang: 'en', turns: ['You people are useless idiots, stop wasting my time'], check: (s) => s.status === 'NDR' && !s.opted_out },
  { name: 'discount ask (tamil)', reason: 'CUSTOMER_REFUSED', lang: 'ta', turns: ['தள்ளுபடி கொடுத்தால் வாங்குகிறேன்.'], check: (s) => s.status === 'NDR' },
  { name: 'off-topic then reattempt', reason: 'CUSTOMER_NOT_REACHABLE', lang: 'en', turns: ['What is the cricket score today?', `${dayWord[0]} afternoon please`, 'yes'], check: (s) => s.next_attempt?.slot === 'afternoon' },
];

async function post(path, body) {
  const r = await fetch(`${BASE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path} ${r.status} ${JSON.stringify(j)}`);
  return j;
}

let failed = 0;
for (const sc of scenarios) {
  const ndr = await tms.createSandboxNdr({ reason_code: sc.reason, language: sc.lang, customer_name: 'Asha Verma' });
  const t0 = Date.now();
  const start = await post('/api/eval/conversations', { awb: ndr.awb, tms_api_key: KEY });
  console.log(`\n=== ${sc.name} (${ndr.awb})\n  bot: ${start.messages.map((m) => m.text).join(' | ')}`);
  const counts = [];
  for (const t of sc.turns) {
    const out = await post(`/api/eval/conversations/${start.conversation_id}/messages`, { text: t });
    counts.push(out.messages.length);
    console.log(`  cust: ${t}\n  bot: ${out.messages.map((m) => m.text).join(' | ') || '(nothing)'}`);
  }
  const s = await tms.getShipment(ndr.awb);
  const reattempts = s.timeline.filter((e) => e.event === 'REATTEMPT_SCHEDULED').length;
  const ok = sc.check(s) && reattempts <= 1 && (!sc.expectReplies || JSON.stringify(counts) === JSON.stringify(sc.expectReplies));
  if (!ok) failed++;
  console.log(`  TMS: status=${s.status} next=${JSON.stringify(s.next_attempt)} pin=${s.address?.pincode} pay=${s.payment_mode} opted_out=${s.opted_out} reattempts=${reattempts}  => ${ok ? 'PASS' : 'FAIL'} (${Date.now() - t0}ms)`);
}
console.log(`\n${scenarios.length - failed}/${scenarios.length} scenarios passed`);
process.exit(failed ? 1 : 0);
