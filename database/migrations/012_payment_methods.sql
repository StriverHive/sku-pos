-- Payment methods the shop manages (Setup → Payment methods) and split payment: one bill paid in several ways.
-- Cash lands in the counter's own drawer; every other method in its own money account (bKash, Nagad, each bank's card machine).
CREATE TABLE payment_methods (
  id         INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       VARCHAR(40) NOT NULL UNIQUE,
  kind       VARCHAR(10) NOT NULL CHECK (kind IN ('cash', 'mobile', 'card', 'bank')),
  account_id INT REFERENCES ledger_accounts(id),
  ref_rule   VARCHAR(10) NOT NULL DEFAULT 'optional' CHECK (ref_rule IN ('off', 'optional', 'required')), -- TrxID / slip no.
  is_active  BOOLEAN NOT NULL DEFAULT TRUE,
  position   INT NOT NULL DEFAULT 0,
  CHECK ((kind = 'cash') = (account_id IS NULL))
);
CREATE UNIQUE INDEX one_cash_method ON payment_methods (kind) WHERE kind = 'cash';

-- Today's three: Cash, and the accounts that took Mobile and Card payments; other wallets are added switched off.
INSERT INTO payment_methods (name, kind, ref_rule, position) VALUES ('Cash', 'cash', 'off', 0);
INSERT INTO payment_methods (name, kind, account_id, position)
  SELECT name, CASE pay_method WHEN 'Mobile' THEN 'mobile' ELSE 'card' END, id, CASE pay_method WHEN 'Mobile' THEN 1 ELSE 3 END
  FROM ledger_accounts WHERE pay_method IN ('Mobile', 'Card');
INSERT INTO payment_methods (name, kind, account_id, is_active, position)
  SELECT name, 'mobile', id, FALSE, 2 FROM ledger_accounts
  WHERE money_type = 'mobile' AND pay_method IS NULL AND is_active ON CONFLICT (name) DO NOTHING;

-- A bill's method is now a name (or 'Split'); the parts are in sale_payments.
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT conrelid::regclass AS t, conname FROM pg_constraint
    WHERE conname IN ('sales_payment_method_check', 'returns_refund_method_check') LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.t, r.conname);
  END LOOP;
END $$;
ALTER TABLE sales ALTER COLUMN payment_method TYPE VARCHAR(40);
ALTER TABLE returns ALTER COLUMN refund_method TYPE VARCHAR(40), ADD COLUMN refund_method_id INT REFERENCES payment_methods(id);

-- One row per way a bill was paid; amounts are what was kept (cash after change).
CREATE TABLE sale_payments (
  id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sale_id   BIGINT NOT NULL REFERENCES sales(id),
  method_id INT NOT NULL REFERENCES payment_methods(id),
  amount    NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  reference VARCHAR(40) NOT NULL DEFAULT ''
);
CREATE INDEX sale_payments_sale ON sale_payments (sale_id);

-- Bills so far: one part each, in the method they were paid by.
CREATE FUNCTION pg_temp.method_of(m text) RETURNS int LANGUAGE sql AS $$
  SELECT CASE WHEN m = 'Cash' THEN (SELECT id FROM payment_methods WHERE kind = 'cash')
    ELSE (SELECT p.id FROM payment_methods p JOIN ledger_accounts a ON a.id = p.account_id WHERE a.pay_method = m) END
$$;
INSERT INTO sale_payments (sale_id, method_id, amount)
  SELECT id, pg_temp.method_of(payment_method), total - credit - on_credit - points_paid FROM sales
  WHERE total - credit - on_credit - points_paid > 0 AND pg_temp.method_of(payment_method) IS NOT NULL ORDER BY id;
UPDATE returns SET refund_method_id = pg_temp.method_of(refund_method);
