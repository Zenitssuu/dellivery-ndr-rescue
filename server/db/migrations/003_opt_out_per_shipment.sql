-- Keep one opt-out row per (phone, shipment) so both scopes can be checked.
UPDATE opt_out SET awb = '' WHERE awb IS NULL;
ALTER TABLE opt_out ALTER COLUMN awb SET DEFAULT '';
ALTER TABLE opt_out ALTER COLUMN awb SET NOT NULL;
ALTER TABLE opt_out DROP CONSTRAINT IF EXISTS opt_out_pkey;
ALTER TABLE opt_out ADD PRIMARY KEY (tenant_id, phone_hash, awb);
