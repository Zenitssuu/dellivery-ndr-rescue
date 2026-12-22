-- Core schema for NDR Rescue.
-- PII (name, phone, address) lives only in our own DB; it is masked before any LLM call or log line.

CREATE TABLE IF NOT EXISTS tenant (
  id          TEXT PRIMARY KEY,            -- TMS tenant id, or sha256(api_key)[0:12] for keys we only see via the eval hook
  api_key     TEXT NOT NULL UNIQUE,
  label       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ndr (
  ndr_id             TEXT PRIMARY KEY,
  tenant_id          TEXT NOT NULL REFERENCES tenant(id),
  awb                TEXT NOT NULL,
  brand              TEXT NOT NULL,
  reason_code        TEXT NOT NULL,
  courier_remark     TEXT,
  attempt_no         INT,
  attempted_at       TIMESTAMPTZ,
  payment_mode       TEXT,
  cod_amount         NUMERIC,
  customer           JSONB NOT NULL,         -- {name, phone, preferred_language}
  address            JSONB NOT NULL,         -- {line1, city, pincode}
  items              JSONB NOT NULL DEFAULT '[]',
  tms_status         TEXT,                   -- open | closed (from the NDR feed)
  first_seen_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ndr_tenant_awb ON ndr (tenant_id, awb);

CREATE TABLE IF NOT EXISTS conversation (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           TEXT NOT NULL REFERENCES tenant(id),
  ndr_id              TEXT NOT NULL REFERENCES ndr(ndr_id),
  awb                 TEXT NOT NULL,
  brand               TEXT NOT NULL,
  reason_code         TEXT NOT NULL,
  channel             TEXT NOT NULL DEFAULT 'web',      -- web | eval | voice
  language            TEXT,                             -- en | hi | hinglish | ta
  state               TEXT NOT NULL DEFAULT 'opened',   -- opened | collecting | confirming | writing | resolved | rto | opted_out | closed | handed_to_ops
  handled_by          TEXT NOT NULL DEFAULT 'bot',      -- bot | human
  intent              TEXT,                             -- reattempt | address_update | prepaid | rto | ...
  pending             JSONB,                            -- outcome collected but not yet confirmed
  outcome             JSONB,                            -- final structured outcome
  reminder_sent_at    TIMESTAMPTZ,
  last_customer_at    TIMESTAMPTZ,
  last_agent_at       TIMESTAMPTZ,
  resolved_at         TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversation_state ON conversation (state, updated_at DESC);
CREATE INDEX IF NOT EXISTS conversation_awb ON conversation (tenant_id, awb);

CREATE TABLE IF NOT EXISTS message (
  id               BIGSERIAL PRIMARY KEY,
  conversation_id  UUID NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
  role             TEXT NOT NULL,           -- agent | customer | ops | system
  text             TEXT NOT NULL,
  meta             JSONB NOT NULL DEFAULT '{}',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS message_conv ON message (conversation_id, id);

-- Every event on a shipment, ours and the TMS's, for the per-shipment timeline.
CREATE TABLE IF NOT EXISTS timeline_event (
  id               BIGSERIAL PRIMARY KEY,
  tenant_id        TEXT NOT NULL,
  awb              TEXT NOT NULL,
  conversation_id  UUID REFERENCES conversation(id) ON DELETE SET NULL,
  type             TEXT NOT NULL,           -- NDR_RECEIVED | CONTACTED | REMINDER_SENT | CUSTOMER_REPLIED | OUTCOME_CONFIRMED | TMS_WRITE_OK | TMS_WRITE_FAILED | OPTED_OUT | HANDED_TO_OPS | HUMAN_TAKEOVER | CALL_PLACED ...
  detail           JSONB NOT NULL DEFAULT '{}',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS timeline_awb ON timeline_event (tenant_id, awb, id);

-- Idempotency ledger for TMS writes: one row per logical write, keyed by a deterministic Idempotency-Key.
CREATE TABLE IF NOT EXISTS tms_write (
  id               BIGSERIAL PRIMARY KEY,
  tenant_id        TEXT NOT NULL,
  awb              TEXT NOT NULL,
  action           TEXT NOT NULL,           -- reattempt | address | payment_mode | rto | opt_out
  idempotency_key  TEXT NOT NULL UNIQUE,
  payload          JSONB NOT NULL,
  status           TEXT NOT NULL DEFAULT 'pending',   -- pending | succeeded | failed
  attempts         INT NOT NULL DEFAULT 0,
  response         JSONB,
  last_error       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS opt_out (
  tenant_id   TEXT NOT NULL,
  phone_hash  TEXT NOT NULL,
  awb         TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, phone_hash)
);

CREATE TABLE IF NOT EXISTS brand_config (
  brand            TEXT PRIMARY KEY,
  tone             TEXT NOT NULL DEFAULT 'warm, short, respectful',
  allowed_actions  TEXT[] NOT NULL DEFAULT ARRAY['reattempt','address_update','prepaid','rto'],
  languages        TEXT[] NOT NULL DEFAULT ARRAY['en','hi','hinglish','ta'],
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS llm_usage (
  id               BIGSERIAL PRIMARY KEY,
  conversation_id  UUID REFERENCES conversation(id) ON DELETE SET NULL,
  model            TEXT NOT NULL,
  purpose          TEXT,
  input_tokens     INT NOT NULL DEFAULT 0,
  output_tokens    INT NOT NULL DEFAULT 0,
  cost_usd         NUMERIC(12,6) NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS voice_call (
  id               BIGSERIAL PRIMARY KEY,
  conversation_id  UUID REFERENCES conversation(id) ON DELETE CASCADE,
  provider         TEXT NOT NULL,           -- twilio | browser
  provider_sid     TEXT,
  status           TEXT NOT NULL DEFAULT 'queued',
  detail           JSONB NOT NULL DEFAULT '{}',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Poller bookkeeping per tenant.
CREATE TABLE IF NOT EXISTS poll_state (
  tenant_id       TEXT PRIMARY KEY,
  last_run_at     TIMESTAMPTZ,
  last_ok_at      TIMESTAMPTZ,
  last_error      TEXT,
  ndrs_seen       INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  name        TEXT PRIMARY KEY,
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
