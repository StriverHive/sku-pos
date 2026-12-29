-- Setup → Features → Restricted items: checks the till makes before selling some items.
-- restrictions: { age?: n (0 = shop default), rx?: true, buyer?: true, qty?: n per bill (smallest unit),
--   hours?: {from:'HH:MM', to:'HH:MM'}, note?: text }.
-- A category's restrictions cover every product below it; a product's own (even {} = none) wins; NULL = as its category.
ALTER TABLE categories ADD COLUMN restrictions JSONB NOT NULL DEFAULT '{}';
ALTER TABLE products ADD COLUMN restrictions JSONB;

-- What the till confirmed for a bill: [{type: 'age', age} | {type: 'rx', rx_no, doctor, patient} | {type: 'buyer', name, phone, nid}].
ALTER TABLE sales ADD COLUMN checks JSONB NOT NULL DEFAULT '[]';
ALTER TABLE held_bills ADD COLUMN checks JSONB NOT NULL DEFAULT '[]';

-- The restrictions that apply to a product: its own, else the nearest category above it that has some.
CREATE FUNCTION restriction_of(p_product BIGINT) RETURNS JSONB LANGUAGE sql STABLE AS $$
  WITH RECURSIVE up AS (
    SELECT c.id, c.parent_id, c.restrictions, 0 AS d FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = p_product
    UNION ALL SELECT c.id, c.parent_id, c.restrictions, up.d + 1 FROM categories c JOIN up ON c.id = up.parent_id)
  SELECT COALESCE((SELECT restrictions FROM products WHERE id = p_product),
    (SELECT restrictions FROM up WHERE restrictions <> '{}' ORDER BY d LIMIT 1), '{}')
$$;
