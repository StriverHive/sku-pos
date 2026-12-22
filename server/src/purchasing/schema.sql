-- Purchasing engine: suppliers, purchase orders, goods received, supplier bills, payments and returns.
-- Base tables for a new shop; runs once, in engine order (see migrate.ts).

CREATE TABLE suppliers (
  id      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name    VARCHAR(100) NOT NULL UNIQUE,
  phone   VARCHAR(30) NOT NULL DEFAULT '',
  address VARCHAR(200) NOT NULL DEFAULT ''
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

CREATE INDEX ON purchase_order_lines (po_id);

CREATE INDEX ON purchase_orders (status);

CREATE INDEX ON receipts (po_id);

CREATE INDEX ON receipt_lines (receipt_id);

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
