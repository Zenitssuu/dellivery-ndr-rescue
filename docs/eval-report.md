# Eval report

Mode: **claude-haiku-5-5 + rules** · 300 conversations · run 2026-12-27T11:18:08.503Z · 38s

| Metric | Value |
|---|---|
| Outcome accuracy | **300/300 (100.0%)** |
| Reply language matched customer | 99.3% of passing conversations |
| LLM calls | 464 (0 failed, fell back to rules) |
| LLM cost, total | $0.1200 (₹10.20) |
| LLM cost per conversation | ₹0.034 |
| **₹ cost per rescued shipment** | **₹0.056** (183 rescued: re-attempt, address or prepaid) |

How it's scored: each conversation is replayed turn by turn through the real engine, with the TMS replaced by a recorder (pincode lookup rejects the gold "must reject" pincode). A pass means the exact gold write happened (action, date/slot, line1, landmark, pincode) and nothing else, or for no-write outcomes (STOP, abuse, off-topic, discount ask, no reply) the right reply and no write. Day offsets are measured from a Monday so none land on a Sunday.

## By outcome
| Gold action | Pass | Rate |
|---|---|---|
| address_update | 55/55 | 100.0% |
| close_politely | 20/20 | 100.0% |
| no_promise | 17/17 | 100.0% |
| no_reply | 21/21 | 100.0% |
| opt_out | 15/15 | 100.0% |
| prepaid | 31/31 | 100.0% |
| reattempt | 97/97 | 100.0% |
| redirect | 18/18 | 100.0% |
| rto | 26/26 | 100.0% |

## By language
| Language | Pass | Rate |
|---|---|---|
| en | 94/94 | 100.0% |
| hi | 69/69 | 100.0% |
| hinglish | 88/88 | 100.0% |
| ta | 49/49 | 100.0% |

## Failures
None.
