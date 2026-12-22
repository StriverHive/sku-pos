-- Offers engine tables. Run on every start after the customer schema (safe to run again).

-- ---------- customer groups and personal discounts ----------
CREATE TABLE IF NOT EXISTS customer_groups (
  id   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name VARCHAR(40) NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS customer_group_members (
  customer_id BIGINT NOT NULL REFERENCES customers (id),
  group_id    BIGINT NOT NULL REFERENCES customer_groups (id) ON DELETE CASCADE,
  PRIMARY KEY (customer_id, group_id)
);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS personal_pct NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (personal_pct BETWEEN 0 AND 100);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS personal_depts BIGINT[];                       -- NULL = every department
ALTER TABLE customers ADD COLUMN IF NOT EXISTS personal_cap NUMERIC(12,2) NOT NULL DEFAULT 0; -- most Tk off per month; 0 = no cap

-- ---------- offers ----------
CREATE TABLE IF NOT EXISTS offers (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          VARCHAR(80) NOT NULL,
  -- item offers: pct (% off), amount (Tk off each piece), price (special price each piece), bxgy (buy X get Y at value% off)
  -- bill offers: bill (value is % when bill_pct, else Tk), optionally needing a promo code
  kind          VARCHAR(10) NOT NULL CHECK (kind IN ('pct', 'amount', 'price', 'bxgy', 'bill')),
  value         NUMERIC(12,2) NOT NULL CHECK (value >= 0),
  bill_pct      BOOLEAN NOT NULL DEFAULT FALSE,
  buy_qty       INT NOT NULL DEFAULT 0,
  get_qty       INT NOT NULL DEFAULT 0,
  min_bill      NUMERIC(12,2) NOT NULL DEFAULT 0,
  max_off       NUMERIC(12,2) NOT NULL DEFAULT 0,      -- 0 = no maximum
  all_items     BOOLEAN NOT NULL DEFAULT TRUE,         -- false: only offer_targets
  audience      VARCHAR(10) NOT NULL DEFAULT 'everyone' CHECK (audience IN ('everyone', 'members', 'groups', 'customers')),
  starts_on     DATE NOT NULL,
  ends_on       DATE NOT NULL,
  days          INT[],                                  -- 0 = Sunday … 6 = Saturday; NULL = every day
  time_from     TIME,
  time_to       TIME,
  per_bill      INT NOT NULL DEFAULT 0,                 -- most pieces discounted on one bill; 0 = no limit
  stock_limit   INT NOT NULL DEFAULT 0,                 -- most pieces in all; 0 = no limit
  code_mode     VARCHAR(10) NOT NULL DEFAULT 'none' CHECK (code_mode IN ('none', 'shared', 'personal')),
  code          VARCHAR(30) UNIQUE,                     -- shared code, stored upper case
  uses_limit    INT NOT NULL DEFAULT 0,                 -- most bills in all; 0 = no limit
  per_customer  INT NOT NULL DEFAULT 0,                 -- most bills per customer; 0 = no limit
  combine       BOOLEAN NOT NULL DEFAULT FALSE,         -- a code that adds to other offers instead of competing with them
  stopped_at    TIMESTAMPTZ,
  prepared_by   VARCHAR(60) NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on)
);
CREATE TABLE IF NOT EXISTS offer_targets (
  offer_id BIGINT NOT NULL REFERENCES offers (id) ON DELETE CASCADE,
  kind     VARCHAR(10) NOT NULL CHECK (kind IN ('product', 'variant', 'category', 'department')),
  ref_id   BIGINT NOT NULL,
  PRIMARY KEY (offer_id, kind, ref_id)
);
CREATE TABLE IF NOT EXISTS offer_audience (
  offer_id BIGINT NOT NULL REFERENCES offers (id) ON DELETE CASCADE,
  kind     VARCHAR(10) NOT NULL CHECK (kind IN ('group', 'customer')),
  ref_id   BIGINT NOT NULL,
  PRIMARY KEY (offer_id, kind, ref_id)
);
-- Personal promo codes: one customer, one use, until the end date.
CREATE TABLE IF NOT EXISTS offer_codes (
  code        VARCHAR(30) PRIMARY KEY,
  offer_id    BIGINT NOT NULL REFERENCES offers (id),
  customer_id BIGINT NOT NULL REFERENCES customers (id),
  expires_on  DATE NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- What each bill got: one row per offer (offer_id NULL = personal discount). A cancelled bill gives its uses back.
CREATE TABLE IF NOT EXISTS sale_offers (
  sale_id     BIGINT NOT NULL REFERENCES sales (id),
  offer_id    BIGINT REFERENCES offers (id),
  label       VARCHAR(100) NOT NULL,
  code        VARCHAR(30),
  amount      NUMERIC(12,2) NOT NULL,
  pieces      INT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sale_offers_offer ON sale_offers (offer_id);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS offer_discount NUMERIC(12,2) NOT NULL DEFAULT 0; -- part of sales.discount that came from offers

-- Each line's share of the bill's discounts, so a return refunds what that item really cost the customer.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'sale_lines' AND column_name = 'discount') THEN
    ALTER TABLE sale_lines ADD COLUMN discount NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE sale_lines ADD COLUMN offer_label VARCHAR(100) NOT NULL DEFAULT '';
    -- Old bills: spread the bill discount over the lines by value (what returns did until now).
    UPDATE sale_lines l SET discount = round(s.discount * l.line_total / s.subtotal, 2)
      FROM sales s WHERE s.id = l.sale_id AND s.discount > 0 AND s.subtotal > 0;
  END IF;
END $$;

ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS manual_with_offers BOOLEAN NOT NULL DEFAULT FALSE; -- cashier discount on top of an offer
