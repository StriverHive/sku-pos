-- Customer display (Setup → Features): a payment method may carry a QR picture (e.g. a bKash merchant QR)
-- shown on the customer screen when the customer pays that way. Stored as a small data: URL.
ALTER TABLE payment_methods ADD COLUMN IF NOT EXISTS qr TEXT;
