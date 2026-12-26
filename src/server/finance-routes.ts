import { Router } from 'express';
import { z } from 'zod';
import type { DBExecutor } from '../db/database.js';
import * as finance from '../db/repositories/finance.js';
import { asyncHandler } from './async-handler.js';

// Mount behind admin authentication at /api; e.g. app.use('/api', createFinanceRouter(db)).
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value, 'Use a valid YYYY-MM-DD date.');
const incomeSchema = z.object({ customerId: z.number().int().positive().max(2147483647).nullable().optional(),
  amountPaise: z.number().int().positive().max(100_000_000_000_000), currency: z.literal('INR').optional(), receivedAt: date,
  paymentMethod: z.string().max(100).optional(), reference: z.string().max(255).optional(), notes: z.string().max(10_000).optional() }).strict();
const patchSchema = incomeSchema.partial().refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
const querySchema = z.object({ from: date.optional(), to: date.optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).max(1_000_000).default(0) }).refine((v) => !v.from || !v.to || v.from <= v.to, 'from must be on or before to.');

async function referencesExist(db: DBExecutor, input: { customerId?: number | null }) {
  if (input.customerId != null && !(await db.queryOne('SELECT id FROM customers WHERE id = $1', [input.customerId]))) return 'Customer not found.';
  return undefined;
}

export function createFinanceRouter(db: DBExecutor): Router {
  const router = Router();
  router.get('/finance/summary', asyncHandler(async (req, res) => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    res.json(await finance.incomeSummary(db, parsed.data));
  }));
  router.get('/finance/incomes', asyncHandler(async (req, res) => {
    const parsed = querySchema.safeParse(req.query); if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    res.json(await finance.listIncomes(db, parsed.data));
  }));
  router.post('/finance/incomes', asyncHandler(async (req, res) => {
    const parsed = incomeSchema.safeParse(req.body); if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const error = await referencesExist(db, parsed.data); if (error) return res.status(422).json({ error });
    res.status(201).json(await finance.createIncome(db, parsed.data));
  }));
  router.patch('/finance/incomes/:id', asyncHandler(async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id) || id < 1 || id > 2147483647) return res.status(400).json({ error: 'Invalid income id.' });
    const parsed = patchSchema.safeParse(req.body); if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const error = await referencesExist(db, parsed.data); if (error) return res.status(422).json({ error });
    const updated = await finance.updateIncome(db, id, parsed.data); if (!updated) return res.status(404).json({ error: 'Income entry not found.' });
    res.json(updated);
  }));
  router.delete('/finance/incomes/:id', asyncHandler(async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id) || id < 1 || id > 2147483647) return res.status(400).json({ error: 'Invalid income id.' });
    if (!(await finance.deleteIncome(db, id))) return res.status(404).json({ error: 'Income entry not found.' }); res.status(204).end();
  }));
  return router;
}
