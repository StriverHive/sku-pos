// The API: each engine registers its own routes. Engines live in their own folders; their tables are in database/schema/.
import express from 'express';
import { pool } from './core/db.js';
import { errorHandler } from './core/errors.js';
import { setCurrency } from './core/util.js';
import { registerAccounting } from './accounting/controller.js';
import { registerCatalog } from './catalog/routes.js';
import { registerCustomers } from './customers/customers.js';
import { registerBatches } from './inventory/batches.js';
import { registerInventory } from './inventory/routes.js';
import { registerOffers } from './offers/routes.js';
import { registerPurchasing } from './purchasing/orders.js';
import { registerPayables } from './purchasing/payables.js';
import { registerSuppliers } from './purchasing/suppliers.js';
import { registerSales } from './sales/routes.js';
import { registerSettings } from './settings/routes.js';

export const app = express();
app.use(express.json());

registerPurchasing(app);
registerPayables(app);
registerBatches(app);
registerAccounting(app);
registerCustomers(app);
registerOffers(app);
registerCatalog(app);
registerSales(app);
registerInventory(app);
registerSettings(app);
registerSuppliers(app);

app.use(errorHandler);

// Currency for server messages; refreshed on every settings save.
pool.query('SELECT currency_symbol, currency_after, number_format FROM shop_settings').then((r) => setCurrency(r.rows[0])).catch(() => {});
