# Architecture

SKU POS is one Express API (`backend/`) and one React app (`frontend/`) on a PostgreSQL database (`database/`).
Money is stored in 1/100 units (paisa, cents); stock in the smallest unit (a bottle, a piece).

## Backend engines (`backend/src/`)

Each engine is a folder with its own routes and logic; its tables are in `database/schema/<engine>.sql`. `app.ts` only registers the engines.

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

`backend/src/migrate.ts` creates the base tables of a new shop from `database/schema/` in this order:
catalog, settings, purchasing, sales, inventory (later tables point at earlier ones). Then
`accounting/postings.ts → installAccounting` runs `accounting.sql`, `customers.sql` and `offers.sql`. Those are
written to run again safely (`IF NOT EXISTS`), which is how an existing shop gets new features.

## Frontend (`frontend/src/`)

- `app/`: `main.tsx` (sidebar menu and routing), `api.ts` (API calls, shared types, money formatting), `style.css`
- `components/`: pieces used by many pages (receipt, printable documents, date-period picker)
- `pages/<menu group>/`: one folder per sidebar group: sales, purchasing, inventory, accounts, reports, setup

## Tests

`backend/tests/app.test.ts` builds a fresh `<database>_test`, seeds a sample month of trading and checks
every engine through the API, including that the books balance.
