# Architecture

SKU POS is one Express API (`server/`) and one React app (`client/`) on a PostgreSQL database.
Money is stored in 1/100 units (paisa, cents); stock in the smallest unit (a bottle, a piece).

## Server engines (`server/src/`)

Each engine is a folder with its own routes, logic and `schema.sql`. `app.ts` only registers them.

| Folder | What it does |
|---|---|
| `core/` | Database pool and transactions, shared helpers (ids, money, currency), error answers |
| `catalog/` | Categories (any depth), attributes, units, products and variants, SKU building |
| `inventory/` | Every stock movement (append-only), adjustments and counts, batches with expiry (FEFO), price history |
| `sales/` | The till (`createSale`), sales history, returns and exchanges, dashboard |
| `purchasing/` | Suppliers, purchase orders, goods received, supplier bills, payments, advances and returns |
| `settings/` | Shop details, currency, shop-wide rules |
| `accounting/` | Double-entry books built from documents, cash and bank, expenses, loans, VAT, reports, closing months |
| `customers/` | Customers, loyalty points, due reminders, installments, customer reports |
| `offers/` | Offer pricing engine (best offer per line, bill offers, promo codes) and its routes |

Rules that hold everywhere:

- **Documents first, books second.** A sale, receipt or payment is saved as a document; `accounting/postings.ts`
  turns each document into journal lines. `rebuildBooks` can replay every document, so the books never drift.
- **Stock only moves through `inventory/stock.ts`** (`moveStock`), which writes a permanent stock movement.
- **Every shop rule lives in the database** (`shop_settings`, departments) and is set in Setup, never hard-coded.

## Database setup

`migrate.ts` creates the base tables of a new shop from the engine schema files in this order:
catalog, settings, purchasing, sales, inventory (later tables point at earlier ones). Then
`accounting/postings.ts → installAccounting` runs the accounting, customers and offers schemas. Those are
written to run again safely (`IF NOT EXISTS`), which is how an existing shop gets new features.

## Client (`client/src/`)

- `app/`: `main.tsx` (sidebar menu and routing), `api.ts` (API calls, shared types, money formatting), `style.css`
- `components/`: pieces used by many pages (receipt, printable documents, date-period picker)
- `pages/<menu group>/`: one folder per sidebar group: sales, purchasing, inventory, accounts, reports, setup

## Tests

`server/tests/app.test.ts` builds a fresh `<database>_test`, seeds a sample month of trading and checks
every engine through the API, including that the books balance.
