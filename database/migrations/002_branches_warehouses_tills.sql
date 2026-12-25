-- Foundation phase 1: company → branch → warehouse → till, and the foundation choices.
-- The database is the company. An existing shop becomes "Main branch" with "Main store" and "Counter 1".

-- A physical shop.
CREATE TABLE branches (
  id             SERIAL PRIMARY KEY,
  code           VARCHAR(4) NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]+$'),  -- goes into bill numbers: INV-M1-…
  name           VARCHAR(100) NOT NULL UNIQUE,
  address        VARCHAR(200) NOT NULL DEFAULT '',
  phone          VARCHAR(30) NOT NULL DEFAULT '',
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Where stock sits. No branch = a central warehouse that supplies branches.
CREATE TABLE warehouses (
  id         SERIAL PRIMARY KEY,
  branch_id  INTEGER REFERENCES branches (id),
  code       VARCHAR(6) NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]+$'),
  name       VARCHAR(100) NOT NULL UNIQUE,
  is_active  BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A counter that sells. It sells from one warehouse of its own branch; it gets its own cash drawer account in phase 3.
CREATE TABLE tills (
  id              SERIAL PRIMARY KEY,
  branch_id       INTEGER NOT NULL REFERENCES branches (id),
  warehouse_id    INTEGER NOT NULL REFERENCES warehouses (id),
  code            VARCHAR(4) NOT NULL CHECK (code ~ '^[A-Z0-9]+$'),
  name            VARCHAR(100) NOT NULL,
  cash_account_id BIGINT REFERENCES ledger_accounts (id),
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (branch_id, code),
  UNIQUE (branch_id, name)
);

-- A till must sell from a warehouse of its own branch.
CREATE FUNCTION till_warehouse_branch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM warehouses WHERE id = NEW.warehouse_id AND branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'A counter sells from a warehouse of its own branch';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER till_warehouse_branch BEFORE INSERT OR UPDATE ON tills FOR EACH ROW EXECUTE FUNCTION till_warehouse_branch();

INSERT INTO branches (code, name, address, phone) SELECT 'M', 'Main branch', address, phone FROM shop_settings;
INSERT INTO warehouses (branch_id, code, name) SELECT id, 'MAIN', 'Main store' FROM branches WHERE code = 'M';
INSERT INTO tills (branch_id, warehouse_id, code, name, cash_account_id)
  SELECT b.id, w.id, '1', 'Counter 1', (SELECT id FROM ledger_accounts WHERE code = '1000')
  FROM branches b JOIN warehouses w ON w.branch_id = b.id WHERE b.code = 'M';

-- Foundation choices. The ones marked locked need the manager PIN, an approver and a reason to change.
ALTER TABLE shop_settings
  ADD COLUMN costing_method VARCHAR(10) NOT NULL DEFAULT 'average' CHECK (costing_method IN ('average', 'fifo', 'item')),  -- locked
  ADD COLUMN cost_scope     VARCHAR(10) NOT NULL DEFAULT 'company' CHECK (cost_scope IN ('company', 'warehouse')),       -- locked
  ADD COLUMN stock_owner    VARCHAR(10) NOT NULL DEFAULT 'company' CHECK (stock_owner IN ('company', 'branch')),         -- locked
  ADD COLUMN bill_numbers   VARCHAR(10) NOT NULL DEFAULT 'till'    CHECK (bill_numbers IN ('till', 'branch', 'company')), -- locked
  ADD COLUMN buying         VARCHAR(10) NOT NULL DEFAULT 'branch'  CHECK (buying IN ('branch', 'central', 'both')),
  ADD COLUMN returns_at     VARCHAR(10) NOT NULL DEFAULT 'any'     CHECK (returns_at IN ('till', 'branch', 'any')),
  ADD COLUMN credit_scope   VARCHAR(10) NOT NULL DEFAULT 'company' CHECK (credit_scope IN ('company', 'branch')),
  ADD COLUMN points_scope   VARCHAR(10) NOT NULL DEFAULT 'company' CHECK (points_scope IN ('company', 'branch')),
  ADD COLUMN price_scope    VARCHAR(10) NOT NULL DEFAULT 'company' CHECK (price_scope IN ('company', 'branch')),
  ADD COLUMN manager_pin    TEXT,                                   -- scrypt hash, never sent to screens
  ADD COLUMN setup_done     BOOLEAN NOT NULL DEFAULT FALSE;          -- the first-run questions were answered
UPDATE shop_settings SET setup_done = EXISTS (SELECT 1 FROM sales);  -- a shop already selling skips the questions

-- History: the PIN is recorded as changed but never shown; approver and start date come from the transaction.
CREATE OR REPLACE FUNCTION log_setting_changes() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE k TEXT;
BEGIN
  FOR k IN SELECT key FROM jsonb_each(to_jsonb(NEW)) LOOP
    IF to_jsonb(NEW) -> k IS DISTINCT FROM to_jsonb(OLD) -> k THEN
      INSERT INTO settings_history (setting, old_value, new_value, changed_by, reason, approved_by, effective_from)
      VALUES (k,
              CASE WHEN k = 'manager_pin' THEN CASE WHEN OLD.manager_pin IS NULL THEN NULL ELSE 'set' END ELSE to_jsonb(OLD) ->> k END,
              CASE WHEN k = 'manager_pin' THEN CASE WHEN NEW.manager_pin IS NULL THEN NULL ELSE 'set' END ELSE to_jsonb(NEW) ->> k END,
              COALESCE(current_setting('sku.by', true), ''), COALESCE(current_setting('sku.reason', true), ''),
              COALESCE(current_setting('sku.approved_by', true), ''), NULLIF(current_setting('sku.effective_from', true), '')::date);
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
