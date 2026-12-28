-- Accounting engine (Phase A). Safe to run on a new or an existing database: everything is IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS ledger_accounts (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code       VARCHAR(10) NOT NULL UNIQUE,
  name       VARCHAR(60) NOT NULL UNIQUE,
  type       VARCHAR(10) NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
  money_type VARCHAR(10) CHECK (money_type IN ('cash', 'bank', 'mobile', 'card')),  -- set = a place money sits (Accounts page)
  pay_method VARCHAR(10) UNIQUE CHECK (pay_method IN ('Cash', 'Card', 'Mobile')),   -- till payments land here
  is_category BOOLEAN NOT NULL DEFAULT FALSE,                                        -- offered as an expense category
  system     BOOLEAN NOT NULL DEFAULT FALSE,
  is_active  BOOLEAN NOT NULL DEFAULT TRUE
);

INSERT INTO ledger_accounts (code, name, type, money_type, pay_method, is_category, system) VALUES
  ('1000', 'Cash drawer', 'asset', 'cash', 'Cash', FALSE, TRUE),
  ('1010', 'Safe', 'asset', 'cash', NULL, FALSE, TRUE),
  ('1100', 'Bank account', 'asset', 'bank', NULL, FALSE, TRUE),
  ('1200', 'bKash', 'asset', 'mobile', 'Mobile', FALSE, TRUE),
  ('1210', 'Nagad', 'asset', 'mobile', NULL, FALSE, FALSE),
  ('1300', 'Card machine', 'asset', 'card', 'Card', FALSE, TRUE),
  ('1400', 'Stock', 'asset', NULL, NULL, FALSE, TRUE),
  ('1500', 'Customer dues', 'asset', NULL, NULL, FALSE, TRUE),
  ('1600', 'Staff advance', 'asset', NULL, NULL, TRUE, TRUE),
  ('2000', 'Supplier dues', 'liability', NULL, NULL, FALSE, TRUE),
  ('2100', 'Goods received, not billed', 'liability', NULL, NULL, FALSE, TRUE),
  ('2200', 'Expenses to pay', 'liability', NULL, NULL, FALSE, TRUE),
  ('2300', 'VAT payable', 'liability', NULL, NULL, FALSE, TRUE),
  ('2900', 'Exchange credit', 'liability', NULL, NULL, FALSE, TRUE),
  ('3000', 'Owner capital', 'equity', NULL, NULL, FALSE, TRUE),
  ('3100', 'Owner drawings', 'equity', NULL, NULL, FALSE, TRUE),
  ('4000', 'Sales', 'income', NULL, NULL, FALSE, TRUE),
  ('4100', 'Sales returns', 'income', NULL, NULL, FALSE, TRUE),
  ('4200', 'Discounts given', 'income', NULL, NULL, FALSE, TRUE),
  ('5000', 'Cost of goods sold', 'expense', NULL, NULL, FALSE, TRUE),
  ('5100', 'Stock losses', 'expense', NULL, NULL, FALSE, TRUE),
  ('5150', 'Purchase price differences', 'expense', NULL, NULL, FALSE, TRUE),
  ('5200', 'bKash / card / bank fees', 'expense', NULL, NULL, TRUE, TRUE),
  ('5900', 'Cash short / over', 'expense', NULL, NULL, FALSE, TRUE),
  ('6000', 'Rent', 'expense', NULL, NULL, TRUE, FALSE),
  ('6010', 'Staff salary', 'expense', NULL, NULL, TRUE, FALSE),
  ('6020', 'Electricity', 'expense', NULL, NULL, TRUE, FALSE),
  ('6030', 'Water / gas', 'expense', NULL, NULL, TRUE, FALSE),
  ('6040', 'Internet / phone', 'expense', NULL, NULL, TRUE, FALSE),
  ('6050', 'Transport / delivery', 'expense', NULL, NULL, TRUE, FALSE),
  ('6060', 'Shop supplies', 'expense', NULL, NULL, TRUE, FALSE),
  ('6070', 'Repairs', 'expense', NULL, NULL, TRUE, FALSE),
  ('6080', 'Cleaning / tea / snacks', 'expense', NULL, NULL, TRUE, FALSE),
  ('6990', 'Other expenses', 'expense', NULL, NULL, TRUE, FALSE)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS customers (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name         VARCHAR(100) NOT NULL,
  phone        VARCHAR(30) NOT NULL UNIQUE,
  address      VARCHAR(200) NOT NULL DEFAULT '',
  grp          VARCHAR(10) NOT NULL DEFAULT 'Regular' CHECK (grp IN ('Walk-in', 'Regular', 'Wholesale')),
  credit_limit NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),  -- 0 = no credit
  note         VARCHAR(200) NOT NULL DEFAULT '',
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Columns the accounting engine adds to existing documents.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS customer_id BIGINT REFERENCES customers (id);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS on_credit NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (on_credit >= 0);  -- part of the total the customer owes (baki)
ALTER TABLE returns ADD COLUMN IF NOT EXISTS customer_credit NUMERIC(12,2) NOT NULL DEFAULT 0;  -- part of the return taken off what the customer owes
ALTER TABLE supplier_payments ADD COLUMN IF NOT EXISTS account_id BIGINT REFERENCES ledger_accounts (id);
ALTER TABLE supplier_refunds ADD COLUMN IF NOT EXISTS account_id BIGINT REFERENCES ledger_accounts (id);
ALTER TABLE supplier_bills ADD COLUMN IF NOT EXISTS grn_value NUMERIC(12,2);  -- value its deliveries were booked at
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS drawer_required BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS cash_short_flag NUMERIC(12,2) NOT NULL DEFAULT 100;
-- Cash drawer: change kept in the drawer each night, and the notes and coins counted at closing ('' = the currency's usual ones).
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS drawer_float NUMERIC(12,2) NOT NULL DEFAULT 2000 CHECK (drawer_float >= 0);
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS cash_notes VARCHAR(200) NOT NULL DEFAULT '';
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS credit_limit_rule VARCHAR(5) NOT NULL DEFAULT 'block' CHECK (credit_limit_rule IN ('block', 'warn'));
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS credit_days SMALLINT NOT NULL DEFAULT 30 CHECK (credit_days > 0);

CREATE TABLE IF NOT EXISTS customer_receipts (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rcv_no      VARCHAR(20) NOT NULL UNIQUE,
  customer_id BIGINT NOT NULL REFERENCES customers (id),
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  account_id  BIGINT NOT NULL REFERENCES ledger_accounts (id),
  reference   VARCHAR(60) NOT NULL DEFAULT '',
  note        VARCHAR(200) NOT NULL DEFAULT '',
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at   TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS expenses (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  exp_no          VARCHAR(20) NOT NULL UNIQUE,
  expense_date    DATE NOT NULL,
  category_id     BIGINT NOT NULL REFERENCES ledger_accounts (id),
  amount          NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  advance         NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (advance >= 0 AND advance <= amount),  -- staff advance deducted from a salary
  paid_on_create  BOOLEAN NOT NULL,
  paid_account_id BIGINT REFERENCES ledger_accounts (id),
  paid_at         TIMESTAMPTZ,
  payee           VARCHAR(100) NOT NULL DEFAULT '',
  note            VARCHAR(200) NOT NULL DEFAULT '',
  receipt_ref     VARCHAR(50) NOT NULL DEFAULT '',
  recurring_id    BIGINT,
  prepared_by     VARCHAR(60) NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at       TIMESTAMPTZ,
  void_reason     VARCHAR(100) NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS recurring_expenses (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  category_id  BIGINT NOT NULL REFERENCES ledger_accounts (id),
  amount       NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  payee        VARCHAR(100) NOT NULL DEFAULT '',
  day_of_month SMALLINT NOT NULL DEFAULT 1 CHECK (day_of_month BETWEEN 1 AND 28),
  last_month   DATE,       -- first day of the last month it was made for
  is_active    BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS transfers (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trf_no      VARCHAR(20) NOT NULL UNIQUE,
  from_id     BIGINT NOT NULL REFERENCES ledger_accounts (id),
  to_id       BIGINT NOT NULL REFERENCES ledger_accounts (id),
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  fee         NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (fee >= 0 AND fee < amount),
  note        VARCHAR(200) NOT NULL DEFAULT '',
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at   TIMESTAMPTZ,
  CHECK (from_id <> to_id)
);

CREATE TABLE IF NOT EXISTS owner_entries (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  own_no      VARCHAR(20) NOT NULL UNIQUE,
  kind        VARCHAR(3) NOT NULL CHECK (kind IN ('in', 'out')),
  account_id  BIGINT NOT NULL REFERENCES ledger_accounts (id),
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  note        VARCHAR(200) NOT NULL DEFAULT '',
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at   TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS drawer_sessions (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cls_no        VARCHAR(20) NOT NULL UNIQUE,
  opened_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  opened_by     VARCHAR(60) NOT NULL DEFAULT '',
  open_expected NUMERIC(12,2) NOT NULL,
  open_counted  NUMERIC(12,2) NOT NULL CHECK (open_counted >= 0),
  open_reason   VARCHAR(200) NOT NULL DEFAULT '',
  expected      NUMERIC(12,2),
  counted       NUMERIC(12,2) CHECK (counted >= 0),
  notes         JSONB,      -- count by note: {"1000": 3, "500": 7, ...}
  left_float    NUMERIC(12,2) CHECK (left_float >= 0),
  to_safe       NUMERIC(12,2) CHECK (to_safe >= 0),
  reason        VARCHAR(200) NOT NULL DEFAULT '',
  closed_by     VARCHAR(60),
  closed_at     TIMESTAMPTZ
);
-- One open drawer per counter: index one_open_drawer_per_till, database/migrations/004_tills_cash_numbers.sql.

CREATE TABLE IF NOT EXISTS opening_balances (
  id           SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  lines        JSONB NOT NULL,   -- [{account_id | customer_id, amount, diff}]
  prepared_by  VARCHAR(60) NOT NULL DEFAULT '',
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The books: every document writes one balanced entry; cancelling writes the mirror entry.
CREATE TABLE IF NOT EXISTS journal_entries (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_date  DATE NOT NULL,
  doc_type    VARCHAR(20) NOT NULL,
  doc_id      BIGINT NOT NULL,
  doc_no      VARCHAR(20) NOT NULL,
  memo        VARCHAR(200) NOT NULL DEFAULT '',
  reverses_id BIGINT UNIQUE REFERENCES journal_entries (id),
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS journal_entries_doc ON journal_entries (doc_type, doc_id);
CREATE INDEX IF NOT EXISTS journal_entries_date ON journal_entries (entry_date);

CREATE TABLE IF NOT EXISTS journal_lines (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id   BIGINT NOT NULL REFERENCES journal_entries (id),
  account_id BIGINT NOT NULL REFERENCES ledger_accounts (id),
  debit      NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit     NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  party_type VARCHAR(10) CHECK (party_type IN ('customer', 'supplier')),
  party_id   BIGINT,
  CHECK ((debit = 0) <> (credit = 0)),
  CHECK ((party_type IS NULL) = (party_id IS NULL))
);
CREATE INDEX IF NOT EXISTS journal_lines_entry ON journal_lines (entry_id);
CREATE INDEX IF NOT EXISTS journal_lines_account ON journal_lines (account_id);
CREATE INDEX IF NOT EXISTS journal_lines_party ON journal_lines (party_type, party_id);

-- Debits must equal credits for every entry, checked when the transaction commits.
CREATE OR REPLACE FUNCTION journal_balanced() RETURNS trigger AS $$
BEGIN
  IF (SELECT sum(debit - credit) FROM journal_lines WHERE entry_id = NEW.entry_id) <> 0 THEN
    RAISE EXCEPTION 'Journal entry % does not balance', NEW.entry_id;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS journal_balanced ON journal_lines;
CREATE CONSTRAINT TRIGGER journal_balanced AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_balanced();

CREATE OR REPLACE FUNCTION journal_permanent() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'The books are permanent: post a correcting entry instead';
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS journal_entries_permanent ON journal_entries;
CREATE TRIGGER journal_entries_permanent BEFORE UPDATE OR DELETE ON journal_entries FOR EACH ROW EXECUTE FUNCTION journal_permanent();
DROP TRIGGER IF EXISTS journal_lines_permanent ON journal_lines;
CREATE TRIGGER journal_lines_permanent BEFORE UPDATE OR DELETE ON journal_lines FOR EACH ROW EXECUTE FUNCTION journal_permanent();

-- ---------- B5: matching bank / bKash / card statements, and cheques ----------
-- A reconciliation is the owner ticking the entries that appear on a statement until the ticked total equals
-- the statement balance. Marks point at a document's entry (doc_type, doc_id, original or reversal), never at a
-- journal line id, so they survive rebuildBooks. They are not books: undoing a reconciliation deletes its marks.
CREATE TABLE IF NOT EXISTS reconciliations (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rec_no            VARCHAR(20) NOT NULL UNIQUE,
  account_id        BIGINT NOT NULL REFERENCES ledger_accounts (id),
  statement_date    DATE NOT NULL,
  statement_balance NUMERIC(14,2) NOT NULL,
  ticked            INT NOT NULL DEFAULT 0,
  prepared_by       VARCHAR(60) NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  undone_at         TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS recon_marks (
  account_id        BIGINT NOT NULL REFERENCES ledger_accounts (id),
  doc_type          VARCHAR(30) NOT NULL,
  doc_id            BIGINT NOT NULL,
  reversal          BOOLEAN NOT NULL,
  reconciliation_id BIGINT NOT NULL REFERENCES reconciliations (id),
  PRIMARY KEY (account_id, doc_type, doc_id, reversal)
);
ALTER TABLE customer_receipts ADD COLUMN IF NOT EXISTS is_cheque BOOLEAN NOT NULL DEFAULT false;
-- A cheque that came back unpaid. Its payment/receipt is cancelled (reversed) at the same time.
CREATE TABLE IF NOT EXISTS cheque_bounces (
  doc_type    VARCHAR(30) NOT NULL,
  doc_id      BIGINT NOT NULL,
  bounced_on  DATE NOT NULL DEFAULT current_date,
  note        VARCHAR(200) NOT NULL DEFAULT '',
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  PRIMARY KEY (doc_type, doc_id)
);

-- B6: closing the books. Nothing can be posted on or before books_locked_to (a month end).
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS books_locked_to DATE;
CREATE TABLE IF NOT EXISTS period_log (
  id          SERIAL PRIMARY KEY,
  action      VARCHAR(10) NOT NULL CHECK (action IN ('close', 'reopen', 'year')),
  locked_to   DATE,
  reason      VARCHAR(200) NOT NULL DEFAULT '',
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Year-end close: the year's profit moves from income and expense accounts into 3200.
CREATE TABLE IF NOT EXISTS year_closes (
  id          SERIAL PRIMARY KEY,
  year_end    DATE NOT NULL UNIQUE,
  profit      NUMERIC(14,2) NOT NULL DEFAULT 0,
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO ledger_accounts (code, name, type, money_type, pay_method, is_category, system) VALUES
  ('3200', 'Profit from past years', 'equity', NULL, NULL, FALSE, TRUE)
ON CONFLICT (code) DO NOTHING;

-- B7: VAT. Input VAT on a supplier bill lowers the VAT to pay (2300); VAT paid to the government is a payment from 2300.
ALTER TABLE supplier_bills ADD COLUMN IF NOT EXISTS input_vat NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (input_vat >= 0);
CREATE TABLE IF NOT EXISTS vat_payments (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pay_no      VARCHAR(20) NOT NULL UNIQUE,                 -- VAT-2026-00001
  period      DATE NOT NULL,                               -- first day of the month the VAT is for
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  account_id  BIGINT NOT NULL REFERENCES ledger_accounts (id),
  challan     VARCHAR(50) NOT NULL DEFAULT '',             -- treasury challan / e-payment number
  note        VARCHAR(200) NOT NULL DEFAULT '',
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at   TIMESTAMPTZ
);

-- B8: writing off a customer's debt (bad debt) and credit notes (money off what they owe, no goods back).
CREATE TABLE IF NOT EXISTS customer_adjustments (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  adj_no      VARCHAR(20) NOT NULL UNIQUE,                 -- WO-2026-00001 / CN-2026-00001
  kind        VARCHAR(10) NOT NULL CHECK (kind IN ('writeoff', 'credit')),
  customer_id BIGINT NOT NULL REFERENCES customers (id),
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  reason      VARCHAR(200) NOT NULL,
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at   TIMESTAMPTZ,
  void_reason VARCHAR(200) NOT NULL DEFAULT ''
);
INSERT INTO ledger_accounts (code, name, type, money_type, pay_method, is_category, system) VALUES
  ('5300', 'Bad debts written off', 'expense', NULL, NULL, FALSE, TRUE)
ON CONFLICT (code) DO NOTHING;

-- Loans the shop takes (bank, relative, friend): money owed back, not the owner's capital.
INSERT INTO ledger_accounts (code, name, type, money_type, pay_method, is_category, system) VALUES
  ('2400', 'Loans to repay', 'liability', NULL, NULL, FALSE, TRUE),
  ('5400', 'Loan interest', 'expense', NULL, NULL, FALSE, TRUE),
  ('4500', 'Bank interest', 'income', NULL, NULL, TRUE, FALSE),
  ('4510', 'Scrap and carton sales', 'income', NULL, NULL, TRUE, FALSE),
  ('4520', 'Supplier bonus / commission', 'income', NULL, NULL, TRUE, FALSE),
  ('4890', 'Other income', 'income', NULL, NULL, TRUE, FALSE)
ON CONFLICT (code) DO NOTHING;
CREATE TABLE IF NOT EXISTS loans (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lender      VARCHAR(100) NOT NULL,
  phone       VARCHAR(30) NOT NULL DEFAULT '',
  note        VARCHAR(200) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Money borrowed (kind 'in') or paid back (kind 'repay': principal lowers the loan, interest is an expense).
CREATE TABLE IF NOT EXISTS loan_moves (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  move_no     VARCHAR(20) NOT NULL UNIQUE,                 -- LOAN-2026-00001
  loan_id     BIGINT NOT NULL REFERENCES loans (id),
  kind        VARCHAR(5) NOT NULL CHECK (kind IN ('in', 'repay')),
  principal   NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (principal >= 0),
  interest    NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (interest >= 0),
  account_id  BIGINT NOT NULL REFERENCES ledger_accounts (id),
  note        VARCHAR(200) NOT NULL DEFAULT '',
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at   TIMESTAMPTZ,
  CHECK (principal + interest > 0)
);
-- Money the shop earns outside sales: bank interest, scrap and cartons, supplier bonus.
CREATE TABLE IF NOT EXISTS other_income (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  inc_no      VARCHAR(20) NOT NULL UNIQUE,                 -- INC-2026-00001
  category_id BIGINT NOT NULL REFERENCES ledger_accounts (id),
  account_id  BIGINT NOT NULL REFERENCES ledger_accounts (id),
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  payer       VARCHAR(100) NOT NULL DEFAULT '',
  note        VARCHAR(200) NOT NULL DEFAULT '',
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at   TIMESTAMPTZ
);

-- Cost centers: departments (Grocery, Phones, Clothes, Shoes…). Income and expense lines carry the department they belong to;
-- NULL means "Shared" (the whole shop: rent, electricity…). A category's department is its own or the nearest parent's.
CREATE TABLE IF NOT EXISTS departments (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       VARCHAR(60) NOT NULL UNIQUE,
  is_active  BOOLEAN NOT NULL DEFAULT TRUE
);
ALTER TABLE categories ADD COLUMN IF NOT EXISTS dept_id BIGINT REFERENCES departments (id);
ALTER TABLE journal_lines ADD COLUMN IF NOT EXISTS dept_id BIGINT REFERENCES departments (id);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS dept_id BIGINT REFERENCES departments (id);

CREATE OR REPLACE FUNCTION dept_of_category(cat BIGINT) RETURNS BIGINT LANGUAGE sql STABLE AS $$
  WITH RECURSIVE up AS (
    SELECT id, parent_id, dept_id, 0 AS depth FROM categories WHERE id = cat
    UNION ALL SELECT c.id, c.parent_id, c.dept_id, up.depth + 1 FROM categories c JOIN up ON c.id = up.parent_id)
  SELECT dept_id FROM up WHERE dept_id IS NOT NULL ORDER BY depth LIMIT 1 $$;
CREATE OR REPLACE FUNCTION dept_of_variant(v BIGINT) RETURNS BIGINT LANGUAGE sql STABLE AS $$
  SELECT dept_of_category(p.category_id) FROM variants x JOIN products p ON p.id = x.product_id WHERE x.id = v $$;

-- Automatic departments: every top-level category gets a department of its own (auto_category_id points back to it).
-- While it stays automatic, renaming the category renames it and deleting the category removes it (or switches it off
-- when past sales used it). Linking categories by hand makes it a manual department that is never changed for you.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'departments' AND column_name = 'auto_category_id') THEN
    ALTER TABLE departments ADD COLUMN auto_category_id BIGINT UNIQUE;
    UPDATE departments d SET auto_category_id = c.id FROM categories c
      WHERE c.level = 1 AND c.dept_id = d.id AND c.name = d.name AND (SELECT count(*) FROM categories k WHERE k.dept_id = d.id) = 1;
    -- one-time tidy: departments nothing ever used (left over from deleted categories)
    DELETE FROM departments d WHERE NOT EXISTS (SELECT 1 FROM categories WHERE dept_id = d.id)
      AND NOT EXISTS (SELECT 1 FROM journal_lines WHERE dept_id = d.id) AND NOT EXISTS (SELECT 1 FROM expenses WHERE dept_id = d.id);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION category_department() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d BIGINT;
BEGIN
  IF NEW.level = 1 AND NEW.dept_id IS NULL THEN  -- new top category, or one moved to the top
    INSERT INTO departments (name, auto_category_id) VALUES (NEW.name, NEW.id) ON CONFLICT (name) DO NOTHING RETURNING id INTO d;
    NEW.dept_id := COALESCE(d, (SELECT id FROM departments WHERE name = NEW.name));
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS category_department ON categories;
CREATE TRIGGER category_department BEFORE INSERT OR UPDATE OF level, dept_id ON categories FOR EACH ROW EXECUTE FUNCTION category_department();

CREATE OR REPLACE FUNCTION category_department_follow() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM departments WHERE auto_category_id = OLD.id) THEN
      IF EXISTS (SELECT 1 FROM categories WHERE dept_id = OLD.dept_id) OR EXISTS (SELECT 1 FROM journal_lines WHERE dept_id = OLD.dept_id)
         OR EXISTS (SELECT 1 FROM expenses WHERE dept_id = OLD.dept_id) THEN
        UPDATE departments SET auto_category_id = NULL, is_active = FALSE WHERE auto_category_id = OLD.id;
      ELSE
        DELETE FROM departments WHERE auto_category_id = OLD.id;
      END IF;
    END IF;
    RETURN OLD;
  END IF;
  -- a hand-made link ends "automatic": for the category's old department and for the one it joins
  IF NEW.dept_id IS DISTINCT FROM OLD.dept_id THEN
    UPDATE departments SET auto_category_id = NULL
      WHERE (auto_category_id = NEW.id AND id IS DISTINCT FROM NEW.dept_id) OR (id = NEW.dept_id AND auto_category_id IS DISTINCT FROM NEW.id);
  END IF;
  IF NEW.name IS DISTINCT FROM OLD.name THEN
    BEGIN
      UPDATE departments SET name = NEW.name WHERE auto_category_id = NEW.id;
    EXCEPTION WHEN unique_violation THEN NULL;  -- another department has that name: keep the old one
    END;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS category_department_follow ON categories;
CREATE TRIGGER category_department_follow AFTER UPDATE OR DELETE ON categories FOR EACH ROW EXECUTE FUNCTION category_department_follow();

-- Currency shown on screens, receipts and messages (money is still stored in 1/100 units).
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS currency_symbol VARCHAR(8) NOT NULL DEFAULT 'Tk';
-- The shop's clock: "today", offer hours, due dates and document years all follow it.
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS time_zone VARCHAR(60) NOT NULL DEFAULT 'Asia/Dhaka';
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS currency_after BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS number_format VARCHAR(10) NOT NULL DEFAULT 'en-US';

-- The day a document belongs to. Here only the shop's clock; migration 009 replaces it with the branch's own clock.
DO $$ BEGIN
  IF to_regprocedure('branch_day(timestamptz,int)') IS NULL THEN
    CREATE FUNCTION branch_day(ts timestamptz, b int) RETURNS date LANGUAGE sql STABLE
      AS 'SELECT (ts AT TIME ZONE (SELECT time_zone FROM shop_settings LIMIT 1))::date';
  END IF;
END $$;
