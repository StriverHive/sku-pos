# SKU POS

Point of sale, inventory, purchasing, accounting and customer management for a retail store.
React + TypeScript (Vite) frontend, Express + TypeScript backend, PostgreSQL.

## Project layout

```
frontend/        React app
  src/app/         entry, API client, styles
  src/components/  shared pieces (receipt, printouts)
  src/pages/       one folder per menu group: sales, purchasing, inventory, accounts, reports, setup
backend/         Express API
  src/<engine>/    core, catalog, inventory, sales, purchasing, settings, accounting, customers, offers
  tests/           API tests
database/        PostgreSQL tables, one file per engine (see database/README.md)
docs/            architecture.md, handover notes
```

See [docs/architecture.md](docs/architecture.md) for how the engines fit together.

## Running it

```
npm install
# backend/.env: DATABASE_URL=postgres://user:pass@localhost:5432/sku_pos, SHOP_CODE=XS, PORT=4000
npm run db:setup   # creates the database, the tables and a sample superstore
npm run db:reset   # wipes everything and rebuilds the sample shop
npm run db:restore -- sku-pos-2026-12-22_0910.dump   # back to a backup (stop the app first; today is saved before)
npm run dev        # API on :4000, app on http://localhost:5173
npm test           # API tests against a throwaway sku_pos_test database
npm start          # demo / shop mode: builds the app and serves everything on http://localhost:4000
```

Other devices on the same Wi-Fi (a tablet at the counter) can open http://<this PC's IP>:4000 while `npm start` runs.

Stock and cost are always counted in the smallest unit (a bottle). A carton of 24 shares the bottle's SKU:
receiving 10 cartons adds 240, selling 1 carton takes away 24.

Backups: while the app runs it saves a full copy of the database once a day in `backend/backups/` and keeps the newest 30
(`BACKUP_DIR`, `BACKUP_KEEP`, `AUTO_BACKUP=off` in `backend/.env`; `PG_BIN` if pg_dump is not found). Setup → Backups shows them and has "Back up now".
