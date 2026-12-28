-- P5: each branch keeps its own day. A sale's (or return's, expense's, drawer's) date is the date on that branch's
-- wall clock (branches.tz, else the shop's time zone), whoever looks at it later and from wherever.
CREATE OR REPLACE FUNCTION branch_day(ts timestamptz, b int) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (ts AT TIME ZONE COALESCE((SELECT tz FROM branches WHERE id = b), (SELECT time_zone FROM shop_settings LIMIT 1)))::date
$$;
