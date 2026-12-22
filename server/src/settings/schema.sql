-- Settings engine: the shop itself and document numbering.
-- Base tables for a new shop; runs once, in engine order (see migrate.ts).

-- Shop details printed on receipts (always one row)
CREATE TABLE shop_settings (
  id             SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  name           VARCHAR(100) NOT NULL DEFAULT 'My Shop',
  address        VARCHAR(200) NOT NULL DEFAULT '',
  phone          VARCHAR(30)  NOT NULL DEFAULT '',
  vat_percent    NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (vat_percent BETWEEN 0 AND 100),
  receipt_footer VARCHAR(200) NOT NULL DEFAULT 'Thank you for shopping with us!',
  -- What to do when a supplier delivers more than the purchase order asked for.
  over_receipt_rule      VARCHAR(5)   NOT NULL DEFAULT 'warn' CHECK (over_receipt_rule IN ('block', 'warn', 'limit')),
  over_receipt_limit_pct NUMERIC(5,2) NOT NULL DEFAULT 10 CHECK (over_receipt_limit_pct BETWEEN 0 AND 100),
  -- Selling a batch past its expiry date: block, or warn and let the cashier go ahead.
  expired_sale_rule VARCHAR(5) NOT NULL DEFAULT 'block' CHECK (expired_sale_rule IN ('block', 'warn')),
  -- Receiving goods whose new cost leaves less profit than this asks to update the selling price.
  min_margin_pct NUMERIC(5,2) NOT NULL DEFAULT 10 CHECK (min_margin_pct BETWEEN 0 AND 100)
);
INSERT INTO shop_settings DEFAULT VALUES;

-- History: what was received and what was sold
-- Document numbers like GRN-2026-00001: one counter per prefix per year.
CREATE TABLE doc_counters (
  prefix VARCHAR(5) NOT NULL,
  year   SMALLINT   NOT NULL,
  last   INTEGER    NOT NULL,
  PRIMARY KEY (prefix, year)
);
