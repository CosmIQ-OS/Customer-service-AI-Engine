import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDatabase } from '../db/database.js';
import { createCustomer } from '../db/repositories/customers.js';
import { createProposal } from '../db/repositories/quotes.js';
import { MockLLMProvider } from '../llm/mock.js';
import { createSupportTools, runFounderCommand } from './index.js';
import { NextcloudTasks } from './nextcloud.js';

test('founder tools use stored business data and cannot be reached by the public support agent', async () => {
  const db = await openDatabase(':memory:');
  try {
    const config = { llm: new MockLLMProvider(), model: 'mock', tenantId: 'test' };
    const crm = await createCustomer(db, 'test', { name: 'Ada', company: 'Analytical' });
    await createCustomer(db, 'other', { name: 'Ada from another tenant' });
    const ask = (text: string) => runFounderCommand(db, config, { text }, '42');
    const result = await ask('Find customers: Ada');
    assert.match(result.reply, /Analytical/);
    assert.doesNotMatch(result.reply, /another tenant/);
    const invoice = await createProposal(db, { clientName: crm.name, customerId: crm.id, status: 'paid',
      items: [{ description: 'Support', quantity: 1, unitPricePaise: 12345 }] });
    assert.ok((await ask('Show paid invoices')).reply.includes(invoice.quote_number));
    assert.ok(!(await ask('Show pending invoices')).reply.includes(invoice.quote_number));
    assert.match((await ask('Income report')).reply, /123\.45/);
    assert.match((await ask('Add task: Contact Ada')).reply, /Connect Nextcloud/);
    for (const name of ['income_report', 'find_customers', 'find_invoices', 'show_tasks', 'prepare_task']) {
      assert.equal(createSupportTools().get(name), undefined);
    }
    const writes: unknown[] = [];
    const tasks = new NextcloudTasks({ authorization: Buffer.from('mock').toString('base64'), fetch: async (_url, init) => {
      const { id, method, params } = JSON.parse(String(init?.body));
      if (method === 'notifications/initialized') return new Response(null, { status: 202 });
      let result: Record<string, unknown>;
      if (method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: {tools: {}} };
      else if (params.name === 'tasks_list_calendars') result = { structuredContent: { calendars: [{path: '/work/', shared: false}] } };
      else {
        writes.push(params.arguments);
        result = { structuredContent: { requiresConfirmation: true, plan: 'Call Ada' } };
      }
      return Response.json({ jsonrpc: '2.0', id, result });
    } });
    const preview = await runFounderCommand(db, config, { text: 'Add task: Call Ada due 2027-01-10', calendar: '/work/' }, '42', tasks);
    assert.ok('preview' in preview && preview.preview?.planId);
    assert.deepEqual(writes, [{calendar: '/work/', summary: 'Call Ada', due: '2027-01-10'}]);
  } finally { await db.close(); }
});
