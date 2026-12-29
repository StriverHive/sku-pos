-- Labels (Setup → Features): price stickers, shelf labels, hang tags and carton labels, printed from the system's own price.

-- The printed price (MRP) where the law asks for it, per selling unit; the name in a second language; net content for price per kg / litre.
ALTER TABLE variant_units ADD COLUMN IF NOT EXISTS mrp NUMERIC(12,2) CHECK (mrp >= 0);
ALTER TABLE products ADD COLUMN IF NOT EXISTS label_name VARCHAR(150) NOT NULL DEFAULT '';
ALTER TABLE variants ADD COLUMN IF NOT EXISTS net_qty NUMERIC(12,3) CHECK (net_qty > 0);        -- e.g. 500 (g), 1.5 (L)
ALTER TABLE variants ADD COLUMN IF NOT EXISTS net_unit_id BIGINT REFERENCES units (id);

-- When a selling unit was added: units older than this migration have none, so they are never "new, no label yet".
ALTER TABLE variant_units ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;
ALTER TABLE variant_units ALTER COLUMN created_at SET DEFAULT now();

-- Every label printed (copies = 0: marked done without printing). The price printed is kept, so a later price change
-- or offer shows up in Inventory → Labels to print.
CREATE TABLE IF NOT EXISTS label_prints (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_unit_id BIGINT NOT NULL REFERENCES variant_units (id),
  kind            VARCHAR(10) NOT NULL CHECK (kind IN ('sticker', 'shelf', 'tag', 'carton')),
  copies          INT NOT NULL CHECK (copies >= 0),
  price           NUMERIC(12,2) NOT NULL,      -- the price on the label (offer price while an offer runs)
  normal_price    NUMERIC(12,2) NOT NULL,
  barcode         VARCHAR(50) NOT NULL,
  batch_id        BIGINT REFERENCES batches (id),
  reason          VARCHAR(20) NOT NULL DEFAULT 'asked',
  printed_by      VARCHAR(60) NOT NULL DEFAULT '',
  printed_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS label_prints_unit ON label_prints (variant_unit_id, printed_at DESC);
CREATE INDEX IF NOT EXISTS label_prints_at ON label_prints (printed_at);

-- Labels are on from the start: every shop needs them. Deliveries before today are not "to print".
ALTER TABLE shop_settings ADD COLUMN IF NOT EXISTS labels_since TIMESTAMPTZ NOT NULL DEFAULT now();
UPDATE shop_settings SET features = features || '{"labels": true}' WHERE NOT features ? 'labels';
