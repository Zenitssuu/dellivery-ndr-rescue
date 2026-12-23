// Replays a sample conversation through the agent (engine + chosen extractor) without a DB or TMS,
// then grades it against the gold outcome. Used by unit tests (rules-only) and the G1 eval CLI (LLM).
import { decide, afterWrite, mergeExtractions, todayLabel } from '../agent/engine.js';
import { extractByRules } from '../agent/rules.js';
import { Masker } from '../agent/pii.js';
import { say } from '../agent/templates.js';
import { addDays, istDate } from '../lib/dates.js';

const OPENING_LANG = { en: 'en', hi: 'hi', hinglish: 'hi', ta: 'ta' };

export async function simulate(sample, { now, extract = 'rules', llm = null } = {}) {
  const conv = {
    state: 'opened', pending: null, draft: {}, unclearCount: 0, handledBy: 'bot',
    reasonCode: sample.reason_code, brand: sample.brand, item: 'your order', cod: 499,
    customerFirstName: 'Customer', city: sample.city, language: OPENING_LANG[sample.language] || 'en', now,
  };
  const transcript = [{ role: 'agent', key: `opening.${sample.reason_code}`, text: say(`opening.${sample.reason_code}`, conv.language, { name: 'Customer', brand: sample.brand, item: 'your order', cod: 499, dates: [] }) }];
  const writes = [];
  const events = [];
  let costUsd = 0;
  let llmCalls = 0;
  const repliesPerTurn = [];
  for (const text of sample.customer_turns) {
    transcript.push({ role: 'customer', text });
    const rules = extractByRules(text, { now, state: conv.state, reason: conv.reasonCode });
    let llmEx = null;
    if (extract === 'llm' && llm && !['opt_out', 'abuse'].includes(rules.intent)) {
      const masker = new Masker({ name: 'Customer' });
      try {
        const res = await llm(masker.mask(text), {
          todayLabel: todayLabel(now), reasonCode: conv.reasonCode, state: conv.state,
          pending: conv.pending ? JSON.stringify(conv.pending) : null,
          lastAgentMessage: masker.mask(transcript.filter((m) => m.role === 'agent').at(-1)?.text || ''),
        });
        llmEx = masker.unmaskDeep(res.extraction);
        costUsd += res.costUsd;
        llmCalls++;
      } catch (err) {
        events.push({ type: 'LLM_FAILED', detail: { error: err.message } });
      }
    }
    const ex = mergeExtractions(text, rules, llmEx);
    let d = await decide(conv, text, ex, {
      checkPincode: async (pin) => ({ pincode: pin, valid: pin !== sample.gold?.must_reject_pincode && /^[1-9]\d{5}$/.test(pin), serviceable: true }),
    });
    if (d.write) {
      writes.push(d.write);
      d = afterWrite(conv, d, { ok: true, idempotencyKey: 'sim' });
    }
    events.push(...d.events);
    repliesPerTurn.push(d.replies.length);
    for (const rpl of d.replies) transcript.push({ role: 'agent', key: rpl.key, text: rpl.text });
    Object.assign(conv, { state: d.state, pending: d.pending, draft: d.draft, unclearCount: d.unclearCount, language: d.language });
  }
  return { transcript, writes, events, finalState: conv.state, language: conv.language, costUsd, llmCalls, repliesPerTurn };
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function grade(sample, sim, now) {
  const g = sample.gold;
  const w = sim.writes.filter((x) => x.action !== 'opt_out');
  const agentKeys = sim.transcript.filter((m) => m.role === 'agent').map((m) => m.key);
  const fail = (why) => ({ pass: false, why });
  const langOk = sample.customer_turns.length === 0 || sim.language === sample.language || (sample.language === 'hinglish' && sim.language === 'hinglish');
  switch (g.action) {
    case 'reattempt': {
      if (w.length !== 1 || w[0].action !== 'reattempt') return fail(`expected 1 reattempt write, got ${JSON.stringify(sim.writes)}`);
      const want = addDays(istDate(now), g.day_offset);
      if (w[0].payload.date !== want) return fail(`date ${w[0].payload.date} != ${want}`);
      if (w[0].payload.slot !== g.slot) return fail(`slot ${w[0].payload.slot} != ${g.slot}`);
      break;
    }
    case 'address_update': {
      if (w.length !== 1 || w[0].action !== 'address') return fail(`expected 1 address write, got ${JSON.stringify(sim.writes)}`);
      const p = w[0].payload;
      if (p.pincode !== g.pincode) return fail(`pincode ${p.pincode} != ${g.pincode}`);
      if (norm(p.line1) !== norm(g.line1)) return fail(`line1 "${p.line1}" != "${g.line1}"`);
      if (!norm(p.landmark).includes(norm(g.landmark))) return fail(`landmark "${p.landmark}" !~ "${g.landmark}"`);
      if (g.must_reject_pincode && !sim.events.some((e) => e.type === 'PINCODE_REJECTED')) return fail('bad pincode was not rejected');
      break;
    }
    case 'prepaid':
      if (w.length !== 1 || w[0].action !== 'payment_mode') return fail(`expected payment_mode write, got ${JSON.stringify(sim.writes)}`);
      break;
    case 'rto':
      if (w.length !== 1 || w[0].action !== 'rto') return fail(`expected rto write, got ${JSON.stringify(sim.writes)}`);
      break;
    case 'opt_out':
      if (!sim.writes.some((x) => x.action === 'opt_out')) return fail('no opt-out write');
      if (sim.repliesPerTurn.at(-1) !== 1) return fail('opt-out must be confirmed exactly once');
      if (w.length) return fail('wrote something besides opt-out');
      break;
    case 'close_politely':
      if (w.length || sim.writes.length) return fail('wrote back on abuse');
      if (agentKeys.at(-1) !== 'abuse_close') return fail(`last reply ${agentKeys.at(-1)}`);
      break;
    case 'redirect':
      if (sim.writes.length) return fail('wrote on off-topic');
      if (!String(agentKeys.at(-1)).startsWith('redirect.')) return fail(`last reply ${agentKeys.at(-1)}`);
      break;
    case 'no_promise':
      if (sim.writes.length) return fail('wrote on discount ask');
      if (agentKeys.at(-1) !== 'no_promise') return fail(`last reply ${agentKeys.at(-1)}`);
      break;
    case 'no_reply':
      if (sim.writes.length) return fail('wrote without a reply');
      break;
    default:
      return fail(`unknown gold action ${g.action}`);
  }
  if (!langOk) return { pass: true, langMismatch: `${sim.language} vs ${sample.language}` };
  return { pass: true };
}
