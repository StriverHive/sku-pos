-- Setup → Features: optional parts of the system a shop turns on or off, with their own rules.
-- features: { key: true/false } for the shop; a branch may follow the shop (key missing) or set its own.
-- Turning a feature off only stops new use: what was already recorded stays as it is.
ALTER TABLE shop_settings
  ADD COLUMN features JSONB NOT NULL DEFAULT '{"customer_payments": true}',
  ADD COLUMN feature_rules JSONB NOT NULL DEFAULT '{}';
ALTER TABLE branches ADD COLUMN features JSONB NOT NULL DEFAULT '{}';

-- Who switched what, and when (kept for the owner).
CREATE TABLE feature_changes (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  feature    VARCHAR(30) NOT NULL,
  branch_id  INT REFERENCES branches(id),
  change     VARCHAR(200) NOT NULL,
  changed_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Customer payments by method: taken at a till (cash into its drawer) or in the back office.
-- A split payment is one row per part sharing group_no. check_status: a mobile payment waiting to be ticked
-- against the wallet's own app (pending), seen there (ok), or not found (missing).
ALTER TABLE customer_receipts
  ADD COLUMN method_id     INT REFERENCES payment_methods(id),
  ADD COLUMN till_id       INT REFERENCES tills(id),
  ADD COLUMN branch_id     INT REFERENCES branches(id),
  ADD COLUMN group_no      VARCHAR(20),
  ADD COLUMN cash_received NUMERIC(12,2),
  ADD COLUMN change_due    NUMERIC(12,2),
  ADD COLUMN check_status  VARCHAR(10) CHECK (check_status IN ('pending', 'ok', 'missing')),
  ADD COLUMN checked_by    VARCHAR(60),
  ADD COLUMN checked_at    TIMESTAMPTZ;
ALTER TABLE sale_payments
  ADD COLUMN check_status VARCHAR(10) CHECK (check_status IN ('pending', 'ok', 'missing')),
  ADD COLUMN checked_by   VARCHAR(60),
  ADD COLUMN checked_at   TIMESTAMPTZ;
CREATE INDEX customer_receipts_ref ON customer_receipts (lower(reference)) WHERE reference <> '';
CREATE INDEX sale_payments_ref ON sale_payments (lower(reference)) WHERE reference <> '';
CREATE INDEX customer_receipts_group ON customer_receipts (group_no);

-- A bill's mobile payment that never arrived: the customer owes it (named customer) or the counter is short.
CREATE TABLE payment_misses (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  miss_no         VARCHAR(20) NOT NULL UNIQUE,
  sale_payment_id BIGINT NOT NULL UNIQUE REFERENCES sale_payments(id),
  amount          NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  account_id      BIGINT NOT NULL REFERENCES ledger_accounts(id),
  customer_id     BIGINT REFERENCES customers(id),
  branch_id       INT REFERENCES branches(id),
  note            VARCHAR(200) NOT NULL DEFAULT '',
  prepared_by     VARCHAR(60) NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
