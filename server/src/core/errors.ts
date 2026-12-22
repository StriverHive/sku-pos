// One place that turns thrown errors into JSON answers for the screens.
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { StockError } from '../inventory/stock.js';
import { HttpError } from './util.js';

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message, ...err.extra });
  if (err instanceof StockError) return void res.status(409).json({ error: err.message });
  if (err instanceof z.ZodError) return void res.status(400).json({ error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
  const pgErr = err as { code?: string; detail?: string; constraint?: string };
  if (pgErr.code === '23505') return void res.status(409).json({ error: `Already exists: ${pgErr.detail ?? pgErr.constraint}` });
  if (pgErr.code === '23503') return void res.status(409).json({ error: 'It is still in use, or refers to something missing' });
  if (pgErr.code === '23514') return void res.status(400).json({ error: `Rejected by rule ${pgErr.constraint}` });
  console.error(err);
  res.status(500).json({ error: 'Server error' });
}
