-- Approved devices (Setup → Features → Approved devices) and Scan as you shop (Setup → Features).

-- A device is a browser that holds a secret cookie. Only its hash is kept. A device waits (approved_at NULL) with a
-- 6-digit code until someone on an approved device types that code. kind: staff = the whole system; scanner = a shop
-- handheld lent to customers, which opens only the shopper page.
CREATE TABLE devices (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_hash   CHAR(64) NOT NULL UNIQUE,
  code         CHAR(6),
  name         VARCHAR(60) NOT NULL DEFAULT '',
  kind         VARCHAR(8) NOT NULL DEFAULT 'staff' CHECK (kind IN ('staff', 'scanner')),
  branch_id    INT REFERENCES branches(id),                  -- a scanner's branch
  agent        VARCHAR(200) NOT NULL DEFAULT '',             -- browser, to tell devices apart
  asked_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at  TIMESTAMPTZ,
  approved_by  VARCHAR(60),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at   TIMESTAMPTZ,
  revoked_by   VARCHAR(60)
);
CREATE UNIQUE INDEX devices_code ON devices (code) WHERE approved_at IS NULL AND revoked_at IS NULL;

-- A shopper's basket: built on a phone or a shop scanner, paid at a till as a normal sale.
CREATE TABLE baskets (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token        CHAR(32) NOT NULL UNIQUE,                     -- secret in the shopper's page; the basket opens only with it
  basket_no    CHAR(4) NOT NULL,                             -- shown big on the phone, for "my phone died"
  branch_id    INT NOT NULL REFERENCES branches(id),
  device_id    BIGINT REFERENCES devices(id),               -- a shop scanner, or NULL = the customer's own phone
  customer_id  BIGINT REFERENCES customers(id),
  phone        VARCHAR(30) NOT NULL DEFAULT '',
  lang         VARCHAR(5) NOT NULL DEFAULT 'en',
  lines        JSONB NOT NULL DEFAULT '[]',                  -- [{variant_unit_id, quantity, label?}] as on a held bill
  removals     INT NOT NULL DEFAULT 0,
  status       VARCHAR(10) NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'finished', 'at_till', 'paid', 'abandoned', 'cancelled', 'to_counter')),
  check_kind   VARCHAR(5) CHECK (check_kind IN ('none', 'spot', 'full')), -- decided when a till opens it
  check_done   BOOLEAN NOT NULL DEFAULT FALSE,
  check_picks  JSONB NOT NULL DEFAULT '[]',                  -- line numbers to rescan in a spot check
  check_why    VARCHAR(200) NOT NULL DEFAULT '',
  till_id      INT REFERENCES tills(id),
  sale_id      BIGINT REFERENCES sales(id),
  total_shown  NUMERIC(12,2) NOT NULL DEFAULT 0,             -- what the phone last showed
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ,
  closed_at    TIMESTAMPTZ
);
CREATE INDEX baskets_live ON baskets (branch_id, basket_no) WHERE status IN ('open', 'finished', 'at_till');
CREATE INDEX baskets_day ON baskets (started_at);

-- Every step of a basket: scan, remove, change quantity, finish, open at a till, check, pay, expire.
CREATE TABLE basket_events (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  basket_id   BIGINT NOT NULL REFERENCES baskets(id),
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind        VARCHAR(12) NOT NULL,
  variant_id  BIGINT,
  quantity    INT,
  price       NUMERIC(12,2),
  note        VARCHAR(200) NOT NULL DEFAULT '',
  till_id     INT REFERENCES tills(id),
  by_name     VARCHAR(60) NOT NULL DEFAULT ''
);
CREATE INDEX basket_events_of ON basket_events (basket_id);

-- One row per spot or full check at a till.
CREATE TABLE basket_checks (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  basket_id   BIGINT NOT NULL REFERENCES baskets(id),
  kind        VARCHAR(5) NOT NULL CHECK (kind IN ('spot', 'full')),
  result      VARCHAR(8) NOT NULL CHECK (result IN ('pass', 'mismatch')),
  missing     NUMERIC(12,2) NOT NULL DEFAULT 0,               -- value found in the bag but not scanned
  detail      VARCHAR(300) NOT NULL DEFAULT '',
  till_id     INT REFERENCES tills(id),
  checked_by  VARCHAR(60) NOT NULL DEFAULT '',
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX basket_checks_of ON basket_checks (basket_id);

-- How much the shop trusts a customer who scans their own shopping.
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS trust VARCHAR(7) NOT NULL DEFAULT 'new' CHECK (trust IN ('new', 'normal', 'trusted', 'watch')),
  ADD COLUMN IF NOT EXISTS clean_checks INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS watch_until TIMESTAMPTZ;

ALTER TABLE sales ADD COLUMN IF NOT EXISTS basket_id BIGINT REFERENCES baskets(id);
