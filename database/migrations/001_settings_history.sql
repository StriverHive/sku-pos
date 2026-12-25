-- Every change to a shop setting, kept for good: which setting, old and new value, who and why.
-- Filled by a trigger, so no screen can change a setting without it being recorded.
-- Who and why come from the transaction (set_config('sku.by' / 'sku.reason')); empty when a screen does not say.
-- approved_by and effective_from are for the foundation choices (costing method, stock ownership…) that need approval.
CREATE TABLE settings_history (
  id             BIGSERIAL PRIMARY KEY,
  setting        VARCHAR(60) NOT NULL,
  old_value      TEXT,
  new_value      TEXT,
  reason         VARCHAR(300) NOT NULL DEFAULT '',
  changed_by     VARCHAR(100) NOT NULL DEFAULT '',
  approved_by    VARCHAR(100) NOT NULL DEFAULT '',
  effective_from DATE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ON settings_history (setting, id);

CREATE FUNCTION settings_history_permanent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Settings history cannot be changed or deleted';
END $$;
CREATE TRIGGER settings_history_permanent BEFORE UPDATE OR DELETE ON settings_history
  FOR EACH ROW EXECUTE FUNCTION settings_history_permanent();

CREATE FUNCTION log_setting_changes() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE k TEXT;
BEGIN
  FOR k IN SELECT key FROM jsonb_each(to_jsonb(NEW)) LOOP
    IF to_jsonb(NEW) -> k IS DISTINCT FROM to_jsonb(OLD) -> k THEN
      INSERT INTO settings_history (setting, old_value, new_value, changed_by, reason)
      VALUES (k, to_jsonb(OLD) ->> k, to_jsonb(NEW) ->> k,
              COALESCE(current_setting('sku.by', true), ''), COALESCE(current_setting('sku.reason', true), ''));
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER shop_settings_history AFTER UPDATE ON shop_settings
  FOR EACH ROW EXECUTE FUNCTION log_setting_changes();
