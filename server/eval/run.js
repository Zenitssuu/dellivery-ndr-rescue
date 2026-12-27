// G1 eval harness: replays the 300 sample conversations through the agent and scores outcome accuracy,
// language match and ₹ cost per rescued shipment. Writes docs/eval-report.md.
//   node --env-file=.env server/eval/run.js            # Claude + rules (production path)
//   node server/eval/run.js --rules                    # rules only, no API calls
//   node --env-file=.env server/eval/run.js --limit 50
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { simulate, grade } from './harness.js';
import { extractWithLlm, MODEL, USD_TO_INR } from '../agent/llm.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const rulesOnly = args.includes('--rules');
const limit = Number(args[args.indexOf('--limit') + 1]) || Infinity;
const file = args.includes('--file') ? args[args.indexOf('--file') + 1] : path.join(root, 'pilot_pack', 'sample_conversations.jsonl');
const now = new Date('2026-12-28T06:00:00Z'); // a Monday, so offsets 0..3 never hit Sunday

const samples = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).slice(0, limit);
const RESCUE = new Set(['reattempt', 'address_update', 'prepaid']);

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

const t0 = Date.now();
const results = await pool(samples, rulesOnly ? 1 : 10, async (s) => {
  const sim = await simulate(s, { now, extract: rulesOnly ? 'rules' : 'llm', llm: extractWithLlm });
  return { s, sim, g: grade(s, sim, now) };
});

const by = (keyFn) => {
  const m = {};
  for (const r of results) { const k = keyFn(r); m[k] ||= { n: 0, pass: 0 }; m[k].n++; if (r.g.pass) m[k].pass++; }
  return m;
};
const pass = results.filter((r) => r.g.pass).length;
const langMismatch = results.filter((r) => r.g.langMismatch).length;
const cost = results.reduce((a, r) => a + r.sim.costUsd, 0);
const calls = results.reduce((a, r) => a + r.sim.llmCalls, 0);
const llmFailures = results.reduce((a, r) => a + r.sim.events.filter((e) => e.type === 'LLM_FAILED').length, 0);
const rescued = results.filter((r) => r.g.pass && RESCUE.has(r.s.gold.action)).length;
const pct = (a, b) => `${((100 * a) / (b || 1)).toFixed(1)}%`;

const table = (m) => Object.entries(m).sort().map(([k, v]) => `| ${k} | ${v.pass}/${v.n} | ${pct(v.pass, v.n)} |`).join('\n');
const failures = results.filter((r) => !r.g.pass).map((r) => `- ${r.s.conversation_id} [${r.s.language}, ${r.s.gold.action}] ${JSON.stringify(r.s.customer_turns)}: ${r.g.why}`);

const md = `# Eval report

Mode: **${rulesOnly ? 'rules only' : `${MODEL} + rules`}** · ${samples.length} conversations · run ${new Date().toISOString()} · ${((Date.now() - t0) / 1000).toFixed(0)}s

| Metric | Value |
|---|---|
| Outcome accuracy | **${pass}/${samples.length} (${pct(pass, samples.length)})** |
| Reply language matched customer | ${pct(pass - langMismatch, pass)} of passing conversations |
| LLM calls | ${calls} (${llmFailures} failed, fell back to rules) |
| LLM cost, total | $${cost.toFixed(4)} (₹${(cost * USD_TO_INR).toFixed(2)}) |
| LLM cost per conversation | ₹${((cost * USD_TO_INR) / samples.length).toFixed(3)} |
| **₹ cost per rescued shipment** | **₹${rescued ? ((cost * USD_TO_INR) / rescued).toFixed(3) : 'n/a'}** (${rescued} rescued: re-attempt, address or prepaid) |

How it's scored: each conversation is replayed turn by turn through the real engine, with the TMS replaced by a recorder (pincode lookup rejects the gold "must reject" pincode). A pass means the exact gold write happened (action, date/slot, line1, landmark, pincode) and nothing else, or for no-write outcomes (STOP, abuse, off-topic, discount ask, no reply) the right reply and no write. Day offsets are measured from a Monday so none land on a Sunday.

## By outcome
| Gold action | Pass | Rate |
|---|---|---|
${table(by((r) => r.s.gold.action))}

## By language
| Language | Pass | Rate |
|---|---|---|
${table(by((r) => r.s.language))}

## Failures
${failures.length ? failures.join('\n') : 'None.'}
`;

mkdirSync(path.join(root, 'docs'), { recursive: true });
const base = args.includes('--file') ? `eval-report-${path.basename(file, '.jsonl')}` : 'eval-report';
const out = path.join(root, 'docs', `${base}${rulesOnly ? '-rules' : ''}.md`);
writeFileSync(out, md);
console.log(md.split('## By outcome')[0]);
console.log(`failures: ${failures.length}`);
failures.slice(0, 15).forEach((f) => console.log(f));
console.log(`report: ${out}`);
