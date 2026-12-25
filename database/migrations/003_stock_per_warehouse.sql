-- Foundation phase 2: stock per warehouse, transfers between warehouses, approvals.
-- All stock already on hand is placed in the first warehouse (Main store).

-- "On the way": a hidden system warehouse that holds stock between sending and receiving a transfer,
-- so goods on the road still count in the company's stock and value.
ALTER TABLE warehouses ADD COLUMN is_system BOOLEAN NOT NULL DEFAULT FALSE;
INSERT INTO warehouses (branch_id, code, name, is_active, is_system) VALUES (NULL, 'ROAD', 'On the way', FALSE, TRUE);

-- How much of each item is in each warehouse. variants.stock_quantity stays the company total.
CREATE TABLE stock_levels (
  variant_id   BIGINT NOT NULL REFERENCES variants (id),
  warehouse_id INTEGER NOT NULL REFERENCES warehouses (id),
  quantity     INTEGER NOT NULL CHECK (quantity >= 0),   -- smallest units
  PRIMARY KEY (variant_id, warehouse_id)
);
CREATE INDEX ON stock_levels (warehouse_id);
INSERT INTO stock_levels (variant_id, warehouse_id, quantity)
  SELECT v.id, (SELECT min(id) FROM warehouses WHERE NOT is_system), v.stock_quantity FROM variants v WHERE v.stock_quantity > 0;

-- A batch row lives in one warehouse; the same batch number can sit in several after a transfer.
ALTER TABLE batches ADD COLUMN warehouse_id INTEGER REFERENCES warehouses (id);
UPDATE batches SET warehouse_id = (SELECT min(id) FROM warehouses WHERE NOT is_system);
ALTER TABLE batches ALTER COLUMN warehouse_id SET NOT NULL;
ALTER TABLE batches DROP CONSTRAINT batches_variant_id_batch_no_key;
ALTER TABLE batches ADD CONSTRAINT batches_variant_warehouse_batch_no_key UNIQUE (variant_id, warehouse_id, batch_no);

-- Every stock movement says where it happened. History is permanent, so the trigger steps aside for this one fill-in.
ALTER TABLE stock_movements ADD COLUMN warehouse_id INTEGER REFERENCES warehouses (id);
ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_permanent;
UPDATE stock_movements SET warehouse_id = (SELECT min(id) FROM warehouses WHERE NOT is_system);
ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_permanent;
ALTER TABLE stock_movements ALTER COLUMN warehouse_id SET NOT NULL;
CREATE INDEX ON stock_movements (warehouse_id, id);
ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_reason_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_reason_check CHECK (reason IN ('receipt', 'receipt_void', 'sale', 'sale_void', 'return',
  'adjustment', 'supplier_return', 'supplier_return_void', 'transfer_out', 'transfer_in'));

-- Documents that move stock name their warehouse.
ALTER TABLE adjustments ADD COLUMN warehouse_id INTEGER REFERENCES warehouses (id);
ALTER TABLE receipts ADD COLUMN warehouse_id INTEGER REFERENCES warehouses (id);
ALTER TABLE supplier_returns ADD COLUMN warehouse_id INTEGER REFERENCES warehouses (id);
UPDATE adjustments SET warehouse_id = (SELECT min(id) FROM warehouses WHERE NOT is_system);
UPDATE receipts SET warehouse_id = (SELECT min(id) FROM warehouses WHERE NOT is_system);
UPDATE supplier_returns SET warehouse_id = (SELECT min(id) FROM warehouses WHERE NOT is_system);

-- Moving stock between warehouses: requested → sent (on the way) → received. No money changes hands inside one company.
CREATE TABLE stock_transfers (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trf_no       VARCHAR(20) NOT NULL UNIQUE,
  from_id      INTEGER NOT NULL REFERENCES warehouses (id),
  to_id        INTEGER NOT NULL REFERENCES warehouses (id),
  status       VARCHAR(10) NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'sent', 'received', 'cancelled')),
  priority     VARCHAR(10) NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'urgent')),
  needed_by    TIMESTAMPTZ,
  note         VARCHAR(200) NOT NULL DEFAULT '',
  requested_by VARCHAR(60) NOT NULL DEFAULT '',
  sent_by      VARCHAR(60) NOT NULL DEFAULT '',
  received_by  VARCHAR(60) NOT NULL DEFAULT '',
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at      TIMESTAMPTZ,
  received_at  TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  CHECK (from_id <> to_id)
);
CREATE INDEX ON stock_transfers (status);

CREATE TABLE stock_transfer_lines (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transfer_id  BIGINT NOT NULL REFERENCES stock_transfers (id),
  variant_id   BIGINT NOT NULL REFERENCES variants (id),
  quantity     INTEGER NOT NULL CHECK (quantity > 0),           -- asked for, smallest units
  sent_qty     INTEGER NOT NULL DEFAULT 0 CHECK (sent_qty >= 0),
  received_qty INTEGER NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  damaged_qty  INTEGER NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),  -- arrived broken: written off as an adjustment
  UNIQUE (transfer_id, variant_id),
  CHECK (received_qty + damaged_qty <= sent_qty)
);

-- Approvals given with the manager PIN: what, its value, who asked, who approved, why. Kept for good.
CREATE TABLE approvals (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  action      VARCHAR(30) NOT NULL,
  doc_type    VARCHAR(30) NOT NULL,
  doc_id      BIGINT NOT NULL,
  doc_no      VARCHAR(20) NOT NULL,
  value       NUMERIC(14,2) NOT NULL,
  requested_by VARCHAR(60) NOT NULL DEFAULT '',
  approved_by VARCHAR(100) NOT NULL,
  reason      VARCHAR(300) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE FUNCTION approvals_permanent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Approvals cannot be changed or deleted';
END $$;
CREATE TRIGGER approvals_permanent BEFORE UPDATE OR DELETE ON approvals FOR EACH ROW EXECUTE FUNCTION approvals_permanent();

-- Approval limits: empty = never asks, 0 = always asks, an amount = asks above it.
ALTER TABLE shop_settings
  ADD COLUMN approve_adjust_over   NUMERIC(12,2) CHECK (approve_adjust_over >= 0),
  ADD COLUMN approve_transfer_over NUMERIC(12,2) CHECK (approve_transfer_over >= 0);
