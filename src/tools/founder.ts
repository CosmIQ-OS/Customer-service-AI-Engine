import { z } from 'zod';
import type { DB } from '../db/database.js';
import { listCustomers } from '../db/repositories/customers.js';
import { incomeSummary } from '../db/repositories/finance.js';
import { listServices } from '../db/repositories/services.js';
import type { LLMProvider } from '../llm/types.js';
import type { NextcloudTasks } from './nextcloud.js';

const search = z.string().trim().max(200).optional();
const commands = {
  find_customers: ['Search CRM customers by name, company, phone or email.', z.strictObject({ search })],
  find_invoices: ['Find invoices by number, client or payment status.', z.strictObject({ search, status: z.enum(['pending', 'paid']).optional() })],
  income_report: ['Income and outstanding balance. Optional inclusive YYYY-MM-DD receipt dates.', z.strictObject({ from: z.iso.date().optional(), to: z.iso.date().optional() })],
  service_catalog: ['Show the service catalog and availability.', z.strictObject({})],
  open_requests: ['Show open customer support requests.', z.strictObject({})],
  show_tasks: ['Read open tasks in the selected Nextcloud calendar.', z.strictObject({})],
  prepare_task: ['Preview a new Nextcloud task only when explicitly requested. Never confirm.', z.strictObject({ summary: z.string().trim().min(1).max(500), due: z.iso.date().optional() })],
} as const;

const money = (paise: number) => (paise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });

// The provider selects one allowlisted operation. Neither its prose nor any
// model-generated totals are returned. No retrieved records go to the model.
export async function runFounderCommand(
  db: DB, config: { model: string; llm: LLMProvider; tenantId: string },
  input: { text: string; calendar?: string }, adminId: string, tasks?: NextcloudTasks,
) {
  const result = await config.llm.chat({
    model: config.model, temperature: 0,
    messages: [
      { role: 'system', content: `Founder workspace. Today UTC: ${new Date().toISOString().slice(0, 10)}. Invoke exactly one matching function. Do not invent filters. No tool for unsupported actions or unclear requests. Never confirm a write.` },
      { role: 'user', content: input.text },
    ],
    tools: Object.entries(commands).map(([name, [description, schema]]) => ({ name, description, parameters: z.toJSONSchema(schema) })),
  });
  const calls = result.message.toolCalls;
  const unsupported = { reply: 'Ask for customers, invoices, income, services, open requests or a Nextcloud task. Use one request at a time.' };
  if (calls?.length !== 1) return unsupported;
  const { name, arguments: args } = calls[0];
  const lines = (heading: string, rows: string[]) => ({ reply: `${heading}\n${rows.join('\n') || 'No matching records.'}` });
  switch (name) {
    case 'find_customers': {
      const query = commands[name][1].parse(args);
      const { customers, total } = await listCustomers(db, { ...query, tenantId: config.tenantId, limit: 20, offset: 0 });
      return lines(`Customers · ${customers.length} of ${total}`, customers.map(c => [c.name, c.company, c.email, c.phone, c.status].filter(Boolean).join(' · ')));
    }
    case 'find_invoices': {
      const query = commands[name][1].parse(args);
      const { rows } = await db.query<{ quote_number: string; client_name: string; status: string; total_paise: number }>(
        `SELECT quote_number, client_name, status, total_paise FROM quotes WHERE quote_number LIKE 'INV-%'
         AND (client_name ILIKE $1 OR quote_number ILIKE $1) AND ($2::text IS NULL OR status = $2) ORDER BY id DESC LIMIT 20`,
        [`%${query.search ?? ''}%`, query.status ?? null]);
      return lines('Latest matching invoices · up to 20', rows.map(r => `${r.quote_number} · ${r.client_name} · ${money(r.total_paise)} · ${r.status}`));
    }
    case 'income_report': {
      const dates = commands[name][1].parse(args);
      if (dates.from && dates.to && dates.from > dates.to) return { reply: 'Start date must precede end date.' };
      const report = await incomeSummary(db, dates);
      return lines(`Receipts · ${dates.from ?? 'Beginning'} to ${dates.to ?? 'present'}`, [
        `Income: ${money(report.total_paise)} across ${report.entry_count} entries`,
        `From paid invoices: ${money(report.paid_paise)}`, `Outstanding (all dates): ${money(report.pending_paise)}`,
      ]);
    }
    case 'service_catalog':
      return lines('Service catalog', (await listServices(db)).map(s => `${s.name} · ${s.status} · ${money(s.base_price_paise)}`));
    case 'open_requests': {
      const { rows } = await db.query<{ id: number; subject: string }>("SELECT id, subject FROM chat_requests WHERE status='open' ORDER BY id DESC LIMIT 20");
      return lines('Latest open requests · up to 20', rows.map(r => `#${r.id} · ${r.subject}`));
    }
    case 'show_tasks':
    case 'prepare_task': {
      if (!tasks || !input.calendar) return { reply: 'Connect Nextcloud and select a task calendar below first.' };
      if (name === 'show_tasks') {
        const rows = await tasks.listTasks(input.calendar, 20);
        if (!Array.isArray(rows)) throw new Error('Unexpected calendar response');
        return lines('Open tasks · up to 20', rows.map(r => `${r.summary}${r.due ? ` · ${r.due}` : ''}`));
      }
      const fields = commands[name][1].parse(args);
      const preview = await tasks.planWrite(adminId, 'tasks_create_task', { ...fields, calendar: input.calendar });
      return { reply: 'Review the Nextcloud plan below. Nothing has been written.', preview };
    }
    default: return unsupported;
  }
}
