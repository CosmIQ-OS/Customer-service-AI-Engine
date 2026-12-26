import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { openDatabase, type DB } from '../db/database.js';
import { createCrmRouter } from './crm-routes.js';
import { createFinanceRouter } from './finance-routes.js';
import { createProposal, updateInvoiceStatus } from '../db/repositories/quotes.js';

describe('CRM and finance routes', () => {
  let db: DB;
  let server: Server;
  let base: string;

  before(async () => {
    db = await openDatabase(':memory:');
    const app = express();
    app.use(express.json());
    app.use(createCrmRouter(db, 'test'));
    app.use(createFinanceRouter(db));
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server.closeAllConnections();
    server.close();
    await db.close();
  });

  it('validates, paginates, searches, updates, and returns customer invoice summary', async () => {
    const invalid = await fetch(`${base}/customers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '' }) });
    assert.equal(invalid.status, 400);
    const created = await fetch(`${base}/customers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada Lovelace', email: 'ada@example.test', company: 'Analytical' }) });
    assert.equal(created.status, 201);
    const customer = await created.json() as { id: number };
    const found = await fetch(`${base}/customers?search=ada&limit=1`);
    assert.equal((await found.json() as { total: number }).total, 1);
    const updated = await fetch(`${base}/customers/${customer.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'inactive' }) });
    assert.equal(updated.status, 200);
    const detail = await fetch(`${base}/customers/${customer.id}`);
    const body = await detail.json() as { status: string; invoice_summary: { invoice_count: number } };
    assert.equal(body.status, 'inactive');
    assert.equal(body.invoice_summary.invoice_count, 0);
  });

  it('records positive income, summarizes it by period, and rejects invalid or missing references', async () => {
    const customer = await db.queryOne<{ id: number }>("SELECT id FROM customers WHERE email = 'ada@example.test'");
    assert.ok(customer);
    const bad = await fetch(`${base}/finance/incomes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amountPaise: 0, receivedAt: '2026-01-10' }) });
    assert.equal(bad.status, 400);
    const missing = await fetch(`${base}/finance/incomes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amountPaise: 2500, receivedAt: '2026-01-10', customerId: 99999 }) });
    assert.equal(missing.status, 422);
    const created = await fetch(`${base}/finance/incomes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amountPaise: 2500, receivedAt: '2026-01-10', customerId: customer.id, paymentMethod: 'bank transfer' }) });
    assert.equal(created.status, 201);
    const summary = await fetch(`${base}/finance/summary?from=2026-01-01&to=2026-01-31`);
    assert.deepEqual(await summary.json(), { total_paise: 2500, paid_paise: 0, pending_paise: 0, entry_count: 1, by_month: [{ month: '2026-01', total_paise: 2500 }] });
  });

  it('counts one receipt per paid invoice, even after retries, and reverses reopened invoices', async () => {
    const invoice = await createProposal(db, { clientName: 'Example', status: 'pending',
      items: [{ description: 'Delivery', quantity: 2, unitPricePaise: 1250, lineTotalPaise: 1 }] });
    const summary = async () => (await (await fetch(`${base}/finance/summary`)).json()) as { paid_paise: number; pending_paise: number };
    assert.equal((await summary()).pending_paise, 2500);
    for (let n = 0; n < 2; n++) await updateInvoiceStatus(db, invoice.id, 'paid');
    assert.equal((await summary()).paid_paise, 2500);
    const ledger = await (await fetch(`${base}/finance/incomes`)).json() as { incomes: { invoice_id: number }[] };
    assert.equal(ledger.incomes.filter((i) => i.invoice_id === invoice.id).length, 1);
    await updateInvoiceStatus(db, invoice.id, 'pending');
    assert.equal((await summary()).paid_paise, 0);
  });
});
