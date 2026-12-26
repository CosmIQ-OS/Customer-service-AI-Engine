import { Router } from 'express';
import { z } from 'zod';
import type { DBExecutor } from '../db/database.js';
import * as customers from '../db/repositories/customers.js';
import { asyncHandler } from './async-handler.js';

// Mount behind admin authentication at /api; e.g. app.use('/api', createCrmRouter(db)).
const customerSchema = z.object({
  name: z.string().trim().min(1).max(255), company: z.string().max(255).optional(),
  email: z.string().email().max(255).or(z.literal('')).optional(), phone: z.string().max(80).optional(),
  notes: z.string().max(10_000).optional(), status: z.enum(['active', 'inactive']).optional(), source: z.string().max(100).optional(),
}).strict();
const patchSchema = customerSchema.partial().refine((data) => Object.keys(data).length > 0, 'Provide at least one field.');
const pageSchema = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  search: z.string().max(200).optional(), status: z.enum(['active', 'inactive']).optional() });

export function createCrmRouter(db: DBExecutor, tenantId = 'default'): Router {
  const router = Router();
  router.get('/customers', asyncHandler(async (req, res) => {
    const parsed = pageSchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    res.json(await customers.listCustomers(db, { ...parsed.data, tenantId }));
  }));
  router.post('/customers', asyncHandler(async (req, res) => {
    const parsed = customerSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    res.status(201).json(await customers.createCustomer(db, tenantId, parsed.data));
  }));
  router.get('/customers/:id', asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1 || id > 2147483647) return res.status(400).json({ error: 'Invalid customer id.' });
    const customer = await customers.getCustomer(db, tenantId, id);
    if (!customer) return res.status(404).json({ error: 'Customer not found.' });
    res.json(customer);
  }));
  router.patch('/customers/:id', asyncHandler(async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id) || id < 1 || id > 2147483647) return res.status(400).json({ error: 'Invalid customer id.' });
    const parsed = patchSchema.safeParse(req.body); if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const updated = await customers.updateCustomer(db, tenantId, id, parsed.data);
    if (!updated) return res.status(404).json({ error: 'Customer not found.' }); res.json(updated);
  }));
  router.delete('/customers/:id', asyncHandler(async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id) || id < 1 || id > 2147483647) return res.status(400).json({ error: 'Invalid customer id.' });
    if (!(await customers.deleteCustomer(db, tenantId, id))) return res.status(404).json({ error: 'Customer not found.' });
    res.status(204).end();
  }));
  return router;
}
