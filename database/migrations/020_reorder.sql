-- Re-order suggestions (Setup → Features) and the automation engine (Setup → Automations).

-- A supplier's ordering terms: days from order to delivery, the weekdays you order (0 = Sunday … 6), the smallest order.
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS lead_days INT CHECK (lead_days BETWEEN 0 AND 120);   -- NULL = the default in Setup
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS order_days INT[];                                      -- NULL = any day
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS min_order NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (min_order >= 0);

-- How an item is re-ordered: from its sales (auto), between a fixed min (reorder_level) and max, or never.
ALTER TABLE variants ADD COLUMN IF NOT EXISTS reorder_mode VARCHAR(6) NOT NULL DEFAULT 'auto' CHECK (reorder_mode IN ('auto', 'minmax', 'off'));
ALTER TABLE variants ADD COLUMN IF NOT EXISTS max_level INT CHECK (max_level >= 0);

-- "Expect more sales" on a category (Eid, Ramadan, winter): +pct until a date. Sub-categories follow.
ALTER TABLE categories ADD COLUMN IF NOT EXISTS boost_pct INT NOT NULL DEFAULT 0 CHECK (boost_pct BETWEEN -90 AND 500);
ALTER TABLE categories ADD COLUMN IF NOT EXISTS boost_until DATE;

-- An item left out of the suggestions until a date, and why.
CREATE TABLE IF NOT EXISTS reorder_skips (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_id   BIGINT NOT NULL REFERENCES variants (id),
  warehouse_id INTEGER REFERENCES warehouses (id),      -- NULL = every store
  until        DATE NOT NULL,
  reason       VARCHAR(150) NOT NULL DEFAULT '',
  skipped_by   VARCHAR(60) NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS reorder_skips_variant ON reorder_skips (variant_id) WHERE removed_at IS NULL;

-- What was suggested, kept on the order line (Reports → Suggested vs ordered); which store an order is for; which rule made it.
ALTER TABLE purchase_order_lines ADD COLUMN IF NOT EXISTS suggested_qty INT CHECK (suggested_qty >= 0);
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS warehouse_id INTEGER REFERENCES warehouses (id);

-- Automations: "when → check → do" rules the server runs by itself. Every run is recorded.
CREATE TABLE IF NOT EXISTS automations (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job         VARCHAR(30) NOT NULL CHECK (job IN ('reorder')),
  name        VARCHAR(80) NOT NULL,
  is_on       BOOLEAN NOT NULL DEFAULT FALSE,
  run_when    VARCHAR(12) NOT NULL CHECK (run_when IN ('daily', 'order_days', 'running_out')),
  at_time     TIME NOT NULL DEFAULT '07:00',
  filter      JSONB NOT NULL DEFAULT '{}',              -- supplier_ids, category_ids, warehouse_id, only_urgent
  action      VARCHAR(10) NOT NULL CHECK (action IN ('tell', 'draft')),   -- 'send' comes with email / WhatsApp / SMS
  fails       INT NOT NULL DEFAULT 0,
  last_run_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS automation_runs (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  automation_id BIGINT NOT NULL REFERENCES automations (id),
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  ok            BOOLEAN NOT NULL,
  dry           BOOLEAN NOT NULL DEFAULT FALSE,        -- "Try it": shows what it would do, does nothing
  summary       VARCHAR(300) NOT NULL,
  detail        JSONB NOT NULL DEFAULT '{}',
  run_by        VARCHAR(60) NOT NULL DEFAULT 'automatic'
);
CREATE INDEX IF NOT EXISTS automation_runs_rule ON automation_runs (automation_id, id DESC);
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS automation_id BIGINT REFERENCES automations (id);

-- Ready-made rules, all off: turn on the ones you want in Setup → Automations.
INSERT INTO automations (job, name, run_when, at_time, action)
SELECT * FROM (VALUES ('reorder', 'Morning order list', 'order_days', '07:00'::time, 'draft'),
  ('reorder', 'Running-out alert', 'running_out', '07:00'::time, 'tell')) v(job, name, run_when, at_time, action)
WHERE NOT EXISTS (SELECT 1 FROM automations);

UPDATE shop_settings SET features = features || '{"reorder": true}' WHERE NOT features ? 'reorder';
