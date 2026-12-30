-- Offline till: bills made on a counter while it could not reach the server, sent when it is back.
-- Each bill carries its own id (made on the counter), so sending it twice never makes two sales.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS bill_id UUID UNIQUE;               -- the counter's id for this bill (online or offline)
ALTER TABLE sales ADD COLUMN IF NOT EXISTS offline BOOLEAN NOT NULL DEFAULT false;

-- Numbers handed to a counter in advance, to use offline (M1AB-F-00001 …). Numbers given but never received show as missing.
CREATE TABLE IF NOT EXISTS offline_blocks (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  till_id    INTEGER NOT NULL REFERENCES tills (id),
  device     VARCHAR(4) NOT NULL,
  prefix     VARCHAR(20) NOT NULL,
  first_no   INTEGER NOT NULL,
  last_no    INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS offline_blocks_prefix ON offline_blocks (prefix, last_no);

-- Every offline bill that reached the server: accepted (became a sale) or a problem for the manager.
CREATE TABLE IF NOT EXISTS offline_bills (
  id          UUID PRIMARY KEY,
  till_id     INTEGER REFERENCES tills (id),
  bill_no     VARCHAR(30) NOT NULL,
  sold_at     TIMESTAMPTZ,
  total       NUMERIC(12,2),
  payload     JSONB NOT NULL,
  status      VARCHAR(10) NOT NULL CHECK (status IN ('accepted', 'problem', 'handled')),
  sale_id     BIGINT REFERENCES sales (id),
  problem     TEXT NOT NULL DEFAULT '',
  notes       JSONB NOT NULL DEFAULT '[]',
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  handled_by  VARCHAR(60) NOT NULL DEFAULT '',
  handled_at  TIMESTAMPTZ
);

-- Sold offline but the store had less: the bill stands, the missing pieces wait for a count or a delivery.
CREATE TABLE IF NOT EXISTS stock_shortfalls (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_id   BIGINT NOT NULL REFERENCES variants (id),
  warehouse_id INTEGER NOT NULL REFERENCES warehouses (id),
  quantity     INTEGER NOT NULL CHECK (quantity > 0),
  sale_id      BIGINT REFERENCES sales (id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at  TIMESTAMPTZ,
  resolved_by  VARCHAR(60) NOT NULL DEFAULT ''
);

-- When the server stopped hearing from a counter, and whether other counters were heard meanwhile.
ALTER TABLE tills ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
ALTER TABLE tills ADD COLUMN IF NOT EXISTS offline_waiting INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS till_silences (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  till_id     INTEGER NOT NULL REFERENCES tills (id),
  from_at     TIMESTAMPTZ NOT NULL,
  to_at       TIMESTAMPTZ NOT NULL,
  others_seen BOOLEAN NOT NULL DEFAULT false
);

UPDATE shop_settings SET features = features || '{"offline_till": true}' WHERE NOT features ? 'offline_till';
