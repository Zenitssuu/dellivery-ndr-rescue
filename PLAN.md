# Plan: Dellivery NDR Rescue (ready Sat 26 Dec; hard deadline Sun 27 Dec 11:59 PM IST)

## Answers to your questions
- Q1 Scheduled jobs: no GitHub Actions for the jobs themselves. Its cron runs at most every 5 min, often 10–30 min late, and sometimes skips, which is too slow for "reach within 30 min" and reminders. Express is a long-running server, so the jobs run inside it with node-cron (poll NDRs every 1 min, reminders every 1 min). The only outside piece is a cron-job.org ping every 10 min so Render's free tier doesn't sleep (GitHub Actions works as a backup pinger).
- Q2 LLM decisions: no embedding model or fine-tuning. Claude Haiku 5.5 (claude-haiku-5-5) with a system prompt, a few examples from the 300 samples, and tool/JSON output that returns intent, language and fields (date, slot, address, pincode). Plain JS code makes the decision (slot rules, pincode check, which TMS write); the LLM never calls the TMS itself. STOP, abuse and discount requests are caught by rules before the LLM.

## Stack
- Frontend: React (Vite): customer WhatsApp-style chat, ops console, browser "phone" for voice.
- Backend: Express (JavaScript, Node 20), node-cron, Anthropic SDK (@anthropic-ai/sdk), Twilio SDK.
- DB: Neon Postgres (free), with plain SQL via pg plus migrations. Tables: ndr, conversation, message, outcome, timeline_event, tms_write (idempotency ledger), opt_out, brand_config, llm_usage, call.
- Deploy: one Render free web service; Express also serves the built React app. Env flag EVAL_HOOKS_ENABLED.

## Core design
- TMS client: token bucket (about 28 a minute), retry 5xx/429 with Retry-After and exponential backoff plus jitter, pagination iterator.
- Every write sends a fixed Idempotency-Key = hash(tenant + awb + action + payload); after a 5xx or timeout, retry with the same key, then confirm via GET shipment.
- Agent state machine: opened → collecting → confirming → writing → resolved / rto / opted_out / closed / handed_to_ops.
- PII masking: name, phone, address and pincode become tokens before every LLM call and log line, and are swapped back only in the outgoing message.
- Language: detect from the script (Devanagari / Tamil / Latin) plus LLM help for Hinglish; reply in the same script.

## 4-day plan
- Day 1 (Wed 23): repo + Render + Neon setup, schema, TMS client with retry, limit, pagination and idempotency, plus a test against the sandbox; docs/discovery.md.
- Day 2 (Thu 24): agent (all 5 reason codes, confirm step, STOP, abuse, off-topic, no-promise), date/slot rules in IST, pincode check, the two /api/eval endpoints in the exact shape, write-back and timeline.
- Day 3 (Fri 25): ops console (live list, filters, conversation view, human takeover, metrics), customer chat page, reminder job and hand-off to ops, brand config (tone, allowed actions, languages).
- Day 4 (Sat 26): bonus voice (Twilio outbound call to non-replies plus browser phone demo), eval harness on the 300 conversations with accuracy and ₹ per rescue, README + ARCHITECTURE.md, incognito check. Ready by Sat night.
- Sun 27: buffer only; fixes, final commit, submit by the afternoon.

## What I need from you
- Done: Claude API key, Neon DB, Twilio trial, TMS sandbox key, public GitHub repo. Still to do: Render account (deploy on Day 3).
- Keys go only in .env and Render settings, never in the repo; pilot_pack/ stays out of git.
- Commit every day and keep the README's AI usage log up to date.
