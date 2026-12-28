-- Phase 5: each branch can print its own receipt header and footer, and use its own VAT rate and time zone.
-- Empty / NULL = use the shop's (Setup → Shop details, Rules). Plan: docs/foundation-plan.md.
ALTER TABLE branches
  ADD COLUMN receipt_name   VARCHAR(100) NOT NULL DEFAULT '',
  ADD COLUMN receipt_footer VARCHAR(200) NOT NULL DEFAULT '',
  ADD COLUMN vat_reg        VARCHAR(40)  NOT NULL DEFAULT '',
  ADD COLUMN vat_percent    NUMERIC(5,2) CHECK (vat_percent BETWEEN 0 AND 100),
  ADD COLUMN tz             VARCHAR(40);
