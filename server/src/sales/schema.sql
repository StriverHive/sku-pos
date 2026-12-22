-- Sales engine: bills and their lines, returns and exchanges.
-- Base tables for a new shop; runs once, in engine order (see migrate.ts).

CREATE TABLE sales (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_no     VARCHAR(20) NOT NULL UNIQUE,
  prepared_by    VARCHAR(60) NOT NULL DEFAULT '',
  subtotal       NUMERIC(12,2) NOT NULL CHECK (subtotal >= 0),
  discount       NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  vat            NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (vat >= 0),
  total          NUMERIC(12,2) NOT NULL CHECK (total >= 0),
  credit         NUMERIC(12,2) NOT NULL DEFAULT 0,  -- part of the total paid with returned goods (exchanges)
  payment_method VARCHAR(10) NOT NULL CHECK (payment_method IN ('Cash', 'Card', 'Mobile')),
  cash_received  NUMERIC(12,2),
  change_due     NUMERIC(12,2),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at      TIMESTAMPTZ,
  CHECK (credit BETWEEN 0 AND total)
);

CREATE TABLE sale_lines (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sale_id         BIGINT NOT NULL REFERENCES sales (id),
  variant_unit_id BIGINT NOT NULL REFERENCES variant_units (id),
  variant_id      BIGINT NOT NULL REFERENCES variants (id),
  quantity        INTEGER NOT NULL CHECK (quantity > 0),
  base_quantity   INTEGER NOT NULL CHECK (base_quantity > 0),
  unit_price      NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  line_total      NUMERIC(12,2) NOT NULL CHECK (line_total >= 0),
  cost_price      NUMERIC(14,4) NOT NULL CHECK (cost_price >= 0)  -- average cost per smallest unit at the time of sale
);

-- Goods brought back. amount = what the customer paid for them; it is refunded,
-- or used as credit on the exchange sale (refund_amount = whatever is left over).
CREATE TABLE returns (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  return_no        VARCHAR(20) NOT NULL UNIQUE,
  prepared_by      VARCHAR(60) NOT NULL DEFAULT '',
  sale_id          BIGINT NOT NULL REFERENCES sales (id),
  exchange_sale_id BIGINT UNIQUE REFERENCES sales (id),
  amount           NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  refund_amount    NUMERIC(12,2) NOT NULL CHECK (refund_amount BETWEEN 0 AND amount),
  refund_method    VARCHAR(10) NOT NULL CHECK (refund_method IN ('Cash', 'Card', 'Mobile')),
  reason           VARCHAR(200) NOT NULL DEFAULT '',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE return_lines (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  return_id     BIGINT NOT NULL REFERENCES returns (id),
  sale_line_id  BIGINT NOT NULL REFERENCES sale_lines (id),
  variant_id    BIGINT NOT NULL REFERENCES variants (id),
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  base_quantity INTEGER NOT NULL CHECK (base_quantity > 0),
  amount        NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  restock       BOOLEAN NOT NULL DEFAULT TRUE  -- false = damaged, thrown away instead of going back on the shelf
);

CREATE INDEX ON returns (sale_id);

CREATE INDEX ON return_lines (sale_line_id);

CREATE INDEX ON sale_lines (sale_id);

CREATE INDEX ON sales (created_at);
