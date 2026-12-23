-- Agent working memory and links for the customer chat page.
ALTER TABLE conversation ADD COLUMN IF NOT EXISTS draft JSONB NOT NULL DEFAULT '{}';
ALTER TABLE conversation ADD COLUMN IF NOT EXISTS unclear_count INT NOT NULL DEFAULT 0;
ALTER TABLE conversation ADD COLUMN IF NOT EXISTS access_token TEXT;
ALTER TABLE conversation ADD COLUMN IF NOT EXISTS phone_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS conversation_token ON conversation (access_token);
ALTER TABLE tms_write ADD COLUMN IF NOT EXISTS conversation_id UUID;
CREATE INDEX IF NOT EXISTS llm_usage_conv ON llm_usage (conversation_id);
