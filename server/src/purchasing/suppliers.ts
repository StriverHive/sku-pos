// Purchasing engine: the supplier list.
import type { Express } from 'express';
import { z } from 'zod';
import { pool } from '../core/db.js';

export function registerSuppliers(app: Express) {
  app.get('/api/suppliers', async (_req, res) => {
    res.json((await pool.query(`SELECT s.*, (SELECT max(r.created_at) FROM receipts r WHERE r.supplier_id = s.id) AS last_delivery
      FROM suppliers s ORDER BY s.name`)).rows);
  });

  app.post('/api/suppliers', async (req, res) => {
    const b = z.object({ name: z.string().trim().min(1).max(100), phone: z.string().trim().max(30).default(''), address: z.string().trim().max(200).default('') }).parse(req.body);
    res.status(201).json((await pool.query('INSERT INTO suppliers (name, phone, address) VALUES ($1, $2, $3) RETURNING *', [b.name, b.phone, b.address])).rows[0]);
  });
}
