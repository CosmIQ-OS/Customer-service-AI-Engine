import { UTC_NOW_SQL, type DBExecutor } from '../database.js';

export interface IncomeInput {
  customerId?: number | null;
  amountPaise: number;
  currency?: string;
  receivedAt: string;
  paymentMethod?: string;
  reference?: string;
  notes?: string;
}

export interface IncomeRecord {
  id: number; invoice_id: number | null; customer_id: number | null; amount_paise: number;
  currency: string; received_at: string; payment_method: string; reference: string; notes: string;
  created_at: string; updated_at: string;
}

function map(row: IncomeRecord): IncomeRecord {
  return { ...row, id: Number(row.id), invoice_id: row.invoice_id === null ? null : Number(row.invoice_id),
    customer_id: row.customer_id === null ? null : Number(row.customer_id), amount_paise: Number(row.amount_paise) };
}

export async function listIncomes(db: DBExecutor, input: { from?: string; to?: string; limit: number; offset: number }) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (input.from) { params.push(input.from); where.push(`received_at >= $${params.length}`); }
  if (input.to) { params.push(input.to); where.push(`received_at <= $${params.length}`); }
  const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await db.queryOne<{ count: number }>(`SELECT COUNT(*)::int AS count FROM income_ledger ${filter}`, params);
  const { rows } = await db.query<IncomeRecord>(
    `SELECT * FROM income_ledger ${filter} ORDER BY received_at DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, input.limit, input.offset]);
  return { incomes: rows.map(map), total: Number(total?.count ?? 0) };
}

export async function incomeSummary(db: DBExecutor, input: { from?: string; to?: string }) {
  const params: unknown[] = [];
  const where: string[] = [];
  if (input.from) { params.push(input.from); where.push(`i.received_at >= $${params.length}`); }
  if (input.to) { params.push(input.to); where.push(`i.received_at <= $${params.length}`); }
  const { rows } = await db.query<{ total_paise: number; entry_count: number; pending_paise: number; paid_paise: number }>(
    `SELECT COALESCE(SUM(i.amount_paise), 0)::bigint AS total_paise, COUNT(*)::int AS entry_count,
       COALESCE(SUM(i.amount_paise) FILTER (WHERE i.invoice_id IS NOT NULL), 0)::bigint AS paid_paise,
       (SELECT COALESCE(SUM(total_paise), 0)::bigint FROM quotes WHERE status='pending' AND quote_number LIKE 'INV-%') AS pending_paise
     FROM income_ledger i ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`, params);
  const byMonth = await db.query<{ month: string; total_paise: number }>(
    `SELECT substr(i.received_at, 1, 7) AS month, SUM(i.amount_paise)::bigint AS total_paise
     FROM income_ledger i ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     GROUP BY substr(i.received_at, 1, 7) ORDER BY month DESC LIMIT 24`, params);
  return { ...rows[0], by_month: byMonth.rows.map((r) => ({ ...r, total_paise: Number(r.total_paise) })) };
}

export async function createIncome(db: DBExecutor, input: IncomeInput): Promise<IncomeRecord> {
  const row = await db.queryOne<IncomeRecord>(
    `INSERT INTO income_entries (customer_id, amount_paise, currency, received_at, payment_method, reference, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *, NULL::int AS invoice_id`,
    [input.customerId ?? null, input.amountPaise, input.currency ?? 'INR', input.receivedAt,
      input.paymentMethod ?? '', input.reference ?? '', input.notes ?? '']);
  return map(row!);
}

export async function updateIncome(db: DBExecutor, id: number, input: Partial<IncomeInput>): Promise<IncomeRecord | undefined> {
  const fields: Array<[keyof IncomeInput, string]> = [ ['customerId','customer_id'], ['amountPaise','amount_paise'],
    ['currency','currency'], ['receivedAt','received_at'], ['paymentMethod','payment_method'], ['reference','reference'], ['notes','notes'] ];
  const updates = fields.filter(([key]) => input[key] !== undefined);
  if (!updates.length) return getIncome(db, id);
  const params: unknown[] = updates.map(([key]) => input[key]); params.push(id);
  const sets = updates.map(([, column], i) => `${column} = $${i + 1}`);
  const row = await db.queryOne<IncomeRecord>(`UPDATE income_entries SET ${sets.join(', ')}, updated_at = ${UTC_NOW_SQL} WHERE id = $${params.length} RETURNING *, NULL::int AS invoice_id`, params);
  return row ? map(row) : undefined;
}

async function getIncome(db: DBExecutor, id: number) {
  const row = await db.queryOne<IncomeRecord>('SELECT * FROM income_ledger WHERE id = $1', [id]);
  return row ? map(row) : undefined;
}

export async function deleteIncome(db: DBExecutor, id: number): Promise<boolean> {
  const result = await db.query('DELETE FROM income_entries WHERE id = $1', [id]); return result.rowCount > 0;
}
