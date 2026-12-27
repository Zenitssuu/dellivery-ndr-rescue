# How NDR Rescue works

This guide explains every behaviour in the system: what triggers it, what happens, where the code lives and what follows from it. Read part 1 for the big picture, then dip into any section.

**How to read a behaviour entry:**

> **Trigger** · what starts it
> **Does** · what happens, step by step
> **Code** · file and function
> **Why / implication** · the reasoning, and what it means for the customer, ops or the TMS

Code references name the file and function, not line numbers, so they stay valid as the code changes.

---

## Contents
1. [The big picture](#1-the-big-picture)
2. [Code map](#2-code-map)
3. [Conversation states](#3-conversation-states)
4. [Finding failed deliveries (ingestion)](#4-finding-failed-deliveries-ingestion)
5. [Starting a conversation](#5-starting-a-conversation)
6. [Understanding a customer message](#6-understanding-a-customer-message)
7. [The decision engine](#7-the-decision-engine)
8. [Writing to the TMS](#8-writing-to-the-tms)
9. [Safety](#9-safety)
10. [Silence: reminder, hand-off, voice call](#10-silence-reminder-hand-off-voice-call)
11. [Voice call and browser phone](#11-voice-call-and-browser-phone)
12. [Ops console](#12-ops-console)
13. [Per-brand configuration](#13-per-brand-configuration)
14. [Grader test hooks](#14-grader-test-hooks)
15. [Eval harness](#15-eval-harness)
16. [Background jobs and timings](#16-background-jobs-and-timings)
17. [Configuration reference](#17-configuration-reference)
18. [Known limits](#18-known-limits)
19. [Glossary: timeline events](#19-glossary-timeline-events)

---

## 1. The big picture

A courier fails to deliver a cash-on-delivery (COD) parcel and the TMS records an **NDR** (non-delivery report). Unless someone acts, the parcel goes back to the seller (**RTO**, return to origin), which costs the brand money. NDR Rescue tries to save it:

```
 TMS feed ──► poller finds new NDR ──► agent opens a chat in the customer's language
                                              │
                         customer replies ◄───┘
                                │
     rules + Claude read it ──► state machine decides ──► asks customer to confirm
                                                                 │  "yes"
                                                                 ▼
                                   idempotent write to TMS (reattempt / address / prepaid / RTO)
                                                                 │
                                       "Done" message + timeline event + ops console metrics

 silent 60 min ──► one reminder ──► silent 120 more min ──► ops desk + one voice call
```

**Three rules shape everything:**
1. **Claude reads, code decides, templates speak.** The model only turns a message into structured fields. A deterministic state machine decides what to do, and every customer-facing sentence is a fixed, vetted template.
2. **Nothing is written to the TMS without an explicit "yes"** to a read-back of the exact details.
3. **Every write happens exactly once,** even when the TMS fails, times out or loses its response.

---

## 2. Code map

| Folder / file | Responsibility |
|---|---|
| `server/index.js` | Express app, route mounting, serves the React build, starts the cron jobs |
| `server/tms/client.js` | TMS HTTP client: rate limiting, retries with backoff, pagination, idempotency keys |
| `server/tms/rateLimiter.js` | Sliding-window limiter (28 req/min per API key) |
| `server/tms/writes.js` | Durable write ledger (`performWrite`), read-back check, retry job |
| `server/tms/ingest.js` | Poller (`pollTick`), NDR upsert, single-AWB fetch for the grader |
| `server/tms/tenants.js` | One TMS client per API key (the pilot key plus any key the grader sends) |
| `server/agent/service.js` | Orchestration: DB ↔ rules ↔ Claude ↔ engine ↔ TMS (`startConversation`, `handleCustomerMessage`, opt-out checks) |
| `server/agent/engine.js` | **Pure** state machine (`decide`, `afterWrite`, `mergeExtractions`) with no DB and no network |
| `server/agent/rules.js` | Deterministic extraction: STOP, HELP, abuse, discount, yes/no, dates, slots, address parsing |
| `server/agent/llm.js` | Claude Haiku 5.5 structured extraction and cost accounting |
| `server/agent/pii.js` | PII masking before the LLM and in logs |
| `server/agent/language.js` | Script-first language detection |
| `server/agent/templates.js` | Every customer sentence in en / hi / hinglish / ta, plus brand tone rewrites |
| `server/agent/jobs.js` | Reminder, hand-off, completing conversations stuck in `writing` |
| `server/lib/dates.js` | IST date rules: today to +3 days, no Sundays, slots |
| `server/lib/timeline.js` | Per-shipment event log |
| `server/lib/auth.js` | Ops login and HMAC session tokens |
| `server/voice/*`, `server/routes/voice.js` | Twilio calls, spoken templates, webhooks |
| `server/routes/chat.js` | Customer chat API (token-scoped) and browser-phone API |
| `server/routes/ops.js` | Ops console API, demo/simulate, brands |
| `server/routes/eval.js` | Grader test hooks |
| `server/ops/metrics.js` | Console metrics |
| `server/eval/*` | Offline replay of the 300 sample conversations |
| `web/src/pages/*` | React pages: Landing, CustomerChat, CustomerCall, Login, Console, Conversation, Brands |

---

## 3. Conversation states

```mermaid
stateDiagram-v2
  [*] --> opened: first message sent
  [*] --> opted_out: phone/shipment already opted out
  opened --> collecting: customer gives partial info
  opened --> confirming: customer gives full info
  collecting --> confirming: all details known and valid
  confirming --> collecting: "no", or a change
  confirming --> writing: "yes" (TMS unreachable)
  confirming --> resolved: "yes" and write ok (reattempt/address/prepaid)
  confirming --> rto: "yes" and write ok (return)
  writing --> resolved: retry job succeeds
  writing --> rto: retry job succeeds (return)
  opened --> handed_to_ops: HELP / 3 unclear / not allowed / silence
  collecting --> handed_to_ops
  confirming --> handed_to_ops
  handed_to_ops --> collecting: ops "Return to bot" or customer answers the call
  opened --> opted_out: STOP
  collecting --> opted_out: STOP
  confirming --> opted_out: STOP
  opened --> closed: abuse
  collecting --> closed: abuse
```

| State | Meaning | Who speaks next |
|---|---|---|
| `opened` | First message sent, no reply yet | Customer |
| `collecting` | Gathering a day/slot or an address | Customer |
| `confirming` | We read back the details (`pending`) and asked "is this right?" | Customer: yes / no / a change |
| `writing` | Customer said yes but the TMS was unreachable; the write is queued | Retry job |
| `resolved` | Re-attempt, address or prepaid written: the shipment is **rescued** | Nobody (a later message gets "already done") |
| `rto` | Return confirmed and written | Nobody |
| `handed_to_ops` | A human must handle it; the bot stays silent | Ops |
| `opted_out` | Customer said STOP; we never message again | Nobody |
| `closed` | Closed politely after abuse; only STOP or HELP get a response | Nobody |

Separately, `handled_by` is `bot` or `human`. When it's `human`, the bot is silent whatever the state.

`TERMINAL` (in `engine.js`) = `resolved`, `rto`, `opted_out`, `closed`.

---

## 4. Finding failed deliveries (ingestion)

### 4.1 Polling the NDR feed, tail first
> **Trigger** · cron, every minute (`server/index.js` → `pollTick`)
> **Does** · reads the **last two pages** of `GET /v1/ndr?status=open` first, then a rotating sweep from a remembered page, up to **6 page reads per tick** (50 NDRs per page). Each NDR is upserted into `ndr`.
> **Code** · `server/tms/ingest.js` → `pollTick`, `upsertNdr`
> **Why / implication**
> - The feed has no sort or "since" filter and **appends new NDRs at the end**. Reading the tail first means a new NDR is seen within about a minute.
> - 6 reads out of a 28/min budget leaves room for writes and pincode checks.
> - The rotating sweep backfills older NDRs. Its cursor is in memory, so a restart starts the sweep from page 1 again. That's harmless because upserts are idempotent.
> - Ticks never overlap (a `polling` flag).
> - The page count comes from `total` in the previous response, so the very first tick after boot only sweeps.

### 4.2 Upsert and the "received" event
> **Trigger** · each NDR the poller reads
> **Does** · `INSERT … ON CONFLICT (ndr_id) DO UPDATE SET tms_status`. A **new** row (detected with `xmax = 0`) adds an `NDR_RECEIVED` timeline event and calls the `onNew` hook.
> **Implication** · seeing an NDR again only refreshes its status; it never re-triggers outreach.

### 4.3 Auto-contact
> **Trigger** · `onNew` for a newly seen NDR (`server/index.js`)
> **Does** · opens a conversation (`channel = 'web'`) if all of these hold:
> - `AUTO_CONTACT` is not `false`;
> - the failed attempt was within `AUTO_CONTACT_WINDOW_HOURS` (default 72 h);
> - fewer than `AUTO_CONTACT_PER_TICK` (25) were contacted this tick.
>
> **Why / implication**
> - Old NDRs (stale attempts) are stored but not messaged: contacting someone days later is noise.
> - The per-tick cap protects the rate budget and the LLM bill when a backlog appears.

### 4.4 Webhook
The TMS webhook is known to drop events, so the system **doesn't rely on it**. Polling is the source of truth.

---

## 5. Starting a conversation

### 5.1 `startConversation`
> **Trigger** · auto-contact (`web`), the grader hook (`eval`), the landing-page demo or the ops "simulate" button (`demo`)
> **Does**
> 1. Load the NDR (from the DB, or fetch it by AWB from the TMS for the grader).
> 2. Load the brand config.
> 3. Pick the opening language (5.2).
> 4. Check opt-out (9.3). If opted out, create the conversation as `opted_out`, add `SKIPPED_OPTED_OUT`, and send nothing.
> 5. Create the conversation with a random **access token** (the chat/call link) and a **phone hash** (no raw phone in the conversation row).
> 6. Choose the opening template (5.3), apply brand tone, save the message, and add a `CONTACTED` event.
>
> **Code** · `server/agent/service.js` → `startConversation`

### 5.2 Opening language
> **Does** · uses the customer's `preferred_language` from the TMS if it's `en`, `hi` or `ta` **and** the brand allows it; otherwise English. The demo can force `hinglish`; the TMS can't store Hinglish, so the demo stores `hi` in the TMS and opens in Hinglish.
> **Implication** · Hinglish is normally *detected* from the customer's replies (6.6), not preset.

### 5.3 Opening template by failure reason
| Reason code | Opening asks for | Template key |
|---|---|---|
| `CUSTOMER_NOT_REACHABLE` | a day + time slot (lists the valid dates) | `opening.CUSTOMER_NOT_REACHABLE` |
| `FUTURE_DELIVERY_REQUESTED` | which day + time | `opening.FUTURE_DELIVERY_REQUESTED` |
| `ADDRESS_ISSUE` | full address with house no., landmark, pincode | `opening.ADDRESS_ISSUE` |
| `CUSTOMER_REFUSED` | what went wrong; offers re-delivery | `opening.CUSTOMER_REFUSED` |
| `COD_NOT_READY` | pay online (secure link) **or** a new day to pay cash | `opening.COD_NOT_READY` |
| `COD_NOT_READY` + brand disallows prepaid | a new day/slot only, with no online-payment offer | `opening.COD_NOT_READY_CASH` |

The valid dates shown come from `nextValidDates()`: today to +3 days in IST, Sundays removed.

---

## 6. Understanding a customer message

Pipeline in `handleCustomerMessage` (`server/agent/service.js`):

```
lock(conversation) → save message + CUSTOMER_REPLIED event → opted_out? stop
  → rules extraction → (maybe) Claude on masked text → merge → decide() → maybe TMS write
  → afterWrite() → timeline events → tone → save replies → update conversation row
```

### 6.1 One message at a time per conversation
> **Does** · `withLock(conversationId)` chains work on an in-memory promise per conversation.
> **Why / implication** · two quick "yes" messages can't both start a write. The lock is per process; one Render instance is assumed (see 18).

### 6.2 Every message is stored before anything else
> **Does** · saves the customer message (with `meta.via` = `voice` / `browser_voice` for calls), sets `last_customer_at`, and adds `CUSTOMER_REPLIED` with a **masked** 80-character preview.
> **Implication** · even messages from opted-out customers are stored (useful for audit), but they get no reply.

### 6.3 Rules first (no model)
> **Code** · `server/agent/rules.js` → `extractByRules`
> **Does** · produces the same shape as the LLM output: `language, intent, confirmation, day_offset, slot, address, source`. Checks run in priority order:
> 1. `isStop`: exact STOP-style messages (`STOP`, `unsubscribe`, `message mat bhejo`, `बंद करो`, `நிறுத்து` …) → `opt_out`.
> 2. `isHelp`: `HELP`, "talk to a human", "call me", "customer care" → `human_help`.
> 3. `isAbusive`: insults in en/hi/hinglish/ta → `abuse`.
> 4. `asksDiscount`: discount/refund/cashback/coupon/free delivery/% off … → `discount_or_refund`.
> 5. Address-looking text (`parseAddress`) → `address_change`.
> 6. Online-payment words (UPI, link, GPay …) → `pay_online`.
> 7. Off-topic words (cricket, weather …) without a slot → `off_topic`.
> 8. A day or slot (`dayOffsetOf`, `slotOf`) → `reschedule`.
> 9. Return words ("never ordered", "nahi chahiye", "ரத்து" …) → `return_or_cancel`.
> 10. Yes/no while confirming → `confirm` / `deny`.
> 11. "Still want it" words → `wants_delivery`.
> 12. A question mark → `off_topic`; otherwise `unclear`.
>
> **Why / implication** · the safety intents (1–4) never depend on a model. If Claude is down, the rules alone handle the whole flow; the eval with rules only also passes 300/300.

**Date words** (`dayOffsetOf`): today/aaj/आज/இன்று = 0; tomorrow/kal/कल/நாளை = 1; day after/parso/परसों = 2; "in N days" / "N din baad"; weekday names count forward from today (IST); "next week" = 7, which is then rejected as too far.
**Slots** (`slotOf`): morning (9–1), afternoon (1–5), evening (5–9). "night"/"raat" map to evening.
**Pincode** (`pincodeOf`): prefers a number after "pin/pincode"; otherwise the last 5–7 digit number. A 5-digit number is **kept on purpose**, so the agent can reject it and ask again instead of silently dropping it.

### 6.4 When Claude is called
> **Code** · `service.js` → `needsLlm`
> **Claude is skipped when:** there is no API key or `LLM_DISABLED=true`; the rules found STOP / HELP / abuse / discount; or we're confirming and the reply is a plain yes/no of at most 4 words.
> **Implication** · cheaper and faster (about ₹0.06 per rescued shipment), and the high-stakes paths are deterministic.

### 6.5 Claude extraction on masked text
> **Code** · `server/agent/llm.js` → `extractWithLlm`, `server/agent/pii.js` → `Masker`
> **Does**
> - Masks the name, phone, emails, every run of 3+ digits and **addresses** into tokens (`<NAME_1>`, `<NUM_2>`, `<ADDR_1>`). Addresses means the one on file, the one being confirmed, and the one the customer is typing (`server/agent/addressMask.js`, 9.1). Built in `server/agent/llmInput.js`, which the eval replay uses too.
> - Sends Claude Haiku 5.5 the masked message, today's date (IST), the failure reason, the conversation state, the pending confirmation and our last message, all masked.
> - Uses structured output (zod schema), effort `low` and a cached system prompt.
> - Unmasks the result locally and records tokens and cost in `llm_usage`.
>
> **On failure** (API error, refusal, unparseable output) · logs a warning, records any spent tokens as `extract_failed`, and **falls back to the rules result**.
> **Implication** · the model never sees real digits, so it can't "fix" a wrong pincode. Code validates digits.

### 6.6 Merging rules and Claude
> **Code** · `engine.js` → `mergeExtractions`
> **Does** · starts from Claude's reading, then:
> - The rules **override the intent** for opt_out / human_help / abuse / discount.
> - An LLM `opt_out` on an abusive message that isn't a clean STOP becomes `abuse` ("stop wasting my time, idiots").
> - The rules' yes/no wins when present.
> - Day and slot: Claude first, rules as fallback.
> - **Pincode: the rules' digits win.** Claude's pincode is used only if the rules found none, and only its digits are kept.
> - A `line1` that is only a pincode is dropped, so a pincode correction can't overwrite the street.
> - City: Claude's reading first, rules as fallback; blanks and anything with digits are ignored.
> - Language: `detectLanguage` (6.7), using Claude's guess only as a tie-breaker.

### 6.7 Language detection
> **Code** · `server/agent/language.js` → `detectLanguage`
> **Does**
> - Tamil script → `ta`; Devanagari → `hi`.
> - Latin text: if 20% or more of the words are common Hindi words (kal, nahi, chahiye …) → `hinglish`.
> - If Claude says Hinglish and at least one Hindi word appears → `hinglish`; otherwise `en`.
> - Very short Latin text ("ok", "STOP", a pincode) returns `null`, which **keeps the current language**.
> - The brand's language list then limits the result (13.3).
>
> **Implication** · the agent switches language when the customer does, e.g. an English opening answered with "kal shaam ko aana" continues in Hinglish. The conversation row stores the latest language.

---

## 7. The decision engine

`decide(conv, text, ex)` in `server/agent/engine.js` is **pure**: it returns replies, the next state, the `pending` read-back, the `draft` (partial info so far) and at most one `write`. It never touches the DB or network, except an injected `checkPincode`. That makes it fully unit-testable and replayable.

### 7.1 Priority order (first match wins)
| # | Condition | Result |
|---|---|---|
| 1 | state `opted_out` | Nothing, ever |
| 2 | `handled_by = human` or state `handed_to_ops` | No reply; `CUSTOMER_MESSAGE_FOR_OPS` event (ops see it in the console) |
| 3 | intent `opt_out` | `opted_out`, TMS opt-out write, `opted_out` reply, `OPTED_OUT` event |
| 4 | intent `human_help` | `handed_to_ops`, `handoff` reply (works even after resolve/close) |
| 5 | state is terminal | `closed` → silence; `resolved`/`rto` → `already_done` reply |
| 6 | intent `abuse` | `closed`, `abuse_close` reply (one calm line), `CLOSED` event |
| 7 | discount/refund ask | `no_promise` reply, back to `collecting`, `NO_PROMISE_GIVEN` event; nothing promised |
| 8 | answering our confirmation | see 7.2 |
| 9 | intents | see 7.3–7.8 |

### 7.2 Confirming
> **Trigger** · state `confirming` with a `pending` read-back
> - **"yes" with no new info** → `writing` plus the write (`pendingToWrite`) and an `OUTCOME_CONFIRMED` event. The service then performs the write (section 8).
> - **"no" with no new info** → drop the pending details, `what_to_change` reply, back to `collecting`.
> - **New details while confirming** ("make it evening", "pincode is 411021") → treated as a correction: merged into the pending details and **re-confirmed**. A "yes" never confirms something the customer just changed. One exception: "yes, around 6 PM" within the slot just read back only adds a preference, so it books straight away.
> - A bare yes/no or unclear reply while confirming is steered to the pending action (address or reschedule).

### 7.3 Reschedule / wants delivery
> **Trigger** · intent `reschedule` or `wants_delivery`. A "yes" to the opening counts as `wants_delivery` for not-reachable / future / refused.
> **Does**
> 1. If the brand disallows re-attempts → hand off with the `not_allowed` reply.
> 2. Merge the day and slot into `draft.reattempt` (partial answers accumulate across messages).
> 3. Resolve the day offset → date (`resolveDayOffset`): more than 3 days or a Sunday → `date_invalid` (says why) and the day is dropped.
> 4. Ask for what's missing: nothing → `ask_when`; only a date → `ask_slot`; only a slot → `ask_day`.
> 5. **Preferred time** (`server/lib/times.js`): "6 PM", "shaam 6 baje" or "around 6" sets the slot and is kept as `time`. The TMS books slots only, so the time goes in the booking **note** and the reply says we asked the courier for it, never that it's guaranteed. Ranges, "after 6", times outside 9–21 and times already past are ignored.
> 6. Both known → `pending = {reattempt, date, slot, time?}`, `confirming`, and the `confirm_reattempt` read-back.
>
> **Implication** · "kal" then "shaam" in two messages works; "Sunday" or "next week" are refused politely and the agent asks again.

### 7.4 Address change
> **Trigger** · intent `address_change`, or a bare pincode/landmark while an address draft is open
> **Does**
> 1. If the brand disallows address updates → hand off.
> 2. Merge `line1`, `landmark`, `pincode` and any city the customer named into `draft.address`.
> 3. Nothing yet → `ask_address`; no pincode → `ask_pincode`.
> 4. **Pincode check:** the format must be 6 digits starting 1–9. Otherwise it's rejected without a TMS call (`pincode_invalid`, `PINCODE_REJECTED`). A valid format is checked with `GET /v1/pincodes/{pin}`:
>    - not valid → `pincode_invalid`;
>    - not serviceable → `pincode_unserviceable` and `PINCODE_UNSERVICEABLE`; **a second unserviceable pincode hands off** to ops;
>    - TMS down during the check → continue (the write will be the final judge).
> 5. Missing house/street → `ask_line1`.
> 6. **City** (`server/lib/cities.js` → `resolveCity`), first match wins:
>    - the city the customer named, unless it's a pilot city that contradicts the checked pincode (then the pincode's city is used);
>    - the city on file, if the new pincode is in the same area (same first 3 digits);
>    - a small table of pincode areas for the 10 pilot cities;
>    - otherwise `ask_city`. Thane/Navi Mumbai (4006, 4007) and Tiruppur (6416) share an area with a bigger city, so we ask rather than guess. After two unanswered asks it hands off (`city_unknown`).
> 7. **Landmark asked once** (`askedLandmark`); if the customer skips it, we go on without one.
> 8. Then `pending = {address, line1, landmark, pincode, city}`, `confirming`, and the `confirm_address` read-back.
>
> **Implication** · "the pincode is 41102" → rejected, ask again; "sorry 411021" → checked, confirmed. The TMS never receives a bad pincode from us. The city is always sent, because the TMS **keeps the old city** when it's blank or missing, which would leave a "Mumbai, 411021" label on a Pune parcel.

### 7.5 Pay online (COD → prepaid)
> **Trigger** · intent `pay_online`
> **Does** · brand disallows prepaid → hand off. Otherwise `pending = prepaid`, `confirm_prepaid` ("you'll get a secure payment link"), `confirming`. On "yes", writes `payment_mode: prepaid`.
> **Implication** · we never send a link ourselves or handle payment data. The TMS/brand sends the link.

### 7.6 Return / cancel
> **Trigger** · intent `return_or_cancel`
> **Does** · brand disallows RTO → hand off. Otherwise `pending = rto` (reason `customer_refused` for refusals, else `customer_cancelled`), `confirm_rto`. On "yes", writes `rto` and the state becomes `rto` (not counted as rescued).

### 7.7 Off-topic
> **Does** · `redirect.<kind>` reply that steers back to the delivery question for this reason (reattempt / address / cod / refused), plus a `REDIRECTED` event. It doesn't count as "unclear".

### 7.8 Unclear: three strikes
> **Does** · `unclear_count += 1`. The 1st and 2nd time, it re-asks (`ask_address` for address issues, else the reason's redirect). **The 3rd time → hand off** (`not_understood`).
> **Implication** · the bot never loops forever; a confused customer reaches a human.

### 7.9 Hand-off
> **Code** · `engine.js` → `handoff`
> **Does** · state `handed_to_ops`, clears `pending`, sends `not_allowed` (brand restriction) or `handoff` ("our team will reply here"), and adds `HANDED_TO_OPS` with a `why` (`customer_asked`, `not_understood`, `pincode_unserviceable`, `<action>_not_allowed`, `tms_rejected`, `no_reply_after_reminder`, `call_ended_unresolved`).
> **Implication** · ops can filter by "needs attention" and see why.

---

## 8. Writing to the TMS

### 8.1 The write ledger
> **Code** · `server/tms/writes.js` → `performWrite`
> **Does**
> 1. **Key** = `ndr-<action>-` + sha256(tenant | AWB | action | stable JSON of payload), first 32 hex characters. The same decision always gives the same key.
> 2. Insert into `tms_write` (`idempotency_key` UNIQUE, `ON CONFLICT DO NOTHING`).
> 3. If that key already **succeeded** → return "deduped" **without calling the TMS**.
> 4. Send `POST /v1/shipments/{awb}/{reattempt|address|payment-mode|rto|opt-out}` with an `Idempotency-Key` header.
> 5. Success → mark `succeeded`, store the response, add `TMS_WRITE_OK` (with `replay: true` if the TMS said it was a replay).
>
> **Why / implication** · double clicks, restarts, grader retries and "the TMS applied it but lost the response" all collapse into **one** booking.

### 8.2 Retries inside one request
> **Code** · `server/tms/client.js` → `request`
> **Does**
> - Up to **7 attempts**; 15 s timeout each.
> - Backoff 400 ms × 2ⁿ, capped at 8 s, with "equal jitter" (half fixed, half random).
> - **5xx, timeouts and network errors** are retried **only if the request is safe**: a GET, or a POST with an idempotency key.
> - **429** waits `Retry-After` and pauses every caller on that key (`limiter.pauseFor`).
> - **Other 4xx** are a real answer and are not retried.

### 8.3 Rejections (4xx)
> **Does** · ledger `failed`, `TMS_WRITE_REJECTED` event. Then `afterWrite`:
> - **reattempt rejected** → keep the slot, ask for another day (`date_invalid`);
> - **address rejected** → drop the pincode, `pincode_invalid`;
> - **anything else** → hand off (`tms_rejected`).

### 8.4 Retries exhausted: read back
> **Does** · fetch the shipment and check whether it already reflects the change (`shipmentReflects`: next attempt date+slot, address line+pincode+city, payment mode prepaid, status RTO, `opted_out`). If it does, mark `succeeded` ("verified by read-back") and treat it as success.
> **Otherwise** · leave the ledger row `pending`, add `TMS_WRITE_FAILED` (willRetry). The conversation goes to `writing` and the customer gets `write_pending` ("noted; our system is slow, I'll confirm here as soon as it's saved").

### 8.5 Background completion
> **Trigger** · cron every 2 minutes
> **Does** · `retryPendingWrites` re-sends up to 20 pending writes older than 30 s **with the same key**. Then `reconcileWritingConversations` finds conversations in `writing` whose write has now succeeded, sends the normal "done" message, sets the final state and adds `OUTCOME_WRITTEN_LATE`.
> **Implication** · a TMS outage delays the confirmation but never loses or duplicates the booking.

### 8.6 After a successful write
> **Code** · `engine.js` → `afterWrite`
> **Does** · stores `outcome` (with its idempotency key), sets `resolved` (or `rto`), and sends `done_reattempt` (date, slot, "keep ₹X ready"), `done_address`, `done_prepaid` or `done_rto`. Sets `resolved_at`.

### 8.7 Rate limiting
> **Code** · `server/tms/rateLimiter.js`
> **Does** · a sliding window of **28 requests / 60 s per API key** (the TMS allows 30; 2 are kept as headroom). Callers queue through a promise chain, so concurrent callers can't grab the same slot. One limiter is shared by everything using that key: poller, writes, pincode checks, grader conversations.

---

## 9. Safety

### 9.1 PII masking
> **LLM:** see 6.5. The model sees tokens, never the name, phone, email, house number, street, landmark or pincode.
> **Typed addresses** (`addressMask.js`): a list of address words can never be complete, so it works the other way round. In a message that looks like an address, only everyday words ("flat", "near", "pincode") and city names stay readable; every other word and number becomes a token: `Flat <NUM_1>, <ADDR_1>, near <ADDR_2>, Pune <NUM_2>`. Claude copies tokens into fields and code swaps the real text back.
> **Logs/timeline:** `maskForLog` replaces emails, phones and digit runs; previews are masked, addresses included. Pincodes are stripped from TMS paths in logs.
> **Console:** the phone is shown as `98xxxxxx21`; the access token and phone hash are stripped from API responses.
> **Calls:** the dialled number is stored masked (`to_masked`).
> **Trade-off:** the city stays visible, because the model has to pick it out. An everyday word used as a name can stay visible too, and an address typed with no address word, number or landmark phrase, when we weren't asking for one, may not be recognised.
> **Speech:** on calls, Twilio (or the browser's speech service) hears what the customer says, address included. That is a separate processor to clear with Legal before a real rollout.

### 9.2 No false promises
> - The bot only ever sends **templates**, so it can't invent a refund, discount or free delivery.
> - A customer asking for one gets `no_promise` (polite, no commitment) and is steered back.
> - An **ops** reply mentioning discount/refund/cashback/free delivery/waive/coupon/% off (also in Hindi and Tamil) is blocked with HTTP 409 `possible_promise` until the agent clicks "Send anyway" (`override`).

### 9.3 STOP / opt-out
> **Trigger** · `isStop` (or a clean LLM `opt_out`)
> **Does** · state `opted_out`, sends the `opted_out` confirmation (the last message ever), writes `opt-out` to the TMS (idempotent), and inserts `(tenant, phone_hash, awb)` into `opt_out`.
> **Scope** (`optedOutFor`)
> - **Our own outreach** (`web`: auto-contact, reminders, calls): blocked if the phone opted out on *any* shipment, or this shipment did.
> - **Grader and demo** conversations (`eval`, `demo`): blocked only if *this shipment* opted out, because every sandbox NDR shares one phone number. Otherwise one STOP test would block every later test.
>
> Checked: before the first message, before each reminder, before each call. Ops can't message an opted-out customer (409), and ops actions on an opted-out conversation send no customer message.

### 9.4 Abuse
> **Does** · one calm `abuse_close` line, state `closed`. Further messages get silence, except STOP (opt out) and HELP (to a human).

### 9.5 Access control
> - **Customer chat/call:** the unguessable token in the link (`[A-Za-z0-9_-]`, 16 characters from 12 random bytes) is the only credential, like a tracking link. It exposes that one conversation only. Posting is rate-limited to 20 messages/min per token; starting a browser call to 5/min.
> - **Ops:** login against `OPS_USERS`; a stateless HMAC-SHA256 token valid 12 h, compared in constant time. Every `/api/ops/*` route except `/login` requires it.
> - **Twilio webhooks:** scoped by the conversation token in the URL, plus Twilio signature validation when `TWILIO_AUTH_TOKEN` is set.
> - **Public demo:** `/api/demo/start` is limited to `DEMO_PER_MINUTE` (6) per minute across everyone, because each call creates a sandbox NDR.

---

## 10. Silence: reminder, hand-off, voice call

> **Code** · `server/agent/jobs.js` → `runReminders` (cron every minute)

### 10.1 One reminder
> **Trigger** · active state (`opened`/`collecting`/`confirming`), bot-handled, no reminder yet, the customer hasn't replied since our last message, and our last message is more than `REMINDER_AFTER_MINUTES` (60) old.
> **Does** · re-checks opt-out (opted out → state `opted_out`, no message), sends `reminder` (mentions STOP), sets `reminder_sent_at`, adds `REMINDER_SENT`.
> **Implication** · exactly one nudge per conversation: "One reminder. Then it comes to my team. We don't spam."

### 10.2 Hand-off after silence
> **Trigger** · reminder sent, no reply since, reminder older than `HANDOFF_AFTER_MINUTES` (120)
> **Does** · state `handed_to_ops` (`no_reply_after_reminder`), then calls the `onNoReply` hook → **voice call** (section 11).

---

## 11. Voice call and browser phone

### 11.1 Placing a call
> **Code** · `server/voice/calls.js` → `placeCall`, `callNonResponder`
> **Trigger** · `onNoReply` (automatic, `trigger = no_reply`) or the ops **📞 Call** button (`trigger = ops`)
> **Checks, in order**
> 1. Voice is configured: Twilio SID, API key, secret, from-number and a public URL (`PUBLIC_BASE_URL`, or Render's `RENDER_EXTERNAL_URL`), and `VOICE_ENABLED` is not false.
> 2. Not opted out; the conversation is not finished.
> 3. **Automatic calls only:** `VOICE_AUTO_CALLS` is on; within `VOICE_CALL_HOURS` (default 9–20 IST); under `VOICE_MAX_AUTO_CALLS_PER_DAY` (3) in the last 24 h; never called automatically before for this conversation.
> 4. Ops calls skip the hours and cap (a human chose to call), but are refused while a human has taken over (`release_to_bot_first`).
>
> **Does** · dials `TWILIO_VERIFIED_TO_NUMBER` if set (Twilio trial; sandbox numbers are fake), else the customer's number as +91. Records a `voice_call` row and `CALL_PLACED`; on a Twilio error, `CALL_FAILED`. A skipped automatic call records `CALL_SKIPPED` with the reason (e.g. `outside_calling_hours`).

### 11.2 The call itself
> **Code** · `server/routes/voice.js`
> - **`/answer`** (customer picks up) → `beginCall`:
>   - finished conversation → goodbye; human has it → "our team will reply on WhatsApp"; then hang up;
>   - **parked with ops for silence → back to the bot** (`collecting`, or `confirming` if a read-back was pending), `RETURNED_TO_BOT`;
>   - speaks a call opening: greeting plus the reason-specific question plus "say stop to stop calls" (`server/voice/speech.js`). If the customer had already replied in chat, it speaks the greeting and repeats our last question instead.
> - **`<Gather>`** listens for speech (en-IN / hi-IN / ta-IN) or a keypress; **1 = yes, 2 = no**, in the call's language.
> - **`/turn`** → what was heard goes to **`handleCustomerMessage` with `via: 'voice'`**: the same rules, Claude, state machine, confirmation and idempotent write as chat. The replies are spoken (`speakable`: no brackets or emoji, "₹399" → "399 rupees", "a / b" → "a or b").
>   - **Silence:** one "sorry, say it again", then "your WhatsApp chat stays open, goodbye".
>   - **Finished** (resolved/rto/opted out) → reply plus goodbye, hang up.
>   - **Handed to ops**, human took over, or **8 turns** reached → "our team will reply", hang up.
> - **`/status`** (Twilio callbacks) → updates status and duration, adds `CALL_ENDED`. **An automatic call that ends unresolved returns the conversation to ops** (`call_ended_unresolved`).
>
> **Voices** · Indian English (Polly Raveena), Hindi and Hinglish (Polly Aditi), Tamil (Google ta-IN). Hindi speech is transcribed in Devanagari, so a Hinglish caller continues in Hindi script.

### 11.3 Browser phone demo
> **Code** · `web/src/pages/CustomerCall.jsx`, `POST /api/chat/:token/call`, `POST /api/chat/:token/messages` with `via: 'browser_voice'`
> **Does** · same script as the Twilio call (`beginCall`). The browser speaks with `speechSynthesis` and listens with `SpeechRecognition` (Chrome). Without speech recognition you can type what you'd say. Two silences end the call; the same terminal rules apply.
> **Implication** · anyone can try the call with no phone line, and it books real changes in the TMS sandbox. Chrome's speech recognition sends audio to Google; this is a demo-only path.

---

## 12. Ops console

All under `/ops`, backed by `server/routes/ops.js`.

| Feature | Behaviour | Code |
|---|---|---|
| **Login** | `ops@dellivery.test` / `rescue-demo-2026` by default (`OPS_USERS` overrides); token in `localStorage`; a 401 sends you back to `/login` | `lib/auth.js`, `web/src/api.js` |
| **Live list** | Refreshes every 5 s. Filters: state, "needs attention" (handed to ops or human), reason, brand, language, channel, search by AWB or name; paginated; shows the last message | `GET /conversations` |
| **Metrics tiles** | Contacted, reply rate, rescued %, RTO, with ops, median minutes to resolve, ₹ LLM per rescue, TMS write health, by reason | `ops/metrics.js` |
| **Conversation view** | Full thread with "read as <intent>" under each customer message and 📞 for call turns; shipment details (masked phone); timeline; TMS write ledger; voice calls; LLM cost. Refreshes every 3 s | `GET /conversations/:id` |
| **Check live TMS state** | One on-demand shipment read (spends rate budget, so it isn't automatic) | `GET /conversations/:id/tms` |
| **Take over** | `handled_by = human`, `HUMAN_TAKEOVER`. The bot goes silent; customer messages show for ops (`CUSTOMER_MESSAGE_FOR_OPS`) | `POST …/takeover` |
| **Return to bot** | `handled_by = bot`; `handed_to_ops` becomes `collecting`; unclear count reset; `RETURNED_TO_BOT` | `POST …/release` |
| **Ops reply** | Also takes the chat over; the promise guard applies (9.2); blocked if opted out; shown to the customer as "Support team" | `POST …/messages` |
| **Act for the customer** | Re-attempt (date validated: today to +3, no Sunday), address (6-digit pincode, then a TMS serviceability check; the city is worked out as in 7.4, and ops must type it if it can't be), prepaid, RTO. Same `performWrite` path, so repeats are deduped ("already written earlier"). Sends the normal "done" message unless opted out; `OPS_ACTION` event | `POST …/actions` |
| **📞 Call** | Rings the customer; the bot runs the call (11) | `POST …/call` |
| **Simulate NDR** | Creates a real sandbox NDR and opens a `demo` chat | `POST /simulate` |
| **Brands** | Edit tone, allowed actions and languages (13) | `GET/PUT /brands` |

---

## 13. Per-brand configuration

Stored in `brand_config`; any brand without a row gets the defaults (friendly, all actions, all languages). Read fresh on **every** message, so changes apply immediately.

### 13.1 Tone (`applyTone` in `templates.js`)
| Tone | Effect |
|---|---|
| `friendly` | Templates as written |
| `formal` | English: "Hi" → "Dear", "Sure." → "Certainly.", "Got it," → "Noted,", "Thank you!" → "Thank you."; Hinglish: "Hi" → "Namaste", "Thank you!" → "Dhanyavaad." |
| `concise` | Drops the closing "Thank you!" / "धन्यवाद!" / "நன்றி!" |

### 13.2 Allowed actions (`reattempt`, `address_update`, `prepaid`, `rto`)
A request for a disallowed action **hands off** with `not_allowed` ("I can't do that here, passing to our team"). With prepaid disallowed, the COD opening stops offering online payment (`opening.COD_NOT_READY_CASH`).

### 13.3 Languages
The opening uses the preferred language only if it's allowed. During the chat, a detected language that isn't allowed falls back to the current language (if allowed) or the brand's first language. English is always kept as a fallback.

---

## 14. Grader test hooks

> **Enabled by** · `EVAL_HOOKS_ENABLED=true` (otherwise 404)
> **`POST /api/eval/conversations`** `{awb, tms_api_key}` → registers that key as a tenant (its own client and rate limiter), fetches the NDR by AWB if we haven't polled it, opens an `eval` conversation and returns `{conversation_id, messages:[{text}]}`.
> **`POST /api/eval/conversations/:id/messages`** `{text}` → `handleCustomerMessage` and returns `{messages:[{text}]}` **only after any TMS write has finished**. The write is awaited inside the request, including retries and read-back.
> **Implication** · when the grader's TMS drops a write response, our retry with the same key gets `idempotent-replay`, or the read-back confirms it, so the grader sees one booking and a correct reply.

---

## 15. Eval harness

> **Code** · `server/eval/harness.js`, `server/eval/run.js`
> **Does** · replays the 300 sample conversations turn by turn through the **real engine**, with the TMS replaced by a recorder. The pincode lookup rejects the gold "must reject" pincodes. "Today" is fixed to a Monday so offsets never hit Sunday.
> **A pass** means the exact gold write happened (action, date/slot, address fields) and nothing else; for no-write outcomes (STOP, abuse, off-topic, discount, no reply), the right reply and no write.
> **Commands** · `npm run eval:rules` (free, rules only) and `npm run eval` (Claude + rules, about $0.10). Reports go to `docs/eval-report*.md`.
> **Result** · 300/300 with Claude; **₹0.06 LLM cost per rescued shipment**.
> **Live e2e** · `npm run e2e` drives `/api/eval` against a running server and the real TMS sandbox (9 scenarios), then checks the shipment state in the TMS.

---

## 16. Background jobs and timings

| Job | Schedule | What it does |
|---|---|---|
| Poller | every minute | Tail pages + sweep, up to 6 page reads, auto-contact new NDRs (4) |
| Reminders / hand-off / call | every minute | Section 10–11 |
| Write retry + reconcile | every 2 min | Section 8.5 |
| Keep-alive (external) | every 10 min | cron-job.org hits `/healthz` so Render's free tier doesn't sleep |

All jobs run in the web process (node-cron). `JOBS_ENABLED=false` turns them off (e.g. for a second instance or local testing).

| Timing | Value |
|---|---|
| Reminder | 60 min after our last message |
| Hand-off | 120 min after the reminder |
| Valid re-attempt dates | today to +3 days IST, no Sunday |
| Slots | morning 9–1, afternoon 1–5, evening 5–9 |
| TMS request timeout / attempts | 15 s / 7 |
| Ops session | 12 h |
| Automatic call hours | 9:00–20:00 IST |

---

## 17. Configuration reference

| Variable | Default | Effect |
|---|---|---|
| `ANTHROPIC_API_KEY` | — | Enables Claude extraction (without it: rules only) |
| `LLM_DISABLED` | false | Force rules only |
| `LLM_MODEL` | `claude-haiku-5-5` | Extraction model |
| `USD_TO_INR` | 85 | For ₹ metrics |
| `DATABASE_URL` / `_UNPOOLED` | — | Postgres; the unpooled URL is used for migrations |
| `TMS_BASE_URL`, `TMS_API_KEY`, `TMS_TENANT_ID` | sandbox URL | Pilot tenant for polling and demos |
| `EVAL_HOOKS_ENABLED` | — | `true` enables `/api/eval/*` |
| `JOBS_ENABLED` | true | Poller, reminders, retries |
| `AUTO_CONTACT`, `AUTO_CONTACT_WINDOW_HOURS`, `AUTO_CONTACT_PER_TICK` | true, 72, 25 | Section 4.3 |
| `REMINDER_AFTER_MINUTES`, `HANDOFF_AFTER_MINUTES` | 60, 120 | Section 10 |
| `OPS_USERS`, `SESSION_SECRET` | test login, random per boot | Ops auth (set a fixed secret in production, or sessions reset on restart) |
| `DEMO_PER_MINUTE` | 6 | Public demo limit |
| `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_FROM_NUMBER` | — | Voice |
| `TWILIO_VERIFIED_TO_NUMBER` | — | Trial: every call goes here |
| `TWILIO_AUTH_TOKEN` | — | Optional webhook signature check |
| `PUBLIC_BASE_URL` | `RENDER_EXTERNAL_URL` | Where Twilio calls back |
| `VOICE_ENABLED`, `VOICE_AUTO_CALLS`, `VOICE_CALL_HOURS`, `VOICE_MAX_AUTO_CALLS_PER_DAY` | true, true, 9-20, 3 | Section 11.1 |

---

## 18. Known limits

- **Single instance assumed.** Conversation locks, the poll cursor, rate limiters and the demo limit are in memory. A second instance would need `JOBS_ENABLED=false` on it, or Postgres advisory locks.
- **Chat is a web page, not WhatsApp.** The WhatsApp Business API needs a verified business and approved templates; the agent and templates are transport-agnostic.
- **Shared sandbox phone.** All sandbox NDRs share one number, hence the per-shipment opt-out scope for `eval`/`demo` (9.3). For the same reason, auto-contacted `web` conversations from the sandbox are skipped once that phone has sent STOP.
- **Twilio trial.** It calls only the verified number and plays a trial notice first; the trial ends around 22 Jan, after which the browser phone remains the demo path.
- **Hinglish on calls** continues in Hindi script (speech-to-text output).
- **Grader replies wait for the write.** During a TMS outage a hook call can take tens of seconds (7 attempts with backoff), by design: the reply must reflect the write.
- **Render free tier** may cold-start (~30 s) if the keep-alive ping fails.

---

## 19. Glossary: timeline events

| Event | Meaning |
|---|---|
| `NDR_RECEIVED` | First time the poller (or grader hook) saw this NDR |
| `CONTACTED` | Opening message sent (detail: channel, language, reason) |
| `SKIPPED_OPTED_OUT` | Not contacted: opted out |
| `CUSTOMER_REPLIED` | Customer message (masked preview) |
| `CUSTOMER_MESSAGE_FOR_OPS` | Customer wrote while a human owns the chat |
| `REMINDER_SENT` | The one reminder |
| `REDIRECTED` | Off-topic, steered back |
| `NO_PROMISE_GIVEN` | Discount/refund ask declined |
| `PINCODE_REJECTED` / `PINCODE_UNSERVICEABLE` | Pincode failed format/TMS check |
| `OUTCOME_CONFIRMED` | Customer said yes to the read-back |
| `TMS_WRITE_OK` | Written (detail: `replay`, `verifiedByReadBack`, idempotency key) |
| `TMS_WRITE_FAILED` | Retries exhausted, queued for the retry job |
| `TMS_WRITE_REJECTED` | TMS said no (4xx) |
| `OUTCOME_WRITTEN_LATE` | Queued write later succeeded; customer told |
| `OPTED_OUT` | STOP |
| `CLOSED` | Closed after abuse |
| `HANDED_TO_OPS` | To the ops desk (detail: why) |
| `HUMAN_TAKEOVER` / `RETURNED_TO_BOT` | Ops took / returned the chat (also on answering a call) |
| `OPS_MESSAGE` / `OPS_ACTION` | Ops replied / wrote an outcome |
| `CALL_PLACED` / `CALL_SKIPPED` / `CALL_FAILED` | Voice call dialled / not dialled (why) / Twilio error |
| `CALL_ANSWERED` / `CALL_ENDED` | Picked up (phone or browser) / ended (status, seconds, turns) |
