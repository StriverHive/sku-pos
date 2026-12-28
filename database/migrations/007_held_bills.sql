-- Hold bill: a cart put aside at one counter and finished at any counter of the same branch.
-- No stock or money moves; it is only a parked cart. Rows are kept as a record (who held, recalled, deleted).
CREATE TABLE held_bills (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  hold_no          VARCHAR(30) NOT NULL UNIQUE,                 -- H-M-2026-00007, printed as a barcode on the hold slip
  label            VARCHAR(60) NOT NULL DEFAULT '',
  branch_id        INT NOT NULL REFERENCES branches(id),
  till_id          INT NOT NULL REFERENCES tills(id),
  customer_id      BIGINT REFERENCES customers(id),
  lines            JSONB NOT NULL,                              -- [{variant_unit_id, quantity}]
  discount         NUMERIC(12,2) NOT NULL DEFAULT 0,
  promo_code       VARCHAR(40) NOT NULL DEFAULT '',
  items            INT NOT NULL,
  total            NUMERIC(12,2) NOT NULL,                      -- as shown when held; prices are worked out again on recall
  held_by          VARCHAR(60) NOT NULL DEFAULT '',
  held_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  recalled_at      TIMESTAMPTZ,
  recalled_by      VARCHAR(60),
  recalled_till_id INT REFERENCES tills(id),
  deleted_at       TIMESTAMPTZ,
  deleted_by       VARCHAR(60),
  delete_reason    VARCHAR(200) NOT NULL DEFAULT '',
  CHECK (recalled_at IS NULL OR deleted_at IS NULL)
);
CREATE INDEX held_bills_open ON held_bills (branch_id) WHERE recalled_at IS NULL AND deleted_at IS NULL;

ALTER TABLE shop_settings
  ADD COLUMN hold_enabled  BOOLEAN  NOT NULL DEFAULT TRUE,
  ADD COLUMN hold_limit    SMALLINT NOT NULL DEFAULT 20 CHECK (hold_limit BETWEEN 1 AND 100),  -- open holds per branch
  ADD COLUMN hold_hours    SMALLINT CHECK (hold_hours BETWEEN 1 AND 72),                      -- NULL = until the end of the day
  ADD COLUMN hold_recall   VARCHAR(6) NOT NULL DEFAULT 'branch' CHECK (hold_recall IN ('till', 'branch')),
  ADD COLUMN hold_slip     BOOLEAN  NOT NULL DEFAULT TRUE,
  ADD COLUMN hold_on_close VARCHAR(6) NOT NULL DEFAULT 'ask' CHECK (hold_on_close IN ('ask', 'delete'));
