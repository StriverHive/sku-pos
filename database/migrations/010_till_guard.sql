-- Manager approval at the till (Setup → Rules). Off by default: nothing changes until the shop turns it on.
-- Light: PIN for cancelling a sale and a big discount; removals are only recorded. Full: PIN for every risky action.
-- Custom: each action is free, record (no PIN, kept in the report) or pin.
ALTER TABLE shop_settings
  ADD COLUMN till_guard VARCHAR(10) NOT NULL DEFAULT 'off' CHECK (till_guard IN ('off', 'light', 'full', 'custom')),
  ADD COLUMN till_guard_custom JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN till_discount_pct NUMERIC(5,2) NOT NULL DEFAULT 5 CHECK (till_discount_pct >= 0),   -- a discount over this share of the bill
  ADD COLUMN till_discount_tk NUMERIC(12,2) NOT NULL DEFAULT 200 CHECK (till_discount_tk >= 0),  -- or over this amount counts as big
  ADD COLUMN till_guard_whole_bill BOOLEAN NOT NULL DEFAULT TRUE;                                -- one PIN covers the rest of that bill

-- Till approvals go in the same permanent approvals table. A bill not saved yet has no document;
-- status: approved (PIN given), recorded (no PIN needed, kept for the report), denied (wrong PIN).
ALTER TABLE approvals
  ALTER COLUMN doc_type DROP NOT NULL, ALTER COLUMN doc_id DROP NOT NULL, ALTER COLUMN doc_no DROP NOT NULL,
  ADD COLUMN status VARCHAR(10) NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'recorded', 'denied')),
  ADD COLUMN till_id INT REFERENCES tills(id),
  ADD COLUMN branch_id INT REFERENCES branches(id),
  ADD COLUMN detail VARCHAR(200) NOT NULL DEFAULT '';
CREATE INDEX approvals_till_day ON approvals (created_at) WHERE till_id IS NOT NULL;
