-- Backups: also copy each backup to a folder outside the shop PC's disk (USB drive, Google Drive / OneDrive folder).
ALTER TABLE shop_settings ADD COLUMN backup_copy_dir VARCHAR(300) NOT NULL DEFAULT '';

-- Money between branches (Way 2): a payment settling what one branch owes another, or the one-time move of stock value
-- into each branch's books when branches start owning their stock. lines: [{branch_id, code, amount}] in paisa (+ debit).
CREATE TABLE branch_entries (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_no    VARCHAR(30) NOT NULL UNIQUE,
  kind        VARCHAR(10) NOT NULL CHECK (kind IN ('settle', 'revalue')),
  from_branch INT REFERENCES branches(id),   -- settle: the branch paying
  to_branch   INT REFERENCES branches(id),   -- settle: the branch paid
  from_account_id BIGINT REFERENCES ledger_accounts(id),
  to_account_id   BIGINT REFERENCES ledger_accounts(id),
  amount      NUMERIC(12,2) NOT NULL DEFAULT 0,
  lines       JSONB,
  note        VARCHAR(200) NOT NULL DEFAULT '',
  prepared_by VARCHAR(60) NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
