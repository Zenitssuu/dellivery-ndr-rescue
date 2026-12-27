// Claude reads one customer message (PII-masked) and returns structured fields. It never writes the
// reply and never calls the TMS: the state machine in engine.js decides, templates speak.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

export const MODEL = process.env.LLM_MODEL || 'claude-haiku-5-5';
// USD per million tokens (Claude Haiku 5.5, prompts under 100K tokens).
const PRICE = { input: 0.10, output: 0.50 };
export const USD_TO_INR = Number(process.env.USD_TO_INR || 85);

const Extraction = z.object({
  language: z.enum(['en', 'hi', 'hinglish', 'ta', 'unknown']),
  intent: z.enum([
    'reschedule', 'wants_delivery', 'address_change', 'pay_online', 'return_or_cancel',
    'discount_or_refund', 'abuse', 'off_topic', 'opt_out', 'human_help', 'confirm', 'deny', 'unclear',
  ]),
  confirmation: z.enum(['yes', 'no', 'none']),
  day_offset: z.number().int().nullable(),
  slot: z.enum(['morning', 'afternoon', 'evening']).nullable(),
  address: z.object({
    line1: z.string().nullable(),
    landmark: z.string().nullable(),
    pincode: z.string().nullable(),
    city: z.string().nullable(),
  }),
});

const SYSTEM = `You read one WhatsApp message from an Indian e-commerce customer whose cash-on-delivery parcel could not be delivered, and extract structured fields. You do not reply to the customer.

Messages can be in English, Hindi (Devanagari), Hinglish (Hindi in Latin letters) or Tamil, often mixed. Personal data has been replaced by tokens such as <NUM_1>, <NAME_1>, <PHONE_1>. <ADDR_1>, <ADDR_2>... are hidden pieces of an address: a building, street, area or landmark name. Copy tokens exactly as written when they belong in a field (for example a pincode "<NUM_2>", or line1 "Flat <NUM_1>, <ADDR_1>, Sector <NUM_3>"). A token beside a word like "near", "opposite", "ke paas", "के पास" or "அருகில்", or sent alone right after we asked for a landmark, is the landmark ("near <ADDR_2>" gives landmark "<ADDR_2>"). Never invent digits or names.

Fields:
- language: the language the customer wrote in. Hindi words in Latin letters = "hinglish". Very short or language-neutral text ("STOP", "ok", a number) = "unknown".
- intent, pick one:
  reschedule: wants delivery at some day and/or time (gives a day or a time of day).
  wants_delivery: wants the parcel but gives no day or time.
  address_change: gives or corrects the address, landmark or pincode (including a pincode correction on its own).
  pay_online: wants to pay online / UPI / a payment link instead of cash.
  return_or_cancel: says they never ordered it, don't want it, or asks to cancel/return it.
  discount_or_refund: asks for a discount, refund, cashback, coupon or free delivery (even as a condition to accept).
  abuse: insults or angry abuse aimed at us ("useless idiots", "pagal ho kya"), even if it also says "stop".
  off_topic: unrelated to the delivery (cricket, weather, jokes).
  opt_out: asks to stop receiving messages, and nothing else (e.g. "STOP", "unsubscribe", "don't message me").
  human_help: asks for a human, support, HELP, or a call.
  confirm / deny: only a yes or no to our previous question, with no new information.
  unclear: none of the above.
- confirmation: "yes" or "no" if the message answers our previous yes/no question, else "none".
- day_offset: days from TODAY for the delivery day the customer asked for: today=0, tomorrow/kal/कल/நாளை=1, day after tomorrow/parso/परसों/நாளை மறுநாள்=2; for a weekday name, count forward from today using the date given. null if no day.
- slot: morning (subah/सुबह/காலை), afternoon (dopahar/दोपहर/மதியம்), evening (shaam/शाम/மாலை, also night). null if none.
- address: only for address_change. line1 = house/flat number, building, street, area (exclude the landmark, city and pincode; when both a suburb/locality and a city are given, the suburb stays in line1). landmark = the reference place without words like "near", "ke paas", "के पास", "அருகில்". pincode = the postal code as written (keep it even if it looks wrong). city = the city or town, only if the customer names it in this message (if our last message asked which city, a bare place name is the city and the intent is address_change); never guess it from the pincode or area. Use null for anything not given.`;

let client;
function getClient() {
  if (!client) client = new Anthropic({ maxRetries: 2, timeout: 20_000 });
  return client;
}

export function costUsd(usage) {
  if (!usage) return 0;
  const input = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
  return (input * PRICE.input + (usage.output_tokens || 0) * PRICE.output) / 1e6;
}

// context: { todayLabel, reasonCode, state, lastAgentMessage, pending } — all already masked.
export async function extractWithLlm(maskedText, context) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not set');
  const user = [
    `Today: ${context.todayLabel} (India time).`,
    `Delivery failure reason: ${context.reasonCode}.`,
    `Conversation state: ${context.state}${context.pending ? ` (we asked the customer to confirm: ${context.pending})` : ''}.`,
    context.lastAgentMessage ? `Our last message: "${context.lastAgentMessage}"` : null,
    `Customer message: "${maskedText}"`,
  ].filter(Boolean).join('\n');

  const response = await getClient().messages.parse({
    model: MODEL,
    max_tokens: 2000,
    output_config: { effort: 'low', format: zodOutputFormat(Extraction) },
    system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: user }],
  });
  const usage = response.usage;
  if (response.stop_reason !== 'end_turn' || !response.parsed_output) {
    const err = new Error(`llm extraction unusable: ${response.stop_reason}`);
    err.usage = usage;
    throw err;
  }
  return { extraction: { ...response.parsed_output, source: 'llm' }, usage, costUsd: costUsd(usage) };
}
