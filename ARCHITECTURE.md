# Architecture

One Node service (Express + in-process jobs) on Render, one Postgres database (Neon), the Dellivery TMS sandbox as the system of record, Claude Haiku 5.5 for reading customer messages, and Twilio for the voice call. The React app is built into `web/dist` and served by the same Express process.

```mermaid
flowchart LR
  subgraph TMS["Dellivery TMS (sandbox)"]
    feed["GET /v1/ndrs (paged feed)"]
    ship["shipments: reattempt / address / payment_mode / rto / opt_out"]
    pin["pincode serviceability"]
  end

  subgraph App["Render web service (Node)"]
    poll["Poller (1/min)<br/>tail pages + rotating sweep"]
    client["TMS client<br/>rate limit · retry+backoff · pagination"]
    ledger["Write ledger<br/>Idempotency-Key · read-back"]
    agent["Agent<br/>hard rules → Claude extract (masked) → state machine → templates"]
    jobs["Jobs<br/>reminder · hand-off · voice call · write retry"]
    api["HTTP API<br/>/api/chat · /api/ops · /api/eval · /api/voice"]
    web["React app<br/>landing · customer chat · browser phone · ops console"]
  end

  db[("Postgres (Neon)<br/>ndr · conversation · message · timeline_event<br/>tms_write · opt_out · brand_config · llm_usage · voice_call")]
  claude["Claude Haiku 5.5<br/>structured extraction only"]
  twilio["Twilio Voice<br/>TTS + speech recognition"]

  feed --> client --> poll --> db
  poll -- "new NDR (≤72 h)" --> agent
  web <--> api
  api --> agent
  agent -- "masked text" --> claude
  agent --> ledger --> client --> ship
  agent --> client --> pin
  jobs --> agent
  jobs -- "silent after reminder" --> twilio
  twilio -- "webhooks: answer / turn / status" --> api
  agent --> db
  ledger --> db
```

## Request paths
- **New NDR → first message.** The poller reads the last two pages of the feed each minute (new NDRs are appended at the end; the feed has no sort or "since" filter) and four pages of a rotating backfill sweep. Each NDR is upserted; a newly seen one with a failed attempt in the last 72 h gets a conversation and an opening message in the customer's language.
- **Customer message → TMS write.** `handleCustomerMessage` takes a per-conversation lock, runs hard rules (STOP, HELP, abuse, discount/refund), asks Claude for structured fields on the **masked** text when the rules aren't certain, merges both, and lets a pure state machine (`engine.decide`) choose the reply and any write. A write happens only after an explicit "yes" to a read-back of the details, and goes through the ledger.
- **Silence.** One reminder after 60 min; 120 min later the conversation goes to the ops desk and, within IST calling hours, the customer gets one call. Answering the call brings the conversation back to the bot; the call runs the same agent turn by turn (Twilio `<Gather>` speech → `handleCustomerMessage` → spoken reply). If the call ends unresolved, the conversation goes back to ops.
- **Ops.** The console reads the same tables. Takeover sets `handled_by='human'` and the bot goes quiet. Ops actions go through the same ledger path as the bot, so a repeated ops click is deduplicated, not written twice.
- **Grader hooks.** `/api/eval/*` (behind `EVAL_HOOKS_ENABLED`) opens a conversation for any AWB with the given TMS key and returns replies only after any write has finished.

## Data model
| Table | What it holds | Key points |
|---|---|---|
| `ndr` | One row per NDR from the feed: AWB, brand, reason, COD amount, customer, address, items | PII lives only here, in our database |
| `conversation` | One per outreach: state (`opened → collecting → confirming → writing → resolved/rto`, or `handed_to_ops`, `opted_out`, `closed`), `handled_by` (bot/human), `pending` (what the customer is confirming), `draft`, `outcome`, language, channel, `access_token` (chat/call link), `phone_hash` | The state machine reads and writes only this row |
| `message` | Every message: role (agent/customer/ops), text, `meta` (template key, how the agent read it, `via` = call / browser call) | The console transcript |
| `timeline_event` | Every event per shipment (contacted, replied, confirmed, written, replayed, call placed/answered/ended, takeover…) | Keyed by (tenant, AWB), so it spans conversations |
| `tms_write` | The write ledger: action, payload, `idempotency_key` (unique), status (pending/succeeded/rejected), attempts, last error, response | A succeeded key is never sent again; pending ones are retried every 2 min |
| `opt_out` | (tenant, phone hash, AWB) | Per phone for our own outreach; per shipment for grader/demo conversations |
| `brand_config` | Tone, allowed actions, languages per brand | Read for each message |
| `llm_usage` | Tokens and cost per Claude call | Feeds ₹ per rescued shipment |
| `voice_call` | One row per call: trigger (no_reply/ops), status, turns, duration, masked number | Updated from Twilio status callbacks |
| `poll_state`, `tenant` | Poller bookkeeping; TMS keys registered by the grader hook | |

## Trade-offs
- **Claude reads, code decides, templates speak.** The model only returns structured fields (intent, day offset, slot, address parts, language). Replies are vetted templates in four languages, so the bot can't promise a refund or discount and its output is testable. The cost is less natural phrasing than free generation; brand tone is a light rewrite on top.
- **Rules before the model.** STOP, HELP, abuse and money requests never reach Claude, and a plain "yes/haan/ஆம்" while confirming skips it. That cuts cost and latency (₹0.06 per rescued shipment on the 300 samples) and makes safety independent of the model.
- **PII masking.** Names, phone numbers, emails and addresses (house number, street, landmark, pincode) become tokens before Claude sees the text, and are restored afterwards: `Flat <NUM_1>, <ADDR_1>, near <ADDR_2>, Pune <NUM_2>`. In an address message everything is hidden except everyday words and the city, so an unknown street name is masked by default. The model says *where* each part is, and code checks the pincode against the TMS. Logs use the same masking. The cost is that the model can't use a place name's meaning, and speech recognition on calls still hears the address.
- **Idempotency key = hash(tenant, AWB, action, payload).** The same decision always maps to the same key, so retries, a restart or a double click all collapse into one TMS write. When retries run out we read the shipment back before calling the write failed, because the TMS sometimes applies a write and loses the response.
- **Polling over webhooks.** The webhook drops events, so polling is the source of truth. Reading the tail first finds new NDRs within a minute while using 6 of the 28 requests/min we allow ourselves, leaving room for writes. The page cursor is in memory: after a restart the sweep starts again from page 1, which only costs some re-reads (upserts are idempotent).
- **One service, in-process jobs.** Express, the poller, reminders and write retries run in one Node process (node-cron) on Render's free tier, kept awake by an external ping. Simple to run and demo; to scale out you'd move jobs to a single worker (or use Postgres advisory locks) so two instances don't both poll. Per-conversation locks are in-memory for the same reason.
- **Opt-out scope.** STOP from a phone stops all our outreach to that phone. Sandbox NDRs created for testing all share one phone number, so for grader and demo conversations the opt-out applies per shipment; otherwise one STOP test would block every later test.
- **Voice.** Twilio trial accounts can only call verified numbers, so every call goes to one verified number and the browser phone page (`/call/<token>`) demonstrates the same script with the browser's speech recognition and voice. Webhooks are scoped by the conversation's unguessable token, plus Twilio's signature check when `TWILIO_AUTH_TOKEN` is set. Hindi speech is recognised as Devanagari, so a Hinglish speaker's call continues in Hindi script. Automatic calls are limited to 9:00–20:00 IST, once per conversation, with a daily cap.
- **Customer chat as a web page.** WhatsApp Business API needs a verified business and approved templates, which a hackathon can't get. The chat page uses the same agent and the same templates, so moving to WhatsApp is a transport change.
