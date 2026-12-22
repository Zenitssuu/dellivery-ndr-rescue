# Plan: Dellivery NDR Rescue (Round 2, due Sun 27 Dec 11:59 PM IST)

## Stack (one repo, one deploy, free tiers up to 31 Jan)
- Next.js (TypeScript) on Vercel: chat page, ops console and API routes in one app.
- Neon Postgres plus Drizzle ORM. Tables: ndr, conversation, message, outcome, timeline_event, tms_write (idempotency ledger), opt_out, brand_config, llm_usage.
- LLM: Claude Haiku 5.5 with structured JSON output, to stay well under ₹10 per rescued shipment.
- Scheduled jobs: Upstash QStash (or cron-job.org) calls /api/cron/poll every minute (NDR feed) and /api/cron/reminders.

## Architecture
- TMS client: token-bucket limit (about 28 a minute), retry 5xx and 429 using Retry-After with exponential backoff, a pagination iterator.
- Every TMS write sends Idempotency-Key = sha256(awb + action + payload); after a 5xx or a lost response, re-read the shipment before retrying.
- Agent = a state machine plus the LLM. The LLM only pulls out intent, language and slots; code checks dates, slots and pincodes and decides which write to make.
- States: opened → collecting → confirming → writing → resolved / rto / opted_out / closed / handed_to_ops.
- Rules that come before the LLM: STOP → opt-out write; abuse → polite close; discount or refund request → fixed no-promise reply.
- PII masking: phone, name, address and pincode are swapped for tokens before any LLM call or log line and swapped back only in the outgoing reply.
- Language: detect en / hi / hinglish / ta from the first customer message (fall back to preferred_language) and reply in the same script.

## Day plan
- Day 1 (23 Dec): repo setup, schema, TMS client with retry, limit, pagination and idempotency, plus a failure test against the sandbox. docs/discovery.md draft.
- Day 2 (24 Dec): agent state machine and prompts for all 5 reason codes; the two /api/eval endpoints, exact shapes, behind EVAL_HOOKS_ENABLED.
- Day 3 (25 Dec): write-back and timeline, pincode check, date/slot rules (IST, no Sunday, up to 3 days ahead), reminder job, opt-out.
- Day 4 (26 Dec): ops console (live list with filters, conversation view, human takeover, metrics), WhatsApp-style customer chat page, deploy.
- Day 5 (27 Dec): eval harness on the 300 conversations plus ₹ cost per rescue; brand config; README, ARCHITECTURE.md; incognito check; submit before 8 PM.
- Bonus if time allows: pincode serviceability is already covered; voice call last.

## Rules to keep
- Commit at least daily (commits must be spread across the 5 days); no secrets in the repo; ship .env.example.
- Keep the AI usage log in the README as we go.
- Repo must be created now (after 21 Dec).
