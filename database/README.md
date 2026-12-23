# Database

PostgreSQL. One SQL file per backend engine in `schema/`.

| File | Tables |
|---|---|
| `catalog.sql` | categories, attributes and values, units, products, variants |
| `settings.sql` | shop settings, document numbering |
| `purchasing.sql` | suppliers, purchase orders, goods received, supplier bills, payments, refunds, returns |
| `sales.sql` | sales and lines, returns and exchanges |
| `inventory.sql` | stock movements (permanent), adjustments, batches and expiry, price changes |
| `accounting.sql` | chart of accounts, journal, money accounts, expenses, loans, VAT, departments, closing |
| `customers.sql` | customers, loyalty points, reminders, installment plans |
| `offers.sql` | offers, promo codes, customer groups, offers given on bills |

How they run (`backend/src/migrate.ts`):

1. A new database gets `catalog`, `settings`, `purchasing`, `sales`, `inventory`, in that order, because later
   tables point at earlier ones.
2. Every start then runs `accounting`, `customers`, `offers`. These only add what is missing
   (`IF NOT EXISTS`), which is how an existing shop picks up new features without losing data.

Commands, from the project folder: `npm run db:setup` (new database with a sample shop),
`npm run db:reset` (wipe and rebuild the sample shop; deletes all data).

Full guide: what every table holds, how they connect and the rules the database enforces: [docs/database.md](../docs/database.md).
