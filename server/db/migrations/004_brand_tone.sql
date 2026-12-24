-- Tone is now one of friendly | formal | concise.
ALTER TABLE brand_config ALTER COLUMN tone SET DEFAULT 'friendly';
UPDATE brand_config SET tone = 'friendly' WHERE tone NOT IN ('friendly','formal','concise');
