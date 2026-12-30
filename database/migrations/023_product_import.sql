-- Product import from a spreadsheet (Stock → Products → Import). One row per import run: what it did and what it skipped.
CREATE TABLE IF NOT EXISTS product_imports (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  imp_no      VARCHAR(20) NOT NULL UNIQUE,
  file_name   VARCHAR(200) NOT NULL DEFAULT '',
  mode        VARCHAR(10) NOT NULL CHECK (mode IN ('new', 'update')),
  added       INT NOT NULL DEFAULT 0,
  updated     INT NOT NULL DEFAULT 0,
  skipped     INT NOT NULL DEFAULT 0,
  problems    JSONB NOT NULL DEFAULT '[]',     -- [{ row, text }] rows that were not imported, and why
  stock_docs  TEXT[] NOT NULL DEFAULT '{}',    -- opening stock adjustments made (ADJ numbers)
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

UPDATE shop_settings SET features = features || '{"product_import": true}' WHERE NOT features ? 'product_import';
