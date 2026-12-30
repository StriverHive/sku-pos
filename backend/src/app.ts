// The API: each engine registers its own routes. Engines live in their own folders; their tables are in database/schema/.
import express from 'express';
import { pool, shop } from './core/db.js';
import { errorHandler } from './core/errors.js';
import { setCurrency } from './core/util.js';
import { registerAccounting } from './accounting/controller.js';
import { registerCatalog } from './catalog/routes.js';
import { registerImport } from './catalog/import.js';
import { registerLabels } from './catalog/labels.js';
import { registerReorder } from './purchasing/reorder.js';
import { registerPrices } from './catalog/prices.js';
import { registerSplit } from './purchasing/split.js';
import { registerAutomations } from './core/automations.js';
import { registerCustomers } from './customers/customers.js';
import { registerBatches } from './inventory/batches.js';
import { registerInventory } from './inventory/routes.js';
import { registerOffers } from './offers/routes.js';
import { registerPurchasing } from './purchasing/orders.js';
import { registerPayables } from './purchasing/payables.js';
import { registerSuppliers } from './purchasing/suppliers.js';
import { registerSales } from './sales/routes.js';
import { registerOffline } from './sales/offline.js';
import { registerSettings } from './settings/routes.js';
import { registerBackups, restoring } from './settings/backup.js';
import { registerFoundation } from './settings/foundation.js';
import { registerTransfers } from './inventory/transfers.js';
import { tillMiddleware } from './core/till.js';
import { registerHolds } from './sales/holds.js';
import { registerGuard } from './sales/guard.js';
import { registerPayments } from './sales/payments.js';
import { registerFeatures } from './settings/features.js';
import { registerCustomerPayments } from './customers/receipts.js';
import { registerRestricted } from './sales/restricted.js';
import { registerDisplay } from './sales/display.js';
import { registerScale } from './sales/scale.js';
import { deviceGate, registerDevices } from './core/devices.js';
import { registerBaskets } from './shop/baskets.js';
import { registerBranchMoney } from './accounting/branches.js';

export const app = express();
app.use(express.json({ limit: '1mb' })); // room for a payment QR picture
app.use(tillMiddleware);
app.use(deviceGate); // Setup → Features → Approved devices
app.use((_req, res, next) => { if (restoring) res.status(503).json({ error: 'A backup is being restored. Wait a minute, then reload' }); else next(); });

registerPurchasing(app);
registerPayables(app);
registerBatches(app);
registerAccounting(app);
registerCustomers(app);
registerOffers(app);
registerImport(app); // before Catalog: /api/products/import is not a product id
registerCatalog(app);
registerLabels(app);
registerReorder(app);
registerPrices(app);
registerSplit(app);
registerAutomations(app);
registerSales(app);
registerOffline(app);
registerHolds(app);
registerGuard(app);
registerPayments(app);
registerFeatures(app);
registerCustomerPayments(app);
registerRestricted(app);
registerDisplay(app);
registerScale(app);
registerDevices(app);
registerBaskets(app);
registerBranchMoney(app);
registerInventory(app);
registerSettings(app);
registerBackups(app);
registerFoundation(app);
registerTransfers(app);
registerSuppliers(app);

app.use(errorHandler);

// Currency for server messages; refreshed on every settings save.
pool.query('SELECT currency_symbol, currency_after, number_format, time_zone FROM shop_settings')
  .then((r) => { setCurrency(r.rows[0]); if (r.rows[0]?.time_zone) shop.tz = r.rows[0].time_zone; }).catch(() => {});
