// Everything Claude is given about a message, already masked. The live agent and the eval replay both
// build it here, so what we measure is what we run.
import { Masker } from './pii.js';
import { isAddressMessage } from './addressMask.js';
import { todayLabel } from './engine.js';

export function buildLlmInput({ text, rules, state, reasonCode, pending, draft, lastAgentText, customer = {}, addressOnFile, now }) {
  const a = draft?.address || {};
  const masker = new Masker({
    name: customer.name, phone: customer.phone, addressLine: addressOnFile,
    addressParts: [pending?.line1, pending?.landmark, a.line1, a.landmark],
  });
  const address = isAddressMessage(text, { intent: rules.intent, reasonCode, state, draft });
  const safePending = pending && Object.fromEntries(Object.entries(pending).map(([k, v]) => [k, typeof v === 'string' ? masker.mask(v) : v]));
  return {
    masker,
    maskedText: masker.mask(text, { address }),
    context: {
      todayLabel: todayLabel(now), reasonCode, state,
      pending: safePending ? JSON.stringify(safePending) : null,
      lastAgentMessage: masker.mask(lastAgentText || ''),
    },
  };
}
