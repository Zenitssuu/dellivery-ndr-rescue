# Discovery note: Dellivery NDR Rescue pilot

*FDE placement, 5 days. Sources: client brief (Ritu Malhotra, Head of Last-Mile Ops), kick-off call (Ritu, Karan from TMS, Fatima from the NDR desk), the TMS sandbox, the 2,000-event pilot feed and 300 sample conversations.*

## Users
| User | Need |
|---|---|
| **COD customer** whose delivery failed | Fix it in a minute, on chat, in their own language and script (Hinglish in the north, Tamil in TN, Devanagari Hindi among older UP/Bihar customers). |
| **NDR desk agent** (40 people, Gurugram, lead: Fatima) | Stop cold-calling from a spreadsheet. See every conversation, jump in on the hard ones. |
| **Ops head** (Ritu) | Rescue rate, RTO trend and ₹ cost per rescue she can defend to finance (limit she named: ₹10 per rescued shipment). |
| **TMS team** (Karan) | No load spikes, no double-booked re-attempts (couriers are penalised). |
| **Brands** | No promises of refunds, discounts or free delivery made in their name. |

## Today's process
Courier marks NDR → row lands in a spreadsheet → desk calls the customer. They reach **~35%**, often *after* the courier has already marked the shipment for return. **31% of pilot-brand shipments end in RTO** at ₹150–200 each in two-way freight, and brands are leaving over it.

## What the pilot feed says (2,000 NDRs, all COD)
- Reasons: not reachable 38% · address issue 23% · future delivery requested 14% · refused 13% · COD not ready 12%.
- Language hint present on 69% (Hindi 34%, English 23%, Tamil 13%); **31% unknown**, so detect from the first reply.
- Sample conversations (300) end in: re-attempt 32%, address update 18%, prepaid 10%, RTO 9%, no reply 7%, abuse 7%, off-topic 6%, discount ask 6%, STOP 5%.

## Success metrics
| Metric | Baseline | Pilot target (4 weeks) | How we measure |
|---|---|---|---|
| RTO rate, pilot brands | 31% | **< 24%** | TMS final status of NDR shipments |
| Re-attempt success | n/a | **> 70%** | delivered on the re-attempt we booked |
| Median time to resolve | hours–days | **< 2 h** | NDR received → outcome written to TMS |
| Contact rate within 30 min | ~35% reached, late | **100% contacted ≤ 30 min** | NDR received → first message |
| Rescue rate | n/a | tracked | resolved (re-attempt / address / prepaid) ÷ contacted |
| ₹ per rescued shipment | desk cost | **< ₹10** (LLM + messaging) | `llm_usage` ÷ rescued |
| Agent accuracy | n/a | ≥ 90% on the 300 samples | eval harness, gold outcome match |

## Scope (this pilot)
- Poll the TMS NDR feed (webhook only as a fast path: it drops events) and open a chat per NDR, with an opening message for the specific failure reason.
- Collect a structured outcome: new slot (today → +3 days IST, no Sunday, morning/afternoon/evening) · corrected address with house no., landmark and **pincode checked against the serviceability endpoint** · switch to prepaid (TMS sends the link) · RTO when the customer insists they didn't order.
- Confirm back, then write to the TMS **with an Idempotency-Key** and keep a per-shipment timeline.
- One reminder if silent, then hand to the desk. STOP → TMS opt-out, never message again. Abuse → close politely.
- Ops console: live list, filters, conversation view, human takeover, metrics. Per-brand tone/actions/languages.
- Bonus: outbound voice call for non-responders, Hindi/Tamil script replies.

## Out of scope (pilot)
Real WhatsApp Business API onboarding (templates, Meta approval) · payments (the TMS sends the link) · courier app changes · refunds or disputes · changing order contents · prepaid NDRs.

## Risks and mitigations
| Risk | Mitigation |
|---|---|
| Double-booked re-attempt after a retry or a lost TMS response | Deterministic Idempotency-Key per (tenant, AWB, action, payload); write ledger; read-back before giving up; chaos tests (30% 500s + 30% lost responses → exactly one booking). |
| TMS flakiness / rate limit (30/min, random 500s) | Sliding-window limiter at 28/min per key, backoff with jitter, Retry-After honoured; poller reads ≤6 pages/tick so writes always have budget. |
| LLM invents a promise (discount, refund, free delivery) | LLM only extracts intent and fields; replies come from vetted templates. An ops reply that mentions one is held for a second confirmation. |
| PII leaking to a third-party model (Legal) | Name, phone, address and pincode are masked to tokens before any LLM call or log line. Speech recognition on calls is a separate processor to clear with Legal. |
| Wrong date understood ("parso", "Monday") | Dates resolved in code against IST; customer confirms the exact date and slot before any write. |
| Wrong pincode → TMS rejects or courier fails again | Serviceability check before writing; ask again on failure. |
| "Not ordered" when a relative ordered it | Ask once ("maybe a family member ordered it?"); if they insist, mark RTO and don't argue (Ritu). |
| Messaging someone who said STOP | Opt-out stored by phone hash and in the TMS; checked before every outbound message, reminder and call. |
| Cost creep | Small model (Claude Haiku), rules handle STOP/abuse/discount without the LLM, per-conversation token tracking. |

## Open questions for Ritu / Karan
1. Can a re-attempt date be changed after it's booked? Until confirmed, one booking per NDR, and any change goes to the desk.
2. Prepaid link expiry, and what happens if it isn't paid before the re-attempt?
3. Customer contact hours (no messages after 9 PM?).
4. Which brands are in the pilot, and their tone guides?
