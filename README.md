# Dellivery NDR Rescue

An AI agent that reaches cash-on-delivery customers after a failed delivery (NDR), on a WhatsApp-style chat and in their own language (English, Hindi, Hinglish, Tamil). It fixes the problem (a new delivery slot, a corrected address, a switch to prepaid, or a confirmed return), then writes the outcome back to Dellivery's TMS **exactly once**, even when the TMS is flaky. The ops desk gets a console to watch every conversation, take over, and track rescue metrics.

Built for India AI Open, Round 2 (Forward Deployed Engineer · Build). See [`docs/discovery.md`](docs/discovery.md) for the scoping note and [`PLAN.md`](PLAN.md) for the build plan.

## Status
| Requirement | Status |
|---|---|
| M1 Discovery note | ✅ `docs/discovery.md` |
| M2 TMS integration (retries, backoff, rate limit, pagination, idempotent writes) | ✅ client + write ledger + tests |
| M3 Conversation agent | 🚧 Day 2 |
| M4 Write-back + per-shipment timeline | 🟡 write-back and timeline store done; agent wiring Day 2 |
| M5 Ops console | ⏳ Day 3 |
| M6 Safety (PII masking, no false promises, STOP) | ⏳ Day 2 |
| G1 Eval harness + ₹/rescue | ⏳ Day 4 |
| G2 Per-brand config | ⏳ Day 3 |
| Bonus: voice call, pincode check, Hindi/Tamil script | 🟡 pincode check in client; rest Day 4 |

## Setup
Requires Node 20+ and a Postgres database (Neon free tier works).

```bash
cp .env.example .env          # fill in keys (see comments in the file)
npm install
npm run migrate               # creates tables
npm test                      # unit + chaos tests (no network)
npm run dev                   # http://localhost:3000
node --env-file=.env server/scripts/smoke-tms.js   # live check against the TMS sandbox
```

## How the TMS integration stays safe
- **Rate limit:** a sliding window at 28 requests/min per API key (the TMS allows 30). A `429` pauses every caller on that key for `Retry-After`.
- **Retries:** 5xx errors, timeouts and network errors are retried with exponential backoff plus jitter. A 4xx is a real answer (bad date, unserviceable pincode) and is not retried.
- **Idempotency:** every write sends `Idempotency-Key = hash(tenant, AWB, action, payload)`. If the TMS applied a write but its response was lost, the retry gets `idempotent-replay: true` back instead of a second booking. A `tms_write` ledger means a write that already succeeded is never sent again, even after a restart. If retries run out, we read the shipment back before calling it failed.
- **Polling:** the NDR feed is polled with a rotating page cursor (at most 6 pages a minute, leaving budget for writes). The webhook is only a fast path, because it drops events.

## AI usage log
| Date | Tool | Used for | What I checked or changed |
|---|---|---|---|
| 22 Dec | Claude Code | Read the brief and the pilot pack; profiled the dataset | Checked the numbers against the raw files |
| 23 Dec | Claude Code | Probed the TMS sandbox (idempotency, date window, pincode endpoint) | Confirmed that a write without a key double-books, and that a repeated key returns `idempotent-replay` |
| 23 Dec | Claude Code | Scaffolded the schema, TMS client, write ledger, poller and tests | Reviewed the retry and idempotency logic; ran the chaos test and a live smoke test |
