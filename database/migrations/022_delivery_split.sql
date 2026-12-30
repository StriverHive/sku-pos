-- Setup → Features → Split deliveries to branches: a delivery received at one store is shared out to the others
-- as transfers that leave at once ("sent") and are confirmed at each branch. The transfer remembers its delivery.
ALTER TABLE stock_transfers ADD COLUMN receipt_id BIGINT REFERENCES receipts (id);
CREATE INDEX ON stock_transfers (receipt_id) WHERE receipt_id IS NOT NULL;

UPDATE shop_settings SET features = features || '{"split_delivery": true}' WHERE NOT features ? 'split_delivery';
