-- Phase 4: every line of the books says which branch it belongs to (NULL = the company / head office),
-- so profit, cash and stock can be reported per branch. Plan: docs/foundation-plan.md.

ALTER TABLE journal_lines ADD COLUMN branch_id INT REFERENCES branches(id);
CREATE INDEX journal_lines_branch ON journal_lines (branch_id);
-- Everything booked so far happened at the first branch.
ALTER TABLE journal_lines DISABLE TRIGGER USER;
UPDATE journal_lines SET branch_id = (SELECT min(id) FROM branches);
ALTER TABLE journal_lines ENABLE TRIGGER USER;

-- Expenses say which branch they were for.
ALTER TABLE expenses ADD COLUMN branch_id INT REFERENCES branches(id);
UPDATE expenses SET branch_id = (SELECT min(id) FROM branches);

-- Way 2 (stock_owner = 'branch'): goods sent to another branch are owed for. 1700 holds what each branch is owed (+)
-- or owes (−); across the company it always adds up to zero.
INSERT INTO ledger_accounts (code, name, type, system) VALUES ('1700', 'Between branches', 'asset', TRUE) ON CONFLICT (code) DO NOTHING;
ALTER TABLE stock_transfers ADD COLUMN value NUMERIC(12,2); -- what the goods were worth when received (Way 2 only)
