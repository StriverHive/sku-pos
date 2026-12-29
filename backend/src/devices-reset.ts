// npm run devices:reset — every approved device was lost: turns Approved devices (and Scan as you shop, which needs it)
// off, so the system opens on this computer again. Turn Approved devices back on from Setup → Features.
import { pool } from './core/db.js';

await pool.query(`UPDATE shop_settings SET features = features || '{"device_lock": false, "scan_shop": false}'::jsonb`);
await pool.query(`UPDATE branches SET features = features - 'scan_shop'`);
await pool.query(`INSERT INTO feature_changes (feature, change, changed_by) VALUES ('device_lock', 'Turned off by devices:reset', 'server')`);
console.log('Approved devices is off. Open SKU POS and turn it on again in Setup → Features.');
await pool.end();
