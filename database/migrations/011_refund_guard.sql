-- Manager approval at the till: returns. A refund up to this amount is only recorded; above it the return follows
-- its mode (Setup → Rules). Empty: every refund follows the mode.
ALTER TABLE shop_settings ADD COLUMN till_refund_tk NUMERIC(12,2) CHECK (till_refund_tk >= 0);
