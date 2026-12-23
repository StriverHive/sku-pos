# SKU POS tables and columns

Every table with its columns, generated from the live database on 2026-12-23.
What the tables are for and how they connect: [database.md](database.md).

Key: **PK** primary key (the row's id) · **FK → table** points at a row in that table · **unique** no two rows the same · **required** must be filled · *Rows* = rows in your shop's database now.

## Settings (settings.sql)

### `doc_counters`  ·  16 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `prefix` | varchar(5) | PK |  |
| 2 | `year` | smallint | PK |  |
| 3 | `last` | integer | required |  |

### `shop_settings`  ·  1 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | smallint | PK | 1 |
| 2 | `name` | varchar(100) | required | 'My Shop' |
| 3 | `address` | varchar(200) | required | '' |
| 4 | `phone` | varchar(30) | required | '' |
| 5 | `vat_percent` | numeric(5,2) | required | 0 |
| 6 | `receipt_footer` | varchar(200) | required | 'Thank you for shopping with us!' |
| 7 | `over_receipt_rule` | varchar(5) | required | 'warn' |
| 8 | `over_receipt_limit_pct` | numeric(5,2) | required | 10 |
| 9 | `expired_sale_rule` | varchar(5) | required | 'block' |
| 10 | `min_margin_pct` | numeric(5,2) | required | 10 |
| 11 | `drawer_required` | boolean | required | true |
| 12 | `cash_short_flag` | numeric(12,2) | required | 100 |
| 13 | `credit_limit_rule` | varchar(5) | required | 'block' |
| 14 | `credit_days` | smallint | required | 30 |
| 15 | `books_locked_to` | date |  |  |
| 16 | `points_on` | boolean | required | false |
| 17 | `points_spend` | numeric(12,2) | required | 150 |
| 18 | `point_value` | numeric(8,2) | required | 1 |
| 19 | `points_min` | integer | required | 100 |
| 20 | `points_months` | integer | required | 12 |
| 21 | `remind_gap_days` | integer | required | 7 |
| 22 | `remind_lang` | varchar(2) | required | 'bn' |
| 23 | `pay_number` | varchar(80) | required | '' |
| 24 | `remind_templates` | jsonb |  |  |
| 25 | `kisti_on` | boolean | required | false |
| 26 | `kisti_min_down_pct` | numeric(5,2) | required | 30 |
| 27 | `kisti_plans` | jsonb | required | '[{"charge": 0, "months": 3}, {"charge": |
| 28 | `kisti_guarantor_months` | integer | required | 6 |
| 29 | `kisti_nid_required` | boolean | required | true |
| 30 | `manual_with_offers` | boolean | required | false |
| 31 | `currency_symbol` | varchar(8) | required | 'Tk' |
| 32 | `currency_after` | boolean | required | false |
| 33 | `number_format` | varchar(10) | required | 'en-US' |
| 34 | `time_zone` | varchar(60) | required | 'Asia/Dhaka' |
| 35 | `drawer_float` | numeric(12,2) | required | 2000 |
| 36 | `cash_notes` | varchar(200) | required | '' |

## Catalog (catalog.sql)

### `attribute_values`  ·  33 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK, unique |  |
| 2 | `attribute_id` | bigint | FK → `attributes`, unique, required |  |
| 3 | `value` | varchar(50) | unique, required |  |
| 4 | `code` | varchar(10) | unique, required |  |

### `attributes`  ·  6 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `name` | varchar(50) | unique, required |  |
| 3 | `position` | smallint | unique, required |  |

### `categories`  ·  29 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK, unique |  |
| 2 | `parent_id` | bigint | FK → `categories`, unique |  |
| 3 | `level` | smallint | unique, required |  |
| 4 | `parent_level` | smallint | FK → `categories` |  |
| 5 | `name` | varchar(100) | unique, required |  |
| 6 | `code` | varchar(10) | unique, required |  |
| 7 | `dept_id` | bigint | FK → `departments` |  |

### `products`  ·  24 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `category_id` | bigint | FK → `categories`, unique, required |  |
| 3 | `name` | varchar(150) | required |  |
| 4 | `model_code` | varchar(20) | unique, required |  |
| 5 | `description` | text | required | '' |
| 6 | `is_active` | boolean | required | true |
| 7 | `track_batch` | boolean | required | false |
| 8 | `expiry_warn_days` | integer | required | 30 |
| 9 | `created_at` | timestamptz | required | now() |
| 10 | `supplier_id` | bigint | FK → `suppliers` |  |

### `units`  ·  7 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `name` | varchar(30) | unique, required |  |
| 3 | `code` | varchar(10) | unique, required |  |

### `variant_units`  ·  91 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `variant_id` | bigint | FK → `variants`, unique, required |  |
| 3 | `unit_id` | bigint | FK → `units`, unique, required |  |
| 4 | `quantity` | integer | required |  |
| 5 | `selling_price` | numeric(12,2) | required |  |
| 6 | `barcode` | varchar(50) | unique |  |

### `variant_values`  ·  133 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `variant_id` | bigint | PK, FK → `variants` |  |
| 2 | `attribute_id` | bigint | PK, FK → `attribute_values` |  |
| 3 | `attribute_value_id` | bigint | FK → `attribute_values`, required |  |

### `variants`  ·  77 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `product_id` | bigint | FK → `products`, required |  |
| 3 | `sku` | varchar(60) | unique, required |  |
| 4 | `cost_price` | numeric(14,4) | required |  |
| 5 | `stock_quantity` | integer | required | 0 |
| 6 | `reorder_level` | integer | required | 0 |
| 7 | `is_active` | boolean | required | true |
| 8 | `created_at` | timestamptz | required | now() |

## Inventory (inventory.sql)

### `adjustment_lines`  ·  2 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `adjustment_id` | bigint | FK → `adjustments`, required |  |
| 3 | `variant_id` | bigint | FK → `variants`, required |  |
| 4 | `before_qty` | integer | required |  |
| 5 | `change` | integer | required |  |
| 6 | `batch_id` | bigint | FK → `batches` |  |

### `adjustments`  ·  1 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `adj_no` | varchar(20) | unique, required |  |
| 3 | `reason` | varchar(30) | required |  |
| 4 | `note` | varchar(200) | required | '' |
| 5 | `prepared_by` | varchar(60) | required | '' |
| 6 | `created_at` | timestamptz | required | now() |

### `batches`  ·  67 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `variant_id` | bigint | FK → `variants`, unique, required |  |
| 3 | `batch_no` | varchar(40) | unique, required |  |
| 4 | `expiry_date` | date |  |  |
| 5 | `quantity` | integer | required | 0 |
| 6 | `unit_cost` | numeric(14,4) | required | 0 |
| 7 | `created_at` | timestamptz | required | now() |

### `price_changes`  ·  7 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `variant_unit_id` | bigint | FK → `variant_units`, required |  |
| 3 | `old_price` | numeric(12,2) | required |  |
| 4 | `new_price` | numeric(12,2) | required |  |
| 5 | `reason` | varchar(100) | required | '' |
| 6 | `prepared_by` | varchar(60) | required | '' |
| 7 | `created_at` | timestamptz | required | now() |

### `sale_line_batches`  ·  509 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `sale_line_id` | bigint | PK, FK → `sale_lines` |  |
| 2 | `batch_id` | bigint | PK, FK → `batches` |  |
| 3 | `quantity` | integer | required |  |
| 4 | `returned` | integer | required | 0 |

### `stock_movements`  ·  1,018 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `variant_id` | bigint | FK → `variants`, required |  |
| 3 | `change` | integer | required |  |
| 4 | `balance_after` | integer | required |  |
| 5 | `reason` | varchar(20) | required |  |
| 6 | `doc_type` | varchar(20) | required |  |
| 7 | `doc_id` | bigint | required |  |
| 8 | `doc_no` | varchar(20) | required |  |
| 9 | `unit_cost` | numeric(14,4) | required |  |
| 10 | `avg_cost_after` | numeric(14,4) | required |  |
| 11 | `prepared_by` | varchar(60) | required | '' |
| 12 | `created_at` | timestamptz | required | now() |
| 13 | `batch_id` | bigint | FK → `batches` |  |

## Purchasing (purchasing.sql)

### `purchase_order_lines`  ·  173 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `po_id` | bigint | FK → `purchase_orders`, unique, required |  |
| 3 | `variant_unit_id` | bigint | FK → `variant_units`, unique, required |  |
| 4 | `variant_id` | bigint | FK → `variants`, required |  |
| 5 | `quantity` | integer | required |  |
| 6 | `unit_price` | numeric(12,2) | required |  |
| 7 | `received_qty` | integer | required | 0 |
| 8 | `rejected_qty` | integer | required | 0 |

### `purchase_orders`  ·  27 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `po_no` | varchar(20) | unique, required |  |
| 3 | `supplier_id` | bigint | FK → `suppliers` |  |
| 4 | `status` | varchar(10) | required | 'draft' |
| 5 | `is_quick` | boolean | required | false |
| 6 | `expected_date` | date |  |  |
| 7 | `note` | varchar(300) | required | '' |
| 8 | `close_reason` | varchar(200) | required | '' |
| 9 | `prepared_by` | varchar(60) | required | '' |
| 10 | `created_at` | timestamptz | required | now() |
| 11 | `sent_at` | timestamptz |  |  |
| 12 | `closed_at` | timestamptz |  |  |

### `receipt_lines`  ·  165 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `receipt_id` | bigint | FK → `receipts`, required |  |
| 3 | `variant_unit_id` | bigint | FK → `variant_units`, required |  |
| 4 | `variant_id` | bigint | FK → `variants`, required |  |
| 5 | `po_line_id` | bigint | FK → `purchase_order_lines` |  |
| 6 | `quantity` | integer | required |  |
| 7 | `base_quantity` | integer | required |  |
| 8 | `rejected_qty` | integer | required | 0 |
| 9 | `reject_reason` | varchar(100) | required | '' |
| 10 | `unit_cost` | numeric(12,2) |  |  |

### `receipts`  ·  28 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `grn_no` | varchar(20) | unique, required |  |
| 3 | `po_id` | bigint | FK → `purchase_orders` |  |
| 4 | `prepared_by` | varchar(60) | required | '' |
| 5 | `supplier_id` | bigint | FK → `suppliers` |  |
| 6 | `bill_no` | varchar(50) |  |  |
| 7 | `created_at` | timestamptz | required | now() |
| 8 | `voided_at` | timestamptz |  |  |
| 9 | `supplier_bill_id` | bigint | FK → `supplier_bills` |  |

### `supplier_bills`  ·  18 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `bill_no` | varchar(20) | unique, required |  |
| 3 | `supplier_id` | bigint | FK → `suppliers`, required |  |
| 4 | `supplier_ref` | varchar(50) | required | '' |
| 5 | `bill_date` | date | required |  |
| 6 | `due_date` | date | required |  |
| 7 | `amount` | numeric(12,2) | required |  |
| 8 | `expected` | numeric(12,2) | required |  |
| 9 | `note` | varchar(300) | required | '' |
| 10 | `prepared_by` | varchar(60) | required | '' |
| 11 | `created_at` | timestamptz | required | now() |
| 12 | `voided_at` | timestamptz |  |  |
| 13 | `grn_value` | numeric(12,2) |  |  |
| 14 | `input_vat` | numeric(12,2) | required | 0 |

### `supplier_payments`  ·  18 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `pay_no` | varchar(20) | unique, required |  |
| 3 | `supplier_id` | bigint | FK → `suppliers`, required |  |
| 4 | `amount` | numeric(12,2) | required |  |
| 5 | `method` | varchar(10) | required |  |
| 6 | `reference` | varchar(60) | required | '' |
| 7 | `note` | varchar(200) | required | '' |
| 8 | `po_id` | bigint | FK → `purchase_orders` |  |
| 9 | `prepared_by` | varchar(60) | required | '' |
| 10 | `created_at` | timestamptz | required | now() |
| 11 | `voided_at` | timestamptz |  |  |
| 12 | `account_id` | bigint | FK → `ledger_accounts` |  |

### `supplier_refunds`  ·  1 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `rf_no` | varchar(20) | unique, required |  |
| 3 | `supplier_id` | bigint | FK → `suppliers`, required |  |
| 4 | `amount` | numeric(12,2) | required |  |
| 5 | `method` | varchar(10) | required |  |
| 6 | `reference` | varchar(60) | required | '' |
| 7 | `note` | varchar(200) | required | '' |
| 8 | `prepared_by` | varchar(60) | required | '' |
| 9 | `created_at` | timestamptz | required | now() |
| 10 | `voided_at` | timestamptz |  |  |
| 11 | `account_id` | bigint | FK → `ledger_accounts` |  |

### `supplier_return_lines`  ·  11 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `return_id` | bigint | FK → `supplier_returns`, required |  |
| 3 | `variant_unit_id` | bigint | FK → `variant_units`, required |  |
| 4 | `variant_id` | bigint | FK → `variants`, required |  |
| 5 | `quantity` | integer | required |  |
| 6 | `base_quantity` | integer | required |  |
| 7 | `unit_price` | numeric(12,2) | required |  |

### `supplier_returns`  ·  5 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `dn_no` | varchar(20) | unique, required |  |
| 3 | `supplier_id` | bigint | FK → `suppliers`, required |  |
| 4 | `reason` | varchar(100) | required |  |
| 5 | `note` | varchar(200) | required | '' |
| 6 | `amount` | numeric(12,2) | required |  |
| 7 | `prepared_by` | varchar(60) | required | '' |
| 8 | `created_at` | timestamptz | required | now() |
| 9 | `voided_at` | timestamptz |  |  |
| 10 | `void_reason` | varchar(100) | required | '' |

### `suppliers`  ·  5 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `name` | varchar(100) | unique, required |  |
| 3 | `phone` | varchar(30) | required | '' |
| 4 | `address` | varchar(200) | required | '' |

## Sales (sales.sql)

### `return_lines`  ·  6 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `return_id` | bigint | FK → `returns`, required |  |
| 3 | `sale_line_id` | bigint | FK → `sale_lines`, required |  |
| 4 | `variant_id` | bigint | FK → `variants`, required |  |
| 5 | `quantity` | integer | required |  |
| 6 | `base_quantity` | integer | required |  |
| 7 | `amount` | numeric(12,2) | required |  |
| 8 | `restock` | boolean | required | true |

### `returns`  ·  6 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `return_no` | varchar(20) | unique, required |  |
| 3 | `prepared_by` | varchar(60) | required | '' |
| 4 | `sale_id` | bigint | FK → `sales`, required |  |
| 5 | `exchange_sale_id` | bigint | FK → `sales`, unique |  |
| 6 | `amount` | numeric(12,2) | required |  |
| 7 | `refund_amount` | numeric(12,2) | required |  |
| 8 | `refund_method` | varchar(10) | required |  |
| 9 | `reason` | varchar(200) | required | '' |
| 10 | `created_at` | timestamptz | required | now() |
| 11 | `customer_credit` | numeric(12,2) | required | 0 |
| 12 | `points_taken` | integer | required | 0 |
| 13 | `points_back` | integer | required | 0 |
| 14 | `points_back_paid` | numeric(12,2) | required | 0 |
| 15 | `point_value` | numeric(8,2) | required | 1 |

### `sale_lines`  ·  790 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `sale_id` | bigint | FK → `sales`, required |  |
| 3 | `variant_unit_id` | bigint | FK → `variant_units`, required |  |
| 4 | `variant_id` | bigint | FK → `variants`, required |  |
| 5 | `quantity` | integer | required |  |
| 6 | `base_quantity` | integer | required |  |
| 7 | `unit_price` | numeric(12,2) | required |  |
| 8 | `line_total` | numeric(12,2) | required |  |
| 9 | `cost_price` | numeric(14,4) | required |  |
| 10 | `discount` | numeric(12,2) | required | 0 |
| 11 | `offer_label` | varchar(100) | required | '' |

### `sales`  ·  343 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `invoice_no` | varchar(20) | unique, required |  |
| 3 | `prepared_by` | varchar(60) | required | '' |
| 4 | `subtotal` | numeric(12,2) | required |  |
| 5 | `discount` | numeric(12,2) | required | 0 |
| 6 | `vat` | numeric(12,2) | required | 0 |
| 7 | `total` | numeric(12,2) | required |  |
| 8 | `credit` | numeric(12,2) | required | 0 |
| 9 | `payment_method` | varchar(10) | required |  |
| 10 | `cash_received` | numeric(12,2) |  |  |
| 11 | `change_due` | numeric(12,2) |  |  |
| 12 | `created_at` | timestamptz | required | now() |
| 13 | `voided_at` | timestamptz |  |  |
| 14 | `customer_id` | bigint | FK → `customers` |  |
| 15 | `on_credit` | numeric(12,2) | required | 0 |
| 16 | `points_earned` | integer | required | 0 |
| 17 | `points_used` | integer | required | 0 |
| 18 | `points_paid` | numeric(12,2) | required | 0 |
| 19 | `point_value` | numeric(8,2) | required | 1 |
| 20 | `kisti_charge` | numeric(12,2) | required | 0 |
| 21 | `offer_discount` | numeric(12,2) | required | 0 |

## Customers (customers.sql)

### `customer_reminders`  ·  0 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `customer_id` | bigint | FK → `customers`, required |  |
| 3 | `owes` | numeric(12,2) | required |  |
| 4 | `stage` | varchar(10) | required |  |
| 5 | `channel` | varchar(10) | required | 'whatsapp' |
| 6 | `message` | text | required |  |
| 7 | `prepared_by` | varchar(60) | required | '' |
| 8 | `created_at` | timestamptz | required | now() |

### `kisti_installments`  ·  0 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `plan_id` | bigint | PK, FK → `kisti_plans` |  |
| 2 | `n` | integer | PK |  |
| 3 | `due_date` | date | required |  |
| 4 | `amount` | numeric(12,2) | required |  |

### `kisti_plans`  ·  0 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `plan_no` | varchar(20) | unique, required |  |
| 3 | `sale_id` | bigint | FK → `sales`, unique, required |  |
| 4 | `customer_id` | bigint | FK → `customers`, required |  |
| 5 | `down_payment` | numeric(12,2) | required |  |
| 6 | `financed` | numeric(12,2) | required |  |
| 7 | `charge_pct` | numeric(5,2) | required |  |
| 8 | `charge` | numeric(12,2) | required |  |
| 9 | `months` | integer | required |  |
| 10 | `guarantor_name` | varchar(100) | required | '' |
| 11 | `guarantor_phone` | varchar(30) | required | '' |
| 12 | `imei` | varchar(40) | required | '' |
| 13 | `created_at` | timestamptz | required | now() |

### `point_expiries`  ·  0 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `customer_id` | bigint | FK → `customers`, required |  |
| 3 | `points` | integer | required |  |
| 4 | `point_value` | numeric(8,2) | required |  |
| 5 | `created_at` | timestamptz | required | now() |

### `point_revalues`  ·  0 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `old_value` | numeric(8,2) | required |  |
| 3 | `new_value` | numeric(8,2) | required |  |
| 4 | `points` | integer | required |  |
| 5 | `prepared_by` | varchar(60) | required | '' |
| 6 | `created_at` | timestamptz | required | now() |

## Offers (offers.sql)

### `customer_group_members`  ·  1 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `customer_id` | bigint | PK, FK → `customers` |  |
| 2 | `group_id` | bigint | PK, FK → `customer_groups` |  |

### `customer_groups`  ·  1 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `name` | varchar(40) | unique, required |  |

### `offer_audience`  ·  1 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `offer_id` | bigint | PK, FK → `offers` |  |
| 2 | `kind` | varchar(10) | PK |  |
| 3 | `ref_id` | bigint | PK |  |

### `offer_codes`  ·  0 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `code` | varchar(30) | PK |  |
| 2 | `offer_id` | bigint | FK → `offers`, required |  |
| 3 | `customer_id` | bigint | FK → `customers`, required |  |
| 4 | `expires_on` | date | required |  |
| 5 | `created_at` | timestamptz | required | now() |

### `offer_targets`  ·  4 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `offer_id` | bigint | PK, FK → `offers` |  |
| 2 | `kind` | varchar(10) | PK |  |
| 3 | `ref_id` | bigint | PK |  |

### `offers`  ·  2 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `name` | varchar(80) | required |  |
| 3 | `kind` | varchar(10) | required |  |
| 4 | `value` | numeric(12,2) | required |  |
| 5 | `bill_pct` | boolean | required | false |
| 6 | `buy_qty` | integer | required | 0 |
| 7 | `get_qty` | integer | required | 0 |
| 8 | `min_bill` | numeric(12,2) | required | 0 |
| 9 | `max_off` | numeric(12,2) | required | 0 |
| 10 | `all_items` | boolean | required | true |
| 11 | `audience` | varchar(10) | required | 'everyone' |
| 12 | `starts_on` | date | required |  |
| 13 | `ends_on` | date | required |  |
| 14 | `days` | int4[] |  |  |
| 15 | `time_from` | time without time zone |  |  |
| 16 | `time_to` | time without time zone |  |  |
| 17 | `per_bill` | integer | required | 0 |
| 18 | `stock_limit` | integer | required | 0 |
| 19 | `code_mode` | varchar(10) | required | 'none' |
| 20 | `code` | varchar(30) | unique |  |
| 21 | `uses_limit` | integer | required | 0 |
| 22 | `per_customer` | integer | required | 0 |
| 23 | `combine` | boolean | required | false |
| 24 | `stopped_at` | timestamptz |  |  |
| 25 | `prepared_by` | varchar(60) | required | '' |
| 26 | `created_at` | timestamptz | required | now() |

### `sale_offers`  ·  0 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `sale_id` | bigint | FK → `sales`, required |  |
| 2 | `offer_id` | bigint | FK → `offers` |  |
| 3 | `label` | varchar(100) | required |  |
| 4 | `code` | varchar(30) |  |  |
| 5 | `amount` | numeric(12,2) | required |  |
| 6 | `pieces` | integer | required | 0 |

## Accounting (accounting.sql)

### `cheque_bounces`  ·  1 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `doc_type` | varchar(30) | PK |  |
| 2 | `doc_id` | bigint | PK |  |
| 3 | `bounced_on` | date | required | CURRENT_DATE |
| 4 | `note` | varchar(200) | required | '' |
| 5 | `prepared_by` | varchar(60) | required | '' |

### `customer_adjustments`  ·  1 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `adj_no` | varchar(20) | unique, required |  |
| 3 | `kind` | varchar(10) | required |  |
| 4 | `customer_id` | bigint | FK → `customers`, required |  |
| 5 | `amount` | numeric(12,2) | required |  |
| 6 | `reason` | varchar(200) | required |  |
| 7 | `prepared_by` | varchar(60) | required | '' |
| 8 | `created_at` | timestamptz | required | now() |
| 9 | `voided_at` | timestamptz |  |  |
| 10 | `void_reason` | varchar(200) | required | '' |

### `customer_receipts`  ·  10 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `rcv_no` | varchar(20) | unique, required |  |
| 3 | `customer_id` | bigint | FK → `customers`, required |  |
| 4 | `amount` | numeric(12,2) | required |  |
| 5 | `account_id` | bigint | FK → `ledger_accounts`, required |  |
| 6 | `reference` | varchar(60) | required | '' |
| 7 | `note` | varchar(200) | required | '' |
| 8 | `prepared_by` | varchar(60) | required | '' |
| 9 | `created_at` | timestamptz | required | now() |
| 10 | `voided_at` | timestamptz |  |  |
| 11 | `is_cheque` | boolean | required | false |

### `customers`  ·  6 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `name` | varchar(100) | required |  |
| 3 | `phone` | varchar(30) | unique, required |  |
| 4 | `address` | varchar(200) | required | '' |
| 5 | `grp` | varchar(10) | required | 'Regular' |
| 6 | `credit_limit` | numeric(12,2) | required | 0 |
| 7 | `note` | varchar(200) | required | '' |
| 8 | `is_active` | boolean | required | true |
| 9 | `created_at` | timestamptz | required | now() |
| 10 | `nid` | varchar(30) | required | '' |
| 11 | `personal_pct` | numeric(5,2) | required | 0 |
| 12 | `personal_depts` | int8[] |  |  |
| 13 | `personal_cap` | numeric(12,2) | required | 0 |

### `departments`  ·  5 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `name` | varchar(60) | unique, required |  |
| 3 | `is_active` | boolean | required | true |
| 4 | `points_rate` | numeric(3,2) | required | 1 |
| 5 | `kisti_allowed` | boolean | required | false |
| 6 | `auto_category_id` | bigint | unique |  |

### `drawer_sessions`  ·  5 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `cls_no` | varchar(20) | unique, required |  |
| 3 | `opened_at` | timestamptz | required | now() |
| 4 | `opened_by` | varchar(60) | required | '' |
| 5 | `open_expected` | numeric(12,2) | required |  |
| 6 | `open_counted` | numeric(12,2) | required |  |
| 7 | `open_reason` | varchar(200) | required | '' |
| 8 | `expected` | numeric(12,2) |  |  |
| 9 | `counted` | numeric(12,2) |  |  |
| 10 | `notes` | jsonb |  |  |
| 11 | `left_float` | numeric(12,2) |  |  |
| 12 | `to_safe` | numeric(12,2) |  |  |
| 13 | `reason` | varchar(200) | required | '' |
| 14 | `closed_by` | varchar(60) |  |  |
| 15 | `closed_at` | timestamptz |  |  |

### `expenses`  ·  14 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `exp_no` | varchar(20) | unique, required |  |
| 3 | `expense_date` | date | required |  |
| 4 | `category_id` | bigint | FK → `ledger_accounts`, required |  |
| 5 | `amount` | numeric(12,2) | required |  |
| 6 | `advance` | numeric(12,2) | required | 0 |
| 7 | `paid_on_create` | boolean | required |  |
| 8 | `paid_account_id` | bigint | FK → `ledger_accounts` |  |
| 9 | `paid_at` | timestamptz |  |  |
| 10 | `payee` | varchar(100) | required | '' |
| 11 | `note` | varchar(200) | required | '' |
| 12 | `receipt_ref` | varchar(50) | required | '' |
| 13 | `recurring_id` | bigint |  |  |
| 14 | `prepared_by` | varchar(60) | required | '' |
| 15 | `created_at` | timestamptz | required | now() |
| 16 | `voided_at` | timestamptz |  |  |
| 17 | `void_reason` | varchar(100) | required | '' |
| 18 | `dept_id` | bigint | FK → `departments` |  |

### `journal_entries`  ·  462 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `entry_date` | date | required |  |
| 3 | `doc_type` | varchar(20) | required |  |
| 4 | `doc_id` | bigint | required |  |
| 5 | `doc_no` | varchar(20) | required |  |
| 6 | `memo` | varchar(200) | required | '' |
| 7 | `reverses_id` | bigint | FK → `journal_entries`, unique |  |
| 8 | `prepared_by` | varchar(60) | required | '' |
| 9 | `created_at` | timestamptz | required | now() |

### `journal_lines`  ·  2,111 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `entry_id` | bigint | FK → `journal_entries`, required |  |
| 3 | `account_id` | bigint | FK → `ledger_accounts`, required |  |
| 4 | `debit` | numeric(14,2) | required | 0 |
| 5 | `credit` | numeric(14,2) | required | 0 |
| 6 | `party_type` | varchar(10) |  |  |
| 7 | `party_id` | bigint |  |  |
| 8 | `dept_id` | bigint | FK → `departments` |  |

### `ledger_accounts`  ·  45 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `code` | varchar(10) | unique, required |  |
| 3 | `name` | varchar(60) | unique, required |  |
| 4 | `type` | varchar(10) | required |  |
| 5 | `money_type` | varchar(10) |  |  |
| 6 | `pay_method` | varchar(10) | unique |  |
| 7 | `is_category` | boolean | required | false |
| 8 | `system` | boolean | required | false |
| 9 | `is_active` | boolean | required | true |

### `loan_moves`  ·  0 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `move_no` | varchar(20) | unique, required |  |
| 3 | `loan_id` | bigint | FK → `loans`, required |  |
| 4 | `kind` | varchar(5) | required |  |
| 5 | `principal` | numeric(12,2) | required | 0 |
| 6 | `interest` | numeric(12,2) | required | 0 |
| 7 | `account_id` | bigint | FK → `ledger_accounts`, required |  |
| 8 | `note` | varchar(200) | required | '' |
| 9 | `prepared_by` | varchar(60) | required | '' |
| 10 | `created_at` | timestamptz | required | now() |
| 11 | `voided_at` | timestamptz |  |  |

### `loans`  ·  0 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `lender` | varchar(100) | required |  |
| 3 | `phone` | varchar(30) | required | '' |
| 4 | `note` | varchar(200) | required | '' |
| 5 | `created_at` | timestamptz | required | now() |

### `opening_balances`  ·  1 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | smallint | PK | 1 |
| 2 | `lines` | jsonb | required |  |
| 3 | `prepared_by` | varchar(60) | required | '' |
| 4 | `confirmed_at` | timestamptz | required | now() |

### `other_income`  ·  0 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `inc_no` | varchar(20) | unique, required |  |
| 3 | `category_id` | bigint | FK → `ledger_accounts`, required |  |
| 4 | `account_id` | bigint | FK → `ledger_accounts`, required |  |
| 5 | `amount` | numeric(12,2) | required |  |
| 6 | `payer` | varchar(100) | required | '' |
| 7 | `note` | varchar(200) | required | '' |
| 8 | `prepared_by` | varchar(60) | required | '' |
| 9 | `created_at` | timestamptz | required | now() |
| 10 | `voided_at` | timestamptz |  |  |

### `owner_entries`  ·  2 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `own_no` | varchar(20) | unique, required |  |
| 3 | `kind` | varchar(3) | required |  |
| 4 | `account_id` | bigint | FK → `ledger_accounts`, required |  |
| 5 | `amount` | numeric(12,2) | required |  |
| 6 | `note` | varchar(200) | required | '' |
| 7 | `prepared_by` | varchar(60) | required | '' |
| 8 | `created_at` | timestamptz | required | now() |
| 9 | `voided_at` | timestamptz |  |  |

### `period_log`  ·  3 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | integer | PK | auto |
| 2 | `action` | varchar(10) | required |  |
| 3 | `locked_to` | date |  |  |
| 4 | `reason` | varchar(200) | required | '' |
| 5 | `prepared_by` | varchar(60) | required | '' |
| 6 | `created_at` | timestamptz | required | now() |

### `recon_marks`  ·  0 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `account_id` | bigint | PK, FK → `ledger_accounts` |  |
| 2 | `doc_type` | varchar(30) | PK |  |
| 3 | `doc_id` | bigint | PK |  |
| 4 | `reversal` | boolean | PK |  |
| 5 | `reconciliation_id` | bigint | FK → `reconciliations`, required |  |

### `reconciliations`  ·  1 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `rec_no` | varchar(20) | unique, required |  |
| 3 | `account_id` | bigint | FK → `ledger_accounts`, required |  |
| 4 | `statement_date` | date | required |  |
| 5 | `statement_balance` | numeric(14,2) | required |  |
| 6 | `ticked` | integer | required | 0 |
| 7 | `prepared_by` | varchar(60) | required | '' |
| 8 | `created_at` | timestamptz | required | now() |
| 9 | `undone_at` | timestamptz |  |  |

### `recurring_expenses`  ·  1 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `category_id` | bigint | FK → `ledger_accounts`, required |  |
| 3 | `amount` | numeric(12,2) | required |  |
| 4 | `payee` | varchar(100) | required | '' |
| 5 | `day_of_month` | smallint | required | 1 |
| 6 | `last_month` | date |  |  |
| 7 | `is_active` | boolean | required | true |

### `transfers`  ·  4 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `trf_no` | varchar(20) | unique, required |  |
| 3 | `from_id` | bigint | FK → `ledger_accounts`, required |  |
| 4 | `to_id` | bigint | FK → `ledger_accounts`, required |  |
| 5 | `amount` | numeric(12,2) | required |  |
| 6 | `fee` | numeric(12,2) | required | 0 |
| 7 | `note` | varchar(200) | required | '' |
| 8 | `prepared_by` | varchar(60) | required | '' |
| 9 | `created_at` | timestamptz | required | now() |
| 10 | `voided_at` | timestamptz |  |  |

### `vat_payments`  ·  0 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | bigint | PK |  |
| 2 | `pay_no` | varchar(20) | unique, required |  |
| 3 | `period` | date | required |  |
| 4 | `amount` | numeric(12,2) | required |  |
| 5 | `account_id` | bigint | FK → `ledger_accounts`, required |  |
| 6 | `challan` | varchar(50) | required | '' |
| 7 | `note` | varchar(200) | required | '' |
| 8 | `prepared_by` | varchar(60) | required | '' |
| 9 | `created_at` | timestamptz | required | now() |
| 10 | `voided_at` | timestamptz |  |  |

### `year_closes`  ·  0 rows

| # | Column | Type | Keys / rules | Default |
|---|---|---|---|---|
| 1 | `id` | integer | PK | auto |
| 2 | `year_end` | date | unique, required |  |
| 3 | `profit` | numeric(14,2) | required | 0 |
| 4 | `prepared_by` | varchar(60) | required | '' |
| 5 | `created_at` | timestamptz | required | now() |
