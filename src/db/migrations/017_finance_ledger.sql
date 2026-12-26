CREATE TABLE IF NOT EXISTS income_entries (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  received_at TEXT NOT NULL,
  payment_method TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  updated_at TEXT NOT NULL DEFAULT (to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  CHECK (received_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
);

CREATE INDEX IF NOT EXISTS idx_income_entries_received ON income_entries(received_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_income_entries_customer ON income_entries(customer_id);

-- Payment dates were not tracked before this migration. Only old paid invoices
-- use the last recorded update as an estimate. Idempotent updates keep the date.
ALTER TABLE quotes ADD COLUMN paid_at TEXT;
UPDATE quotes SET paid_at = updated_at WHERE status = 'paid' AND quote_number LIKE 'INV-%';
CREATE FUNCTION invoice_payment_time() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'paid' THEN
    NEW.paid_at := NULL;
  ELSIF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'paid' THEN
    NEW.paid_at := to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_payment_time BEFORE INSERT OR UPDATE OF status ON quotes
  FOR EACH ROW EXECUTE FUNCTION invoice_payment_time();

-- Invoice receipts are derived, never copied or editable as manual income.
CREATE VIEW income_ledger AS
  SELECT i.id, i.customer_id, i.amount_paise, i.currency, i.received_at, i.payment_method,
         i.reference, i.notes, i.created_at, i.updated_at, NULL::int AS invoice_id,
         NULL::text AS invoice_number, NULL::text AS invoice_status, NULL::bigint AS invoice_amount_paise,
         c.name AS customer_name
  FROM income_entries i LEFT JOIN customers c ON c.id = i.customer_id
  UNION ALL
  SELECT -q.id, q.customer_id, q.total_paise, q.currency, left(q.paid_at,10), 'Invoice',
         '', q.notes, q.created_at, q.updated_at, q.id, q.quote_number, q.status, q.total_paise,
         COALESCE(NULLIF(q.client_name, ''), q.service_name)
  FROM quotes q WHERE q.status = 'paid' AND q.quote_number LIKE 'INV-%';
