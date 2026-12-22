-- Product structure: the 8 tables
CREATE TABLE categories (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  parent_id    BIGINT,
  level        SMALLINT NOT NULL CHECK (level >= 1),
  parent_level SMALLINT GENERATED ALWAYS AS (level - 1) STORED,
  name         VARCHAR(100) NOT NULL,
  code         VARCHAR(10)  NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]+$'),
  CHECK ((level = 1) = (parent_id IS NULL)),
  UNIQUE (id, level),
  UNIQUE NULLS NOT DISTINCT (parent_id, name),
  FOREIGN KEY (parent_id, parent_level) REFERENCES categories (id, level)
);

CREATE TABLE products (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  category_id BIGINT NOT NULL REFERENCES categories (id),
  name        VARCHAR(150) NOT NULL,
  model_code  VARCHAR(20)  NOT NULL CHECK (model_code ~ '^[A-Z0-9]+$'),
  description TEXT NOT NULL DEFAULT '',
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  track_batch BOOLEAN NOT NULL DEFAULT FALSE,               -- batch & expiry tracking (food, drinks, medicine)
  expiry_warn_days INTEGER NOT NULL DEFAULT 30 CHECK (expiry_warn_days BETWEEN 1 AND 365),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (category_id, model_code)
);

CREATE TABLE attributes (
  id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name     VARCHAR(50) NOT NULL UNIQUE,
  position SMALLINT    NOT NULL UNIQUE CHECK (position > 0)
);

CREATE TABLE attribute_values (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  attribute_id BIGINT NOT NULL REFERENCES attributes (id),
  value        VARCHAR(50) NOT NULL,
  code         VARCHAR(10) NOT NULL CHECK (code ~ '^[A-Z0-9]+$'),
  UNIQUE (attribute_id, value),
  UNIQUE (attribute_id, code),
  UNIQUE (id, attribute_id)
);

-- Stock and cost are always counted in the smallest unit (one bottle, one pair).
CREATE TABLE variants (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id     BIGINT NOT NULL REFERENCES products (id),
  sku            VARCHAR(60) NOT NULL UNIQUE CHECK (sku ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$'),
  cost_price     NUMERIC(14,4) NOT NULL CHECK (cost_price >= 0),  -- weighted average cost of one smallest unit
  stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
  reorder_level  INTEGER NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE variant_values (
  variant_id         BIGINT NOT NULL REFERENCES variants (id),
  attribute_id       BIGINT NOT NULL,
  attribute_value_id BIGINT NOT NULL,
  PRIMARY KEY (variant_id, attribute_id),
  FOREIGN KEY (attribute_value_id, attribute_id) REFERENCES attribute_values (id, attribute_id)
);

CREATE TABLE units (
  id   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name VARCHAR(30) NOT NULL UNIQUE,
  code VARCHAR(10) NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]+$')
);

-- How a variant is sold: quantity = how many smallest units one of these holds.
CREATE TABLE variant_units (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_id    BIGINT NOT NULL REFERENCES variants (id),
  unit_id       BIGINT NOT NULL REFERENCES units (id),
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  selling_price NUMERIC(12,2) NOT NULL CHECK (selling_price >= 0),
  barcode       VARCHAR(50) UNIQUE,
  UNIQUE (variant_id, unit_id)
);
CREATE UNIQUE INDEX variant_units_one_base ON variant_units (variant_id) WHERE quantity = 1;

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

CREATE TABLE suppliers (
  id      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name    VARCHAR(100) NOT NULL UNIQUE,
  phone   VARCHAR(30) NOT NULL DEFAULT '',
  address VARCHAR(200) NOT NULL DEFAULT ''
);

-- History: what was received and what was sold
-- Document numbers like GRN-2026-00001: one counter per prefix per year.
CREATE TABLE doc_counters (
  prefix VARCHAR(5) NOT NULL,
  year   SMALLINT   NOT NULL,
  last   INTEGER    NOT NULL,
  PRIMARY KEY (prefix, year)
);

-- The usual supplier of a product: "Create PO from low stock" orders from them.
ALTER TABLE products ADD COLUMN supplier_id BIGINT REFERENCES suppliers (id);

-- What the shop asked a supplier to send. It never changes stock; only goods receipts do.
CREATE TABLE purchase_orders (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  po_no         VARCHAR(20) NOT NULL UNIQUE,
  supplier_id   BIGINT REFERENCES suppliers (id),
  status        VARCHAR(10) NOT NULL DEFAULT 'draft'
                CHECK (status IN ('draft', 'sent', 'partial', 'received', 'closed', 'cancelled')),
  is_quick      BOOLEAN NOT NULL DEFAULT FALSE,  -- made by Quick purchase: ordered and received at once
  expected_date DATE,
  note          VARCHAR(300) NOT NULL DEFAULT '',
  close_reason  VARCHAR(200) NOT NULL DEFAULT '',
  prepared_by   VARCHAR(60) NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at       TIMESTAMPTZ,
  closed_at     TIMESTAMPTZ,
  CHECK (is_quick OR supplier_id IS NOT NULL)
);

-- quantity, received and rejected are counted in this line's unit (e.g. cartons).
CREATE TABLE purchase_order_lines (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  po_id           BIGINT NOT NULL REFERENCES purchase_orders (id),
  variant_unit_id BIGINT NOT NULL REFERENCES variant_units (id),
  variant_id      BIGINT NOT NULL REFERENCES variants (id),
  quantity        INTEGER NOT NULL CHECK (quantity > 0),
  unit_price      NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  received_qty    INTEGER NOT NULL DEFAULT 0 CHECK (received_qty >= 0),  -- accepted into stock so far
  rejected_qty    INTEGER NOT NULL DEFAULT 0 CHECK (rejected_qty >= 0),  -- arrived damaged / wrong, sent back
  UNIQUE (po_id, variant_unit_id)
);

-- Goods receipt (GRN): what actually arrived on one delivery.
CREATE TABLE receipts (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  grn_no      VARCHAR(20) NOT NULL UNIQUE,
  po_id       BIGINT REFERENCES purchase_orders (id),
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  supplier_id BIGINT REFERENCES suppliers (id),
  bill_no    VARCHAR(50),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at  TIMESTAMPTZ
);

CREATE TABLE receipt_lines (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  receipt_id      BIGINT NOT NULL REFERENCES receipts (id),
  variant_unit_id BIGINT NOT NULL REFERENCES variant_units (id),
  variant_id      BIGINT NOT NULL REFERENCES variants (id),
  po_line_id      BIGINT REFERENCES purchase_order_lines (id),
  quantity        INTEGER NOT NULL CHECK (quantity >= 0),        -- accepted, in this line's unit
  base_quantity   INTEGER NOT NULL CHECK (base_quantity >= 0),   -- accepted, in smallest units
  rejected_qty    INTEGER NOT NULL DEFAULT 0 CHECK (rejected_qty >= 0),
  reject_reason   VARCHAR(100) NOT NULL DEFAULT '',
  unit_cost       NUMERIC(12,2) CHECK (unit_cost >= 0),
  CHECK (quantity + rejected_qty > 0)
);

CREATE TABLE sales (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_no     VARCHAR(20) NOT NULL UNIQUE,
  prepared_by    VARCHAR(60) NOT NULL DEFAULT '',
  subtotal       NUMERIC(12,2) NOT NULL CHECK (subtotal >= 0),
  discount       NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  vat            NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (vat >= 0),
  total          NUMERIC(12,2) NOT NULL CHECK (total >= 0),
  credit         NUMERIC(12,2) NOT NULL DEFAULT 0,  -- part of the total paid with returned goods (exchanges)
  payment_method VARCHAR(10) NOT NULL CHECK (payment_method IN ('Cash', 'Card', 'Mobile')),
  cash_received  NUMERIC(12,2),
  change_due     NUMERIC(12,2),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at      TIMESTAMPTZ,
  CHECK (credit BETWEEN 0 AND total)
);

CREATE TABLE sale_lines (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sale_id         BIGINT NOT NULL REFERENCES sales (id),
  variant_unit_id BIGINT NOT NULL REFERENCES variant_units (id),
  variant_id      BIGINT NOT NULL REFERENCES variants (id),
  quantity        INTEGER NOT NULL CHECK (quantity > 0),
  base_quantity   INTEGER NOT NULL CHECK (base_quantity > 0),
  unit_price      NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  line_total      NUMERIC(12,2) NOT NULL CHECK (line_total >= 0),
  cost_price      NUMERIC(14,4) NOT NULL CHECK (cost_price >= 0)  -- average cost per smallest unit at the time of sale
);

-- Goods brought back. amount = what the customer paid for them; it is refunded,
-- or used as credit on the exchange sale (refund_amount = whatever is left over).
CREATE TABLE returns (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  return_no        VARCHAR(20) NOT NULL UNIQUE,
  prepared_by      VARCHAR(60) NOT NULL DEFAULT '',
  sale_id          BIGINT NOT NULL REFERENCES sales (id),
  exchange_sale_id BIGINT UNIQUE REFERENCES sales (id),
  amount           NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  refund_amount    NUMERIC(12,2) NOT NULL CHECK (refund_amount BETWEEN 0 AND amount),
  refund_method    VARCHAR(10) NOT NULL CHECK (refund_method IN ('Cash', 'Card', 'Mobile')),
  reason           VARCHAR(200) NOT NULL DEFAULT '',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE return_lines (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  return_id     BIGINT NOT NULL REFERENCES returns (id),
  sale_line_id  BIGINT NOT NULL REFERENCES sale_lines (id),
  variant_id    BIGINT NOT NULL REFERENCES variants (id),
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  base_quantity INTEGER NOT NULL CHECK (base_quantity > 0),
  amount        NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  restock       BOOLEAN NOT NULL DEFAULT TRUE  -- false = damaged, thrown away instead of going back on the shelf
);

-- Shelf count corrections: theft, breakage, counting mistakes, found stock.
CREATE TABLE adjustments (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  adj_no      VARCHAR(20) NOT NULL UNIQUE,
  reason      VARCHAR(30) NOT NULL,
  note        VARCHAR(200) NOT NULL DEFAULT '',
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE adjustment_lines (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  adjustment_id BIGINT NOT NULL REFERENCES adjustments (id),
  variant_id    BIGINT NOT NULL REFERENCES variants (id),
  before_qty    INTEGER NOT NULL,
  change        INTEGER NOT NULL CHECK (change <> 0)
);

-- Stock history: one row for every change to stock. variants.stock_quantity is always the
-- balance_after of the variant's latest row. Rows are never changed or deleted.
CREATE TABLE stock_movements (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_id     BIGINT NOT NULL REFERENCES variants (id),
  change         INTEGER NOT NULL CHECK (change <> 0),          -- + in, − out, in smallest units
  balance_after  INTEGER NOT NULL CHECK (balance_after >= 0),
  reason         VARCHAR(20) NOT NULL CHECK (reason IN ('receipt', 'receipt_void', 'sale', 'sale_void', 'return', 'adjustment', 'supplier_return', 'supplier_return_void')),
  doc_type       VARCHAR(20) NOT NULL,
  doc_id         BIGINT NOT NULL,
  doc_no         VARCHAR(20) NOT NULL,
  unit_cost      NUMERIC(14,4) NOT NULL,                        -- cost of each unit moved
  avg_cost_after NUMERIC(14,4) NOT NULL,
  prepared_by    VARCHAR(60) NOT NULL DEFAULT '',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ON stock_movements (variant_id, id);
CREATE INDEX ON stock_movements (doc_type, doc_id);

CREATE FUNCTION stock_history_is_permanent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Stock history cannot be changed or deleted; post a correcting document instead';
END $$;
CREATE TRIGGER stock_movements_permanent BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION stock_history_is_permanent();

CREATE INDEX ON categories (parent_id);
CREATE INDEX ON returns (sale_id);
CREATE INDEX ON purchase_order_lines (po_id);
CREATE INDEX ON purchase_orders (status);
CREATE INDEX ON receipts (po_id);
CREATE INDEX ON return_lines (sale_line_id);
CREATE INDEX ON products (category_id);
CREATE INDEX ON variants (product_id);
CREATE INDEX ON variant_values (attribute_value_id);
CREATE INDEX ON receipt_lines (receipt_id);
CREATE INDEX ON sale_lines (sale_id);
CREATE INDEX ON sales (created_at);

-- ---------- Phase 3: money with suppliers ----------
-- A supplier's bill (their invoice). It covers one or more goods receipts from that supplier,
-- each receipt billed once. Three-way check: ordered price (PO) × received qty (GRN) vs billed amount.
CREATE TABLE supplier_bills (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bill_no      VARCHAR(20) NOT NULL UNIQUE,                 -- ours: BILL-2026-00001
  supplier_id  BIGINT NOT NULL REFERENCES suppliers (id),
  supplier_ref VARCHAR(50) NOT NULL DEFAULT '',             -- the number printed on their invoice
  bill_date    DATE NOT NULL,
  due_date     DATE NOT NULL,
  amount       NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  expected     NUMERIC(12,2) NOT NULL,                      -- value of the receipts at order prices
  note         VARCHAR(300) NOT NULL DEFAULT '',
  prepared_by  VARCHAR(60) NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at    TIMESTAMPTZ,
  CHECK (due_date >= bill_date)
);
ALTER TABLE receipts ADD COLUMN supplier_bill_id BIGINT REFERENCES supplier_bills (id);

-- Money paid to a supplier. Paid against the oldest unpaid bills first; paid before any bill it is an advance.
CREATE TABLE supplier_payments (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pay_no      VARCHAR(20) NOT NULL UNIQUE,                  -- PAY-2026-00001
  supplier_id BIGINT NOT NULL REFERENCES suppliers (id),
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  method      VARCHAR(10) NOT NULL CHECK (method IN ('cash', 'bank', 'mobile', 'cheque')),
  reference   VARCHAR(60) NOT NULL DEFAULT '',              -- cheque no., bKash transaction id …
  note        VARCHAR(200) NOT NULL DEFAULT '',
  po_id       BIGINT REFERENCES purchase_orders (id),        -- optional: advance paid for this order
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at   TIMESTAMPTZ
);

-- Cash a supplier gives back when they hold our money (advance or credit from returns).
CREATE TABLE supplier_refunds (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rf_no       VARCHAR(20) NOT NULL UNIQUE,                  -- RF-2026-00001
  supplier_id BIGINT NOT NULL REFERENCES suppliers (id),
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  method      VARCHAR(10) NOT NULL CHECK (method IN ('cash', 'bank', 'mobile', 'cheque')),
  reference   VARCHAR(60) NOT NULL DEFAULT '',
  note        VARCHAR(200) NOT NULL DEFAULT '',
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at   TIMESTAMPTZ
);
CREATE INDEX ON supplier_refunds (supplier_id);

-- Return to supplier: goods already in stock sent back. The debit note lowers what we owe them.
CREATE TABLE supplier_returns (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dn_no       VARCHAR(20) NOT NULL UNIQUE,                  -- DN-2026-00001
  supplier_id BIGINT NOT NULL REFERENCES suppliers (id),
  reason      VARCHAR(100) NOT NULL,
  note        VARCHAR(200) NOT NULL DEFAULT '',
  amount      NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at   TIMESTAMPTZ,                                  -- cancelled: goods back in stock, credit removed
  void_reason VARCHAR(100) NOT NULL DEFAULT ''
);

CREATE TABLE supplier_return_lines (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  return_id       BIGINT NOT NULL REFERENCES supplier_returns (id),
  variant_unit_id BIGINT NOT NULL REFERENCES variant_units (id),
  variant_id      BIGINT NOT NULL REFERENCES variants (id),
  quantity        INTEGER NOT NULL CHECK (quantity > 0),      -- in this line's unit
  base_quantity   INTEGER NOT NULL CHECK (base_quantity > 0),
  unit_price      NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0)  -- credit per unit, from the supplier
);

CREATE INDEX ON supplier_bills (supplier_id);
CREATE INDEX ON supplier_payments (supplier_id);
CREATE INDEX ON supplier_returns (supplier_id);
CREATE INDEX ON receipts (supplier_bill_id);

-- ---------- Phase 4: batches and expiry ----------
-- Stock of a tracked product split by batch. For a tracked variant the batch quantities always add up to
-- variants.stock_quantity. Sales take the batch that expires first (FEFO); equal dates → the one that came first.
-- expiry_date NULL = "expiry unknown": stock that was on the shelf before tracking was switched on.
CREATE TABLE batches (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_id  BIGINT NOT NULL REFERENCES variants (id),
  batch_no    VARCHAR(40) NOT NULL,
  expiry_date DATE,
  quantity    INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),   -- in smallest units
  unit_cost   NUMERIC(14,4) NOT NULL DEFAULT 0,                   -- purchase cost per smallest unit (for reports)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (variant_id, batch_no)
);
CREATE INDEX ON batches (variant_id, expiry_date) WHERE quantity > 0;

-- Every stock history row of a tracked product names its batch.
ALTER TABLE stock_movements ADD COLUMN batch_id BIGINT REFERENCES batches (id);
CREATE INDEX ON stock_movements (batch_id);
ALTER TABLE adjustment_lines ADD COLUMN batch_id BIGINT REFERENCES batches (id);

-- Which batches each sale line was taken from, so a return goes back into the right batch.
CREATE TABLE sale_line_batches (
  sale_line_id BIGINT NOT NULL REFERENCES sale_lines (id),
  batch_id     BIGINT NOT NULL REFERENCES batches (id),
  quantity     INTEGER NOT NULL CHECK (quantity > 0),             -- smallest units
  returned     INTEGER NOT NULL DEFAULT 0 CHECK (returned >= 0 AND returned <= quantity),
  PRIMARY KEY (sale_line_id, batch_id)
);

-- Every selling-price change: who, when, from what to what, and why.
CREATE TABLE price_changes (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_unit_id BIGINT NOT NULL REFERENCES variant_units (id),
  old_price       NUMERIC(12,2) NOT NULL,
  new_price       NUMERIC(12,2) NOT NULL,
  reason          VARCHAR(100) NOT NULL DEFAULT '',
  prepared_by     VARCHAR(60) NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ON price_changes (variant_unit_id);
