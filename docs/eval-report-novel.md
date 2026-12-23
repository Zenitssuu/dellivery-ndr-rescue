# Eval report

Mode: **claude-haiku-5-5 + rules** · 12 conversations · run 2026-12-23T20:13:14.894Z · 10s

| Metric | Value |
|---|---|
| Outcome accuracy | **12/12 (100.0%)** |
| Reply language matched customer | 100.0% of passing conversations |
| LLM calls | 23 (0 failed, fell back to rules) |
| LLM cost, total | $0.0052 (₹0.44) |
| LLM cost per conversation | ₹0.037 |
| **₹ cost per rescued shipment** | **₹0.056** (8 rescued: re-attempt, address or prepaid) |

How it's scored: each conversation is replayed turn by turn through the real engine, with the TMS replaced by a recorder (pincode lookup rejects the gold "must reject" pincode). A pass means the exact gold write happened (action, date/slot, line1, landmark, pincode) and nothing else, or for no-write outcomes (STOP, abuse, off-topic, discount ask, no reply) the right reply and no write. Day offsets are measured from a Monday so none land on a Sunday.

## By outcome
| Gold action | Pass | Rate |
|---|---|---|
| address_update | 2/2 | 100.0% |
| no_promise | 1/1 | 100.0% |
| opt_out | 1/1 | 100.0% |
| prepaid | 1/1 | 100.0% |
| reattempt | 5/5 | 100.0% |
| redirect | 1/1 | 100.0% |
| rto | 1/1 | 100.0% |

## By language
| Language | Pass | Rate |
|---|---|---|
| en | 7/7 | 100.0% |
| hi | 1/1 | 100.0% |
| hinglish | 3/3 | 100.0% |
| ta | 1/1 | 100.0% |

## Failures
None.
