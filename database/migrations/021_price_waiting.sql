-- New selling prices wait for the drawers to close (Setup → Features → New prices wait for drawer closing),
-- and cost changes at receiving are recorded (Setup → Features → Price check on cost rise).

-- A price change is 'waiting' until it starts, then 'done'; a waiting one replaced or cancelled is 'cancelled'.
ALTER TABLE price_changes
  ADD COLUMN status     VARCHAR(10) NOT NULL DEFAULT 'done' CHECK (status IN ('waiting', 'done', 'cancelled')),
  ADD COLUMN started_at TIMESTAMPTZ,
  ADD COLUMN started_by VARCHAR(20) NOT NULL DEFAULT 'now',   -- now | no_drawer | lower | drawer_close | delivery | start_now
  ADD COLUMN approved_by VARCHAR(60) NOT NULL DEFAULT '',
  ADD COLUMN ended_by   VARCHAR(60) NOT NULL DEFAULT '';      -- who cancelled it
UPDATE price_changes SET started_at = created_at WHERE started_at IS NULL;
CREATE UNIQUE INDEX one_waiting_price ON price_changes (variant_unit_id) WHERE status = 'waiting';

-- Every delivery whose cost differs from the item's cost, and what was done about the price.
CREATE TABLE cost_changes (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_id   BIGINT NOT NULL REFERENCES variants (id),
  old_cost     NUMERIC(12,4) NOT NULL,                       -- per base unit
  new_cost     NUMERIC(12,4) NOT NULL,
  doc          VARCHAR(40) NOT NULL DEFAULT '',
  action       VARCHAR(10) NOT NULL CHECK (action IN ('changed', 'kept', 'not_asked')),
  prepared_by  VARCHAR(60) NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ON cost_changes (created_at);

UPDATE shop_settings SET features = features || '{"price_check": true, "price_wait": true}' WHERE NOT features ? 'price_wait';
