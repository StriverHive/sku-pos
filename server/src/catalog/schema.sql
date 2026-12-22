-- Catalog engine: categories, products, attributes, variants and the units they are sold in.
-- Base tables for a new shop; runs once, in engine order (see migrate.ts).

-- Product structure: the 8 tables
CREATE TABLE categories (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  parent_id    BIGINT,
  level        SMALLINT NOT NULL CHECK (level >= 1),
  parent_level SMALLINT GENERATED ALWAYS AS (level - 1) STORED,
  name         VARCHAR(100) NOT NULL,
  code         VARCHAR(10)  NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]+$'),
  CHECK ((level = 1) = (parent_id IS NULL)),
  UNIQUE (id, level),
  UNIQUE NULLS NOT DISTINCT (parent_id, name),
  FOREIGN KEY (parent_id, parent_level) REFERENCES categories (id, level)
);

CREATE TABLE products (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  category_id BIGINT NOT NULL REFERENCES categories (id),
  name        VARCHAR(150) NOT NULL,
  model_code  VARCHAR(20)  NOT NULL CHECK (model_code ~ '^[A-Z0-9]+$'),
  description TEXT NOT NULL DEFAULT '',
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  track_batch BOOLEAN NOT NULL DEFAULT FALSE,               -- batch & expiry tracking (food, drinks, medicine)
  expiry_warn_days INTEGER NOT NULL DEFAULT 30 CHECK (expiry_warn_days BETWEEN 1 AND 365),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (category_id, model_code)
);

CREATE TABLE attributes (
  id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name     VARCHAR(50) NOT NULL UNIQUE,
  position SMALLINT    NOT NULL UNIQUE CHECK (position > 0)
);

CREATE TABLE attribute_values (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  attribute_id BIGINT NOT NULL REFERENCES attributes (id),
  value        VARCHAR(50) NOT NULL,
  code         VARCHAR(10) NOT NULL CHECK (code ~ '^[A-Z0-9]+$'),
  UNIQUE (attribute_id, value),
  UNIQUE (attribute_id, code),
  UNIQUE (id, attribute_id)
);

-- Stock and cost are always counted in the smallest unit (one bottle, one pair).
CREATE TABLE variants (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id     BIGINT NOT NULL REFERENCES products (id),
  sku            VARCHAR(60) NOT NULL UNIQUE CHECK (sku ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$'),
  cost_price     NUMERIC(14,4) NOT NULL CHECK (cost_price >= 0),  -- weighted average cost of one smallest unit
  stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
  reorder_level  INTEGER NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE variant_values (
  variant_id         BIGINT NOT NULL REFERENCES variants (id),
  attribute_id       BIGINT NOT NULL,
  attribute_value_id BIGINT NOT NULL,
  PRIMARY KEY (variant_id, attribute_id),
  FOREIGN KEY (attribute_value_id, attribute_id) REFERENCES attribute_values (id, attribute_id)
);

CREATE TABLE units (
  id   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name VARCHAR(30) NOT NULL UNIQUE,
  code VARCHAR(10) NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]+$')
);

-- How a variant is sold: quantity = how many smallest units one of these holds.
CREATE TABLE variant_units (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_id    BIGINT NOT NULL REFERENCES variants (id),
  unit_id       BIGINT NOT NULL REFERENCES units (id),
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  selling_price NUMERIC(12,2) NOT NULL CHECK (selling_price >= 0),
  barcode       VARCHAR(50) UNIQUE,
  UNIQUE (variant_id, unit_id)
);
CREATE UNIQUE INDEX variant_units_one_base ON variant_units (variant_id) WHERE quantity = 1;

CREATE INDEX ON categories (parent_id);

CREATE INDEX ON products (category_id);

CREATE INDEX ON variants (product_id);

CREATE INDEX ON variant_values (attribute_value_id);
