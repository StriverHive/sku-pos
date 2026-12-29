-- Weighing scale (Setup → Features): items sold by weight, length or volume.
-- Stock stays in whole smallest units (g, mm, ml); a unit's size says how many of those it holds.

ALTER TABLE units ADD COLUMN IF NOT EXISTS measure VARCHAR(10) NOT NULL DEFAULT 'count'
  CHECK (measure IN ('count', 'weight', 'length', 'volume'));
ALTER TABLE units ADD COLUMN IF NOT EXISTS size NUMERIC(14,4) NOT NULL DEFAULT 1 CHECK (size > 0);

-- The common units; a shop's own (seer, maund, vori, gaj...) are added in Setup. Skipped where the name or code is taken.
INSERT INTO units (name, code, measure, size)
SELECT v.n, v.c, v.m, v.s FROM (VALUES
  ('Gram', 'G', 'weight', 1), ('Kilogram', 'KG', 'weight', 1000), ('Pound', 'LB', 'weight', 453.5924), ('Ounce', 'OZ', 'weight', 28.3495),
  ('Millimetre', 'MM', 'length', 1), ('Centimetre', 'CM', 'length', 10), ('Metre', 'M', 'length', 1000),
  ('Inch', 'IN', 'length', 25.4), ('Foot', 'FT', 'length', 304.8), ('Yard', 'YD', 'length', 914.4),
  ('Millilitre', 'ML', 'volume', 1), ('Litre', 'L', 'volume', 1000), ('Gallon', 'GAL', 'volume', 3785.4118)
) AS v(n, c, m, s)
WHERE NOT EXISTS (SELECT 1 FROM units u WHERE lower(u.name) = lower(v.n) OR u.code = v.c);

-- One smallest unit per measure: stock of that measure is kept in it.
CREATE UNIQUE INDEX IF NOT EXISTS units_one_base ON units (measure) WHERE size = 1 AND measure <> 'count';

-- A product sold by measure: its base unit is the measure's smallest unit and its price is per measure_unit (e.g. per kg).
ALTER TABLE products ADD COLUMN IF NOT EXISTS measure_unit_id BIGINT REFERENCES units (id);
ALTER TABLE products ADD COLUMN IF NOT EXISTS tare INT NOT NULL DEFAULT 0 CHECK (tare >= 0);            -- tray or bag, in smallest units
ALTER TABLE products ADD COLUMN IF NOT EXISTS min_qty INT NOT NULL DEFAULT 0 CHECK (min_qty >= 0);      -- smallest amount sold
ALTER TABLE products ADD COLUMN IF NOT EXISTS confirm_qty INT CHECK (confirm_qty > 0);                  -- above this, "are you sure?"
ALTER TABLE products ADD COLUMN IF NOT EXISTS quick_qty INT[] NOT NULL DEFAULT '{}';                    -- quick amount buttons
ALTER TABLE products ADD COLUMN IF NOT EXISTS shelf_hours INT CHECK (shelf_hours > 0);                  -- use-by on the label

-- The item code a scale sticker carries (PLU).
ALTER TABLE variants ADD COLUMN IF NOT EXISTS scale_code VARCHAR(6) CHECK (scale_code ~ '^[0-9]{1,6}$');
CREATE UNIQUE INDEX IF NOT EXISTS variants_scale_code ON variants ((ltrim(scale_code, '0'))) WHERE scale_code IS NOT NULL;

-- Stickers printed at the Weigh & label counter. Each one sells once.
CREATE TABLE IF NOT EXISTS scale_labels (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_id      BIGINT NOT NULL REFERENCES variants (id),
  variant_unit_id BIGINT NOT NULL REFERENCES variant_units (id),
  quantity        INT NOT NULL CHECK (quantity > 0),
  unit_price      NUMERIC(12,2) NOT NULL,
  amount          NUMERIC(12,2) NOT NULL,
  hand_written    BOOLEAN NOT NULL DEFAULT FALSE,
  branch_id       BIGINT REFERENCES branches (id),
  printed_by      VARCHAR(60) NOT NULL DEFAULT '',
  printed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ,
  sale_id         BIGINT REFERENCES sales (id)
);
CREATE INDEX IF NOT EXISTS scale_labels_printed ON scale_labels (printed_at);

ALTER TABLE sale_lines ADD COLUMN IF NOT EXISTS hand_written BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE sale_lines ADD COLUMN IF NOT EXISTS label_code VARCHAR(30);
