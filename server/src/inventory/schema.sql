-- Inventory engine: every stock movement, adjustments, batches with expiry, and price history.
-- Base tables for a new shop; runs once, in engine order (see migrate.ts).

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
