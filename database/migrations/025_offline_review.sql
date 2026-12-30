-- Offline till, the manager's side: numbers given to a counter that will never arrive (counter broken, bills lost).
-- Marking them lost closes the gap; the money is already in the drawer count (cash over / short at close).
CREATE TABLE IF NOT EXISTS offline_lost_numbers (
  prefix   VARCHAR(20) NOT NULL,
  n        INTEGER NOT NULL,
  reason   VARCHAR(300) NOT NULL,
  by_name  VARCHAR(60) NOT NULL DEFAULT '',
  at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (prefix, n)
);
