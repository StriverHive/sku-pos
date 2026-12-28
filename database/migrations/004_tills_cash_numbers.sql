-- Phase 3: each counter (till) has its own cash drawer, cash account and bill numbers.
-- Plan: docs/foundation-plan.md.

-- Every counter has its own cash account (Counter 1 of the main branch keeps 1000 "Cash drawer").
-- New ones take the next free code in 1001-1099 (1010 is the Safe).
CREATE FUNCTION make_till_cash(p_branch INT, p_name TEXT) RETURNS BIGINT LANGUAGE plpgsql AS $$
DECLARE c TEXT; n TEXT; aid BIGINT;
BEGIN
  SELECT min(g)::text INTO c FROM generate_series(1001, 1099) g
    WHERE g <> 1010 AND g::text NOT IN (SELECT code FROM ledger_accounts);
  IF c IS NULL THEN RAISE EXCEPTION 'No free cash account code left (1001-1099)'; END IF;
  n := left('Cash ' || (SELECT code FROM branches WHERE id = p_branch) || ' ' || p_name, 60);
  IF EXISTS (SELECT 1 FROM ledger_accounts WHERE name = n) THEN n := left(n, 54) || ' ' || c; END IF;
  INSERT INTO ledger_accounts (code, name, type, money_type, system) VALUES (c, n, 'asset', 'cash', TRUE) RETURNING id INTO aid;
  RETURN aid;
END $$;

CREATE FUNCTION till_cash_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cash_account_id IS NULL THEN NEW.cash_account_id := make_till_cash(NEW.branch_id, NEW.name); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER till_cash_account BEFORE INSERT OR UPDATE ON tills FOR EACH ROW EXECUTE FUNCTION till_cash_account();

UPDATE tills SET cash_account_id = make_till_cash(branch_id, name) WHERE cash_account_id IS NULL;
ALTER TABLE tills ALTER COLUMN cash_account_id SET NOT NULL;
ALTER TABLE tills ADD CONSTRAINT tills_cash_account_key UNIQUE (cash_account_id);

-- One open drawer per counter (was: one for the whole shop).
ALTER TABLE drawer_sessions ADD COLUMN till_id INT REFERENCES tills(id);
UPDATE drawer_sessions SET till_id = (SELECT min(id) FROM tills);
ALTER TABLE drawer_sessions ALTER COLUMN till_id SET NOT NULL;
DROP INDEX IF EXISTS one_open_drawer;
CREATE UNIQUE INDEX one_open_drawer_per_till ON drawer_sessions (till_id) WHERE closed_at IS NULL;

-- Which counter and branch took each bill and each return.
ALTER TABLE sales ADD COLUMN till_id INT REFERENCES tills(id), ADD COLUMN branch_id INT REFERENCES branches(id);
ALTER TABLE returns ADD COLUMN till_id INT REFERENCES tills(id), ADD COLUMN branch_id INT REFERENCES branches(id);
UPDATE sales SET till_id = t.id, branch_id = t.branch_id FROM (SELECT id, branch_id FROM tills ORDER BY id LIMIT 1) t;
UPDATE returns SET till_id = t.id, branch_id = t.branch_id FROM (SELECT id, branch_id FROM tills ORDER BY id LIMIT 1) t;
CREATE INDEX sales_till ON sales (till_id);

-- Bill numbers per counter: INV-M1-2026-00042.
ALTER TABLE doc_counters ALTER COLUMN prefix TYPE VARCHAR(16);
ALTER TABLE sales ALTER COLUMN invoice_no TYPE VARCHAR(30);
ALTER TABLE returns ALTER COLUMN return_no TYPE VARCHAR(30);
ALTER TABLE journal_entries ALTER COLUMN doc_no TYPE VARCHAR(30);
ALTER TABLE stock_movements ALTER COLUMN doc_no TYPE VARCHAR(30);
