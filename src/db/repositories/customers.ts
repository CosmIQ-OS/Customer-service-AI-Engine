import { UTC_NOW_SQL, type DBExecutor } from '../database.js';

export type CustomerStatus = 'active' | 'inactive';

export interface CustomerInput {
  name: string;
  company?: string;
  email?: string;
  phone?: string;
  notes?: string;
  status?: CustomerStatus;
  source?: string;
}

export interface CustomerRecord extends Required<CustomerInput> {
  id: number;
  tenant_id: string;
  created_at: string;
  updated_at: string;
}

const fields: Array<[keyof CustomerInput, string]> = [
  ['name', 'name'], ['company', 'company'], ['email', 'email'], ['phone', 'phone'],
  ['notes', 'notes'], ['status', 'status'], ['source', 'source'],
];

function map(row: CustomerRecord): CustomerRecord {
  return { ...row, id: Number(row.id) };
}

export async function listCustomers(db: DBExecutor, input: {
  tenantId: string; search?: string; status?: CustomerStatus; limit: number; offset: number;
}): Promise<{ customers: CustomerRecord[]; total: number }> {
  const values: unknown[] = [input.tenantId];
  const where = ['tenant_id = $1'];
  if (input.status) { values.push(input.status); where.push(`status = $${values.length}`); }
  if (input.search) {
    values.push(`%${input.search}%`);
    where.push(`(name ILIKE $${values.length} OR company ILIKE $${values.length} OR email ILIKE $${values.length} OR phone ILIKE $${values.length})`);
  }
  const filter = where.join(' AND ');
  const count = await db.queryOne<{ total: number }>(`SELECT COUNT(*)::int AS total FROM customers WHERE ${filter}`, values);
  const { rows } = await db.query<CustomerRecord>(
    `SELECT * FROM customers WHERE ${filter} ORDER BY updated_at DESC, id DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, input.limit, input.offset],
  );
  return { customers: rows.map(map), total: Number(count?.total ?? 0) };
}

export async function getCustomer(db: DBExecutor, tenantId: string, id: number) {
  const row = await db.queryOne<CustomerRecord>('SELECT * FROM customers WHERE tenant_id = $1 AND id = $2', [tenantId, id]);
  if (!row) return undefined;
  const customer = map(row);
  const invoiceSummary = await db.queryOne<{ invoice_count: number; invoiced_paise: number; paid_paise: number }>(
    `SELECT COUNT(*)::int AS invoice_count, COALESCE(SUM(total_paise), 0)::bigint AS invoiced_paise,
       COALESCE(SUM(total_paise) FILTER (WHERE status = 'paid'), 0)::bigint AS paid_paise
     FROM quotes WHERE customer_id = $1 AND quote_number LIKE 'INV-%'`, [id]);
  const { rows: intakes } = await db.query<Record<string, unknown>>(
    `SELECT id, channel, company_name, status, created_at, updated_at FROM service_intakes
     WHERE tenant_id = $1 AND ((email <> '' AND lower(email) = lower($2)) OR
       (external_user_id <> '' AND external_user_id = $3) OR (company_name <> '' AND lower(company_name) = lower($4)))
     ORDER BY updated_at DESC, id DESC LIMIT 10`, [tenantId, customer.email, customer.phone, customer.company || customer.name]);
  const { rows: conversations } = await db.query<Record<string, unknown>>(
    `SELECT s.id, s.channel, s.external_user_id, s.created_at, s.updated_at
     FROM sessions s WHERE s.external_user_id <> '' AND (s.external_user_id = $1 OR s.external_user_id = $2)
     ORDER BY s.updated_at DESC, s.id DESC LIMIT 10`, [customer.phone, customer.email]);
  return { ...customer, invoice_summary: {
    invoice_count: Number(invoiceSummary?.invoice_count ?? 0),
    invoiced_paise: Number(invoiceSummary?.invoiced_paise ?? 0),
    paid_paise: Number(invoiceSummary?.paid_paise ?? 0),
  }, recent_intakes: intakes, recent_conversations: conversations };
}

export async function createCustomer(db: DBExecutor, tenantId: string, input: CustomerInput): Promise<CustomerRecord> {
  const row = await db.queryOne<CustomerRecord>(
    `INSERT INTO customers (tenant_id, name, company, email, phone, notes, status, source)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [tenantId, input.name, input.company ?? '', input.email ?? '', input.phone ?? '', input.notes ?? '', input.status ?? 'active', input.source ?? '']);
  return map(row!);
}

export async function updateCustomer(db: DBExecutor, tenantId: string, id: number, input: Partial<CustomerInput>): Promise<CustomerRecord | undefined> {
  const updates = fields.filter(([key]) => input[key] !== undefined);
  if (!updates.length) return getCustomerRecord(db, tenantId, id);
  const params: unknown[] = updates.map(([key]) => input[key]);
  params.push(tenantId, id);
  const sets = updates.map(([, column], index) => `${column} = $${index + 1}`);
  const row = await db.queryOne<CustomerRecord>(
    `UPDATE customers SET ${sets.join(', ')}, updated_at = ${UTC_NOW_SQL} WHERE tenant_id = $${params.length - 1} AND id = $${params.length} RETURNING *`, params);
  return row ? map(row) : undefined;
}

async function getCustomerRecord(db: DBExecutor, tenantId: string, id: number) {
  const row = await db.queryOne<CustomerRecord>('SELECT * FROM customers WHERE tenant_id = $1 AND id = $2', [tenantId, id]);
  return row ? map(row) : undefined;
}

export async function deleteCustomer(db: DBExecutor, tenantId: string, id: number): Promise<boolean> {
  const result = await db.query('DELETE FROM customers WHERE tenant_id = $1 AND id = $2', [tenantId, id]);
  return result.rowCount > 0;
}
