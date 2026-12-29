-- Setup → Features → Unpaid bill control: on for every shop, in Warn mode (nothing is blocked unless the shop chooses).
ALTER TABLE shop_settings ALTER COLUMN features SET DEFAULT '{"customer_payments": true, "unpaid_bills": true}';
UPDATE shop_settings SET features = features || '{"unpaid_bills": true}' WHERE NOT features ? 'unpaid_bills';
