ALTER TABLE quotes ADD COLUMN IF NOT EXISTS issuer_name TEXT NOT NULL DEFAULT 'CosmIQ OS';
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS issuer_email TEXT NOT NULL DEFAULT 'support@cosmiqos.com';
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS issuer_details TEXT NOT NULL DEFAULT 'Automation where required. Humans where it matters.';
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS issuer_logo_data TEXT NOT NULL DEFAULT '';

INSERT INTO app_settings (key, value)
VALUES
  ('invoice_brand_name', 'CosmIQ OS'),
  ('invoice_brand_email', 'support@cosmiqos.com'),
  ('invoice_brand_details', 'Automation where required. Humans where it matters.'),
  ('invoice_brand_logo_data', '')
ON CONFLICT (key) DO NOTHING;
