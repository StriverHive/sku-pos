-- Customer engine tables. Run on every start after the accounting schema (safe to run again).

-- ---------- loyalty points ----------
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS points_on BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS points_spend NUMERIC(12,2) NOT NULL DEFAULT 150 CHECK (points_spend > 0); -- Tk spent for 1 point
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS point_value NUMERIC(8,2) NOT NULL DEFAULT 1 CHECK (point_value > 0);      -- Tk off for 1 point
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS points_min INT NOT NULL DEFAULT 100 CHECK (points_min >= 0);              -- fewest points used at once
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS points_months INT NOT NULL DEFAULT 12 CHECK (points_months BETWEEN 1 AND 120);
-- 1 = normal, 0.5 = half, 0 = no points in this department
ALTER TABLE departments ADD COLUMN IF NOT EXISTS points_rate NUMERIC(3,2) NOT NULL DEFAULT 1 CHECK (points_rate IN (0, 0.5, 1));

-- On each bill: points earned, points used and the taka they paid. A cancelled bill cancels both.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS points_earned INT NOT NULL DEFAULT 0 CHECK (points_earned >= 0);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS points_used INT NOT NULL DEFAULT 0 CHECK (points_used >= 0);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS points_paid NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (points_paid >= 0);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS point_value NUMERIC(8,2) NOT NULL DEFAULT 1;
-- A return takes back the points its items earned and gives back the points that paid for them.
ALTER TABLE returns ADD COLUMN IF NOT EXISTS points_taken INT NOT NULL DEFAULT 0 CHECK (points_taken >= 0);
ALTER TABLE returns ADD COLUMN IF NOT EXISTS points_back INT NOT NULL DEFAULT 0 CHECK (points_back >= 0);
ALTER TABLE returns ADD COLUMN IF NOT EXISTS points_back_paid NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (points_back_paid >= 0);
ALTER TABLE returns ADD COLUMN IF NOT EXISTS point_value NUMERIC(8,2) NOT NULL DEFAULT 1;

-- Points not used within the expiry time (oldest points are used first).
CREATE TABLE IF NOT EXISTS point_expiries (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id BIGINT NOT NULL REFERENCES customers (id),
  points      INT NOT NULL CHECK (points > 0),
  point_value NUMERIC(8,2) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- When the owner changes what a point is worth, the points customers already hold are re-valued in the books.
CREATE TABLE IF NOT EXISTS point_revalues (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  old_value  NUMERIC(8,2) NOT NULL,
  new_value  NUMERIC(8,2) NOT NULL,
  points     INT NOT NULL,
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO ledger_accounts (code, name, type, money_type, pay_method, is_category, system) VALUES
  ('2500', 'Points owed to customers', 'liability', NULL, NULL, FALSE, TRUE),
  ('5500', 'Loyalty points given', 'expense', NULL, NULL, FALSE, TRUE)
ON CONFLICT (code) DO NOTHING;

-- ---------- due reminders ----------
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS remind_gap_days INT NOT NULL DEFAULT 7 CHECK (remind_gap_days BETWEEN 1 AND 90);
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS remind_lang VARCHAR(2) NOT NULL DEFAULT 'bn' CHECK (remind_lang IN ('en', 'bn'));
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS pay_number VARCHAR(80) NOT NULL DEFAULT '';  -- e.g. "bKash 01700-112233", added to messages
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS remind_templates JSONB;                      -- owner's own wording; NULL = the built-in messages
-- Every reminder opened on WhatsApp: when, how much was owed, which message.
CREATE TABLE IF NOT EXISTS customer_reminders (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id BIGINT NOT NULL REFERENCES customers (id),
  owes        NUMERIC(12,2) NOT NULL,
  stage       VARCHAR(10) NOT NULL CHECK (stage IN ('soon', 'overdue', 'late')),
  channel     VARCHAR(10) NOT NULL DEFAULT 'whatsapp',
  message     TEXT NOT NULL,
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_reminders_customer ON customer_reminders (customer_id, created_at DESC);

-- ---------- kisti (installments) ----------
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS kisti_on BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS kisti_min_down_pct NUMERIC(5,2) NOT NULL DEFAULT 30 CHECK (kisti_min_down_pct BETWEEN 0 AND 100);
-- Plans the shop offers: months and service charge (% of the amount left after the down payment).
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS kisti_plans JSONB NOT NULL
  DEFAULT '[{"months":3,"charge":0},{"months":6,"charge":5},{"months":9,"charge":8},{"months":12,"charge":10}]';
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS kisti_guarantor_months INT NOT NULL DEFAULT 6 CHECK (kisti_guarantor_months >= 0); -- 0 = never
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS kisti_nid_required BOOLEAN NOT NULL DEFAULT TRUE;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'departments' AND column_name = 'kisti_allowed') THEN
    ALTER TABLE departments ADD COLUMN kisti_allowed BOOLEAN NOT NULL DEFAULT FALSE;
    UPDATE departments SET kisti_allowed = TRUE WHERE name ILIKE 'electronic%';  -- starting point: phones and gadgets
  END IF;
END $$;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS nid VARCHAR(30) NOT NULL DEFAULT '';
ALTER TABLE sales ADD COLUMN IF NOT EXISTS kisti_charge NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (kisti_charge >= 0); -- added to what the customer owes

CREATE TABLE IF NOT EXISTS kisti_plans (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  plan_no         VARCHAR(20) NOT NULL UNIQUE,
  sale_id         BIGINT NOT NULL UNIQUE REFERENCES sales (id),
  customer_id     BIGINT NOT NULL REFERENCES customers (id),
  down_payment    NUMERIC(12,2) NOT NULL,
  financed        NUMERIC(12,2) NOT NULL,   -- left after the down payment
  charge_pct      NUMERIC(5,2) NOT NULL,
  charge          NUMERIC(12,2) NOT NULL,
  months          INT NOT NULL CHECK (months > 0),
  guarantor_name  VARCHAR(100) NOT NULL DEFAULT '',
  guarantor_phone VARCHAR(30) NOT NULL DEFAULT '',
  imei            VARCHAR(40) NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS kisti_installments (
  plan_id  BIGINT NOT NULL REFERENCES kisti_plans (id),
  n        INT NOT NULL,
  due_date DATE NOT NULL,
  amount   NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (plan_id, n)
);

INSERT INTO ledger_accounts (code, name, type, money_type, pay_method, is_category, system) VALUES
  ('4600', 'Kisti service charge', 'income', NULL, NULL, FALSE, TRUE)
ON CONFLICT (code) DO NOTHING;
