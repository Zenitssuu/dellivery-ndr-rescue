-- Outbound voice calls (bonus). voice_call was sketched in 001; this adds what the call flow records.
ALTER TABLE voice_call ALTER COLUMN provider SET DEFAULT 'twilio';
ALTER TABLE voice_call ADD COLUMN IF NOT EXISTS trigger TEXT NOT NULL DEFAULT 'ops';   -- no_reply | ops
ALTER TABLE voice_call ADD COLUMN IF NOT EXISTS to_masked TEXT;
ALTER TABLE voice_call ADD COLUMN IF NOT EXISTS duration_s INT;
ALTER TABLE voice_call ADD COLUMN IF NOT EXISTS turns INT NOT NULL DEFAULT 0;
ALTER TABLE voice_call ADD COLUMN IF NOT EXISTS error TEXT;
CREATE INDEX IF NOT EXISTS voice_call_conv ON voice_call (conversation_id, id);
CREATE INDEX IF NOT EXISTS voice_call_created ON voice_call (created_at);
