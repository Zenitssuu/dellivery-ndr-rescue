# Dellivery NDR Rescue

An AI agent that reaches cash-on-delivery customers after a failed delivery (NDR), on a WhatsApp-style chat and in their own language (English, Hindi, Hinglish, Tamil). It fixes the problem (a new delivery slot, a corrected address, a switch to prepaid, or a confirmed return), then writes the outcome back to Dellivery's TMS **exactly once**, even when the TMS is flaky. The ops desk gets a console to watch every conversation, take over, and track rescue metrics.

Built for India AI Open, Round 2 (Forward Deployed Engineer · Build). See [`docs/discovery.md`](docs/discovery.md) for the scoping note, [`docs/HOW-IT-WORKS.md`](docs/HOW-IT-WORKS.md) for every behaviour and where it lives in the code, [`ARCHITECTURE.md`](ARCHITECTURE.md) for the design, and [`PLAN.md`](PLAN.md) for the build plan.

## Status
| Requirement | Status |
|---|---|
| M1 Discovery note | ✅ `docs/discovery.md` |
| M2 TMS integration (retries, backoff, rate limit, pagination, idempotent writes) | ✅ client + write ledger + tests |
| M3 Conversation agent | ✅ all 5 reasons, 4 languages, confirm step, one reminder → hand-off, STOP/abuse/off-topic |
| M4 Write-back + per-shipment timeline | ✅ idempotent write-back after an explicit yes; every event on the timeline |
| M5 Ops console | ✅ live list + filters, conversation view, human takeover, ops actions, metrics, per-shipment timeline (`/ops`) |
| M6 Safety (PII masking, no false promises, STOP) | ✅ masked LLM input + logs, template-only replies, STOP → TMS opt-out |
| G1 Eval harness + ₹/rescue | ✅ 300/300 on the samples, ₹0.06 per rescued shipment ([report](docs/eval-report.md)) |
| G2 Per-brand config | ✅ tone, allowed actions, languages per brand (`/ops/brands`) |
| Bonus: voice call, pincode check, Hindi/Tamil script | ✅ outbound Twilio call to non-responders + browser phone demo, pincode serviceability check, Hindi (Devanagari) and Tamil script replies |

## Try it
**Live:** https://dellivery-ndr-rescue-4x92.onrender.com (Render free tier; a keep-alive ping stops it sleeping, but the first request after a long idle can take ~30 s)

| Page | What it is |
|---|---|
| [`/`](https://dellivery-ndr-rescue-4x92.onrender.com/) | Landing page. **Start a demo chat** creates a real failed delivery in the TMS sandbox and opens the customer's chat. |
| `/c/<token>` | The customer's WhatsApp-style chat (the link is the only credential, like a tracking link). |
| `/call/<token>` | Browser phone demo: the call a customer gets when they ignore the chat. **Get a demo call** on the landing page opens it (Chrome, allow the microphone). |
| [`/ops`](https://dellivery-ndr-rescue-4x92.onrender.com/ops) | Ops console. **Test login:** `ops@dellivery.test` / `rescue-demo-2026` (sandbox data only). |

## Setup
Requires Node 20+ and a Postgres database (Neon free tier works).

```bash
cp .env.example .env          # fill in keys (see comments in the file)
npm install
npm run migrate               # creates tables
npm test                      # unit + chaos tests (no network)
npm run build                 # builds the React app in web/ (served by Express)
npm run dev                   # http://localhost:3000  (or: cd web && npm run dev, proxies /api to :3000)
node --env-file=.env server/scripts/smoke-tms.js   # live check against the TMS sandbox
npm run eval:rules            # replay the 300 sample conversations, rules only (free)
npm run eval                  # same with Claude (≈ $0.10) -> docs/eval-report.md
npm run e2e                   # drive /api/eval against a running server + the real TMS
```

## Grader test hooks
Set `EVAL_HOOKS_ENABLED=true`.
- `POST /api/eval/conversations` with `{"awb", "tms_api_key"}` returns `{"conversation_id", "messages": [{"text"}]}`
- `POST /api/eval/conversations/{id}/messages` with `{"text"}` returns `{"messages": [{"text"}]}` after any TMS write-back has finished

## How the agent decides
1. **Hard rules first, with no model involved:** STOP (exact), HELP, abuse and discount/refund requests.
2. **Claude Haiku 5.5** reads the customer's message *after PII masking*. Names, phones, house numbers, streets, landmarks and pincodes become tokens such as `<NUM_1>` and `<ADDR_1>`. It returns structured fields only: intent, language, day offset, slot, and address parts.
3. **A state machine in code** checks the date rules (IST, today to +3 days, no Sunday) and the pincode (TMS serviceability endpoint), then asks the customer to confirm. Nothing is written to the TMS before an explicit yes.
4. **Replies are vetted templates** in English, Hindi (Devanagari), Hinglish and Tamil. The model never writes customer-facing text, so it cannot promise a refund, discount or free delivery.
5. **Silence** gets one reminder after 60 min, then a hand-off to the ops desk 120 min after that, plus one voice call (below).

## Voice call (bonus)
A customer who ignores the chat and the reminder gets **one phone call** from the same agent:
- Twilio rings them and reads a short spoken opening in their language (Indian English, Hindi, Tamil voices). What they say goes through Twilio speech recognition, then through the **same** rules → Claude → state machine → idempotent TMS write as a chat message. Keypad 1/2 work as yes/no on a noisy line.
- The call can book a slot, take an address (pincode checked), switch to prepaid, confirm a return, or opt out ("stop"). Every turn shows up in the ops console transcript, marked 📞.
- Guard rails: only 9:00–20:00 IST, at most once per conversation, a daily cap, opt-out checked before dialling, at most 8 turns, then back to the ops desk if it ends unresolved. Ops can also press **📞 Call** on a conversation.
- On the Twilio trial, every call goes to one verified number (sandbox customers' numbers are fake). The **browser phone** (`/call/<token>`) runs the same script with the browser's own speech recognition and voice, so anyone can try it without a phone line.

## How the TMS integration stays safe
- **Rate limit:** a sliding window at 28 requests/min per API key (the TMS allows 30). A `429` pauses every caller on that key for `Retry-After`.
- **Retries:** 5xx errors, timeouts and network errors are retried with exponential backoff plus jitter. A 4xx is a real answer (bad date, unserviceable pincode) and is not retried.
- **Idempotency:** every write sends `Idempotency-Key = hash(tenant, AWB, action, payload)`. If the TMS applied a write but its response was lost, the retry gets `idempotent-replay: true` back instead of a second booking. A `tms_write` ledger means a write that already succeeded is never sent again, even after a restart. If retries run out, we read the shipment back before calling it failed.
- **Polling:** the feed has no sort or "since" filter and appends new NDRs at the end, so each minute we read the last two pages (new NDRs seen within a minute) plus four pages of a rotating backfill sweep: 6 of the 28 requests/min, leaving budget for writes. A newly seen NDR with a recent failed attempt gets its chat opened automatically. We don't rely on the TMS webhook, because it drops events. See [`ARCHITECTURE.md`](ARCHITECTURE.md) for the diagram, data model and trade-offs.

## Ops console
- **Live list** (refreshes every 5 s) with filters: state, failure reason, language, brand, channel, "needs attention", and AWB/name search.
- **Conversation view:** the full chat with what the agent read each message as, shipment details (phone masked), live TMS state on demand, the write ledger and the per-shipment timeline.
- **Human takeover:** an ops reply takes the chat over and the bot goes quiet; "Return to bot" hands it back. A reply that mentions a discount, refund or free delivery is held for a second confirmation.
- **Act for the customer:** book a re-attempt, update the address (pincode checked), switch to prepaid or confirm the return, through the same idempotent write path as the bot.
- **Metrics:** contacted, reply rate, rescued %, returns confirmed, needs-ops, median time to resolve, ₹ LLM cost per rescue, TMS write health, and a breakdown by failure reason.
- **Brand settings:** tone (friendly / formal / concise), which actions the agent may take (a disallowed one goes to ops, and the COD opening stops offering online payment), and which languages it replies in.

## AI usage log
| Date | Tool | Used for | What I checked or changed |
|---|---|---|---|
| 22 Dec | Claude Code | Read the brief and the pilot pack; profiled the dataset | Checked the numbers against the raw files |
| 23 Dec | Claude Code | Probed the TMS sandbox (idempotency, date window, pincode endpoint) | Confirmed that a write without a key double-books, and that a repeated key returns `idempotent-replay` |
| 23 Dec | Claude Code | Scaffolded the schema, TMS client, write ledger, poller and tests | Reviewed the retry and idempotency logic; ran the chaos test and a live smoke test |
| 24 Dec | Claude Code | Built the agent: templates in 4 languages, rules, Claude extraction, state machine, eval harness, `/api/eval` hooks | Replayed all 300 samples plus 12 new phrasings; ran live end-to-end scenarios against the TMS; fixed the opt-out scope after the sandbox's shared phone number blocked later tests |
| 25 Dec | Claude Code | Built the ops console (React), customer chat page, ops auth, metrics, human takeover, brand config, auto-contact | Clicked through every page in Chrome; checked brand settings change the agent's replies; found new NDRs land at the end of the feed and changed polling to read the tail first |
| 26 Dec | Claude Code | Voice: Twilio call flow (TwiML webhooks), spoken templates, browser phone page; ARCHITECTURE.md | Walked the webhook flow turn by turn (Hindi booking, Tamil prepaid, silence, no-reply return to ops); re-ran unit tests, the 300-sample replay and the 9 live scenarios |
| 27 Dec | Claude Code | Fixed the city on address changes (a new pincode kept the old city), ask-for-city step, ops city field, 15 new tests | Confirmed in the sandbox that the TMS keeps the old city when it's blank or missing; re-ran unit tests, the 300-sample replay with Claude and the 9 end-to-end scenarios |
| 27 Dec | Claude Code | Chat page no longer shows a message twice; the customer's preferred time ("around 6 PM") is passed to the courier in the TMS note | Found the duplicate by using the live demo in Chrome; tried the call with a real microphone; checked the note shows on the TMS timeline |
| 27 Dec | Claude Code | Fixed outbound phone calls: the Twilio trial refused our extra request parameters | Placed a real 60-second call to the verified number: speech recognised, delivery booked in the TMS, call logged on the timeline |
| 27 Dec | Claude Code | Full address masking before Claude and in logs (street and landmark names were still visible); "no landmark" no longer repeats the question | The first version misread 3 of the 300 samples (a hidden "sorry" became the street); fixed it, then re-ran the replay, 18 messy addresses three times each, and the end-to-end scenarios |
