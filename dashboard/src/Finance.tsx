import { useCallback, useState, type FormEvent } from 'react';
import { api } from './api';
import { fetchCustomers, loadPages, money, RecordDialog, RecordTable, useRecords } from './Customers';
import './styles/finance-crm.css';

interface Income {
  id: number;
  customer_id: number | null;
  customer_name?: string | null;
  invoice_id: number | null;
  invoice_number?: string | null;
  invoice_status?: string | null;
  invoice_amount_paise?: number | null;
  amount_paise: number;
  received_at: string;
  payment_method: string;
  reference: string;
  notes: string;
}

interface Summary {
  total_paise: number;
  entry_count: number;
  pending_paise: number;
  paid_paise: number;
  by_month: { month: string; total_paise: number }[];
}

interface Ledger {
  summary: Summary;
  rows: Income[];
}

async function fetchLedger(period: string, signal: AbortSignal): Promise<Ledger> {
  const [summary, rows] = await Promise.all([
    api<Summary>(`/api/finance/summary${period ? `?${period}` : ''}`, { signal }),
    loadPages<Income>(async (limit, offset) => {
      const query = new URLSearchParams(period);
      query.set('limit', String(limit));
      query.set('offset', String(offset));
      const { incomes, total } = await api<{ incomes: Income[]; total: number }>(`/api/finance/incomes?${query}`, { signal });
      return { rows: incomes, total };
    }),
  ]);
  return { summary, rows };
}

function invoiceLabel(row: Income) {
  return row.invoice_id == null ? '' : row.invoice_number || `#${row.invoice_id}`;
}

function csvCell(value: string | number | null | undefined) {
  const text = String(value ?? '');
  // Quoting alone doesn't stop spreadsheets from evaluating a cell as a formula.
  const safe = /^\s*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

function exportLedger(rows: Income[]) {
  const records = [
    ['Received date', 'Customer', 'Source', 'Invoice', 'Amount (INR)', 'Payment method', 'Reference', 'Notes'],
    ...rows.map((row) => [
      row.received_at, row.customer_name, row.invoice_id == null ? 'Manual' : 'Paid invoice', invoiceLabel(row),
      (row.amount_paise / 100).toFixed(2), row.payment_method, row.reference, row.notes,
    ]),
  ];
  const csv = records.map((record) => record.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'income-ledger.csv';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function PeriodSummary({ summary }: { summary: Summary }) {
  return <>
    <div className="fcrm-summary">
      <div><span className="fcrm-eyebrow">Total income</span><strong>{money(summary.total_paise)}</strong></div>
      <div><span className="fcrm-eyebrow">Ledger entries</span><strong>{summary.entry_count}</strong></div>
      <div><span className="fcrm-eyebrow">Paid invoices</span><strong>{money(summary.paid_paise)}</strong></div>
      <div><span className="fcrm-eyebrow">Pending invoices · all dates</span><strong>{money(summary.pending_paise)}</strong></div>
    </div>
    {summary.by_month.length > 0 && <details className="fcrm-months">
      <summary>Monthly income</summary>
      <ul className="fcrm-activity">{summary.by_month.map((row) => (
        <li key={row.month}><time dateTime={row.month}>{row.month}</time><strong>{money(row.total_paise)}</strong></li>
      ))}</ul>
    </details>}
  </>;
}

function localDate() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function IncomeForm({ entry, onClose, onSaved }: {
  entry: Income | null; onClose: () => void; onSaved: (message: string) => void;
}) {
  const { data: customers, error: customerError, reload } = useRecords(fetchCustomers);
  const [form, setForm] = useState(() => ({
    customerId: String(entry?.customer_id ?? ''), amount: entry ? (entry.amount_paise / 100).toFixed(2) : '',
    receivedAt: entry?.received_at ?? localDate(), paymentMethod: entry?.payment_method ?? '',
    reference: entry?.reference ?? '', notes: entry?.notes ?? '',
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save(event: FormEvent) {
    event.preventDefault();
    if (entry?.invoice_id != null || saving) return;
    const amountPaise = Math.round(Number(form.amount) * 100);
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || amountPaise > 100_000_000_000_000) {
      setError('Enter a positive amount within the allowed range.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await api(entry ? `/api/finance/incomes/${entry.id}` : '/api/finance/incomes', {
        method: entry ? 'PATCH' : 'POST',
        body: JSON.stringify({
          customerId: form.customerId ? Number(form.customerId) : null,
          amountPaise, currency: 'INR', receivedAt: form.receivedAt, paymentMethod: form.paymentMethod,
          reference: form.reference, notes: form.notes,
        }),
      });
      onSaved(entry ? 'Income entry updated.' : 'Income recorded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save income entry.');
      setSaving(false);
    }
  }

  return <RecordDialog title={entry ? 'Edit manual income' : 'Record manual income'} busy={saving} onClose={onClose}>
    <p className="fcrm-muted">Paid invoices are recorded automatically. Enter other payments here.</p>
    <form onSubmit={save}>
      <fieldset className="fcrm-form" disabled={saving}>
        <label className="fcrm-wide">Customer (optional)
          <select disabled={!customers} value={form.customerId} onChange={(e) => setForm({ ...form, customerId: e.target.value })}>
            <option value="">{customers || customerError ? 'No customer linked' : 'Loading customers…'}</option>
            {entry?.customer_id != null && !customers?.some((row) => row.id === entry.customer_id) && (
              <option value={entry.customer_id}>{entry.customer_name || `Customer #${entry.customer_id}`}</option>
            )}
            {customers?.map((customer) => <option key={customer.id} value={customer.id}>
              {customer.name}{customer.company ? ` · ${customer.company}` : ''} · #{customer.id}
            </option>)}
          </select>
        </label>
        {customerError && <div className="fcrm-alert fcrm-wide" role="alert">Could not load customers. <button type="button" className="btn secondary btn-sm" onClick={reload}>Retry</button></div>}
        <label>Amount (INR)<input required type="number" min="0.01" max="1000000000000" step="0.01" inputMode="decimal"
          value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></label>
        <label>Received date<input required type="date" value={form.receivedAt} onChange={(e) => setForm({ ...form, receivedAt: e.target.value })} /></label>
        <label>Payment method<input maxLength={100} placeholder="Bank transfer, UPI, cash…" value={form.paymentMethod} onChange={(e) => setForm({ ...form, paymentMethod: e.target.value })} /></label>
        <label>Reference<input maxLength={255} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></label>
        <label className="fcrm-wide">Notes<textarea rows={3} maxLength={10000} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
        {error && <div className="fcrm-wide fcrm-alert" role="alert">{error}</div>}
        <div className="fcrm-wide fcrm-actions"><button type="submit" className="btn primary">
          {saving ? 'Saving…' : entry ? 'Save changes' : 'Record income'}
        </button></div>
      </fieldset>
    </form>
  </RecordDialog>;
}

export function Finance() {
  const [query, setQuery] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [dialog, setDialog] = useState<{ entry: Income | null } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState('');

  const dates = new URLSearchParams();
  if (from) dates.set('from', from);
  if (to) dates.set('to', to);
  const period = dates.toString();
  const invalidPeriod = Boolean(from && to && from > to);
  const load = useCallback((signal: AbortSignal) => {
    return invalidPeriod ? Promise.resolve(null) : fetchLedger(period, signal);
  }, [period, invalidPeriod]);
  const { data: ledger, error, setError, reload } = useRecords(load);

  function changed(text: string) {
    setDialog(null);
    setMessage(text);
    reload();
  }

  async function remove(row: Income) {
    if (row.invoice_id != null || !window.confirm(`Delete the manual payment of ${money(row.amount_paise)} received on ${row.received_at}?`)) return;
    setDeleting(true);
    setError('');
    setMessage('');
    try {
      await api(`/api/finance/incomes/${row.id}`, { method: 'DELETE' });
      changed('Income entry deleted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete income entry.');
    } finally {
      setDeleting(false);
    }
  }

  const search = query.trim().toLowerCase();
  const filtered = (ledger?.rows ?? []).filter((row) => !search ||
    [row.customer_name, invoiceLabel(row), row.reference, row.payment_method, row.notes, row.invoice_id == null ? 'manual' : 'paid invoice']
      .some((value) => value?.toLowerCase().includes(search)));

  return <section className="card fcrm" aria-labelledby="finance-heading">
    <header className="fcrm-head">
      <div>
        <p className="fcrm-eyebrow">Finance</p>
        <h2 id="finance-heading">Income ledger</h2>
        <p className="fcrm-muted">Paid invoices appear automatically as read-only entries.</p>
      </div>
      <button type="button" className="btn primary" disabled={!ledger || deleting} onClick={() => setDialog({ entry: null })}>+ Record income</button>
    </header>
    {error && <div className="fcrm-alert" role="alert">{error} <button type="button" className="btn secondary btn-sm" onClick={reload}>Reload</button></div>}
    {message && <div className="fcrm-success" role="status">{message}</div>}
    {dialog && ledger && <IncomeForm entry={dialog.entry} onClose={() => setDialog(null)} onSaved={changed} />}
    <div className="fcrm-toolbar">
      <label>From<input type="date" max={to || undefined} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label>To<input type="date" min={from || undefined} value={to} onChange={(e) => setTo(e.target.value)} /></label>
      <button type="button" className="btn secondary" disabled={!period} onClick={() => { setFrom(''); setTo(''); }}>All dates</button>
      <button type="button" className="btn secondary" disabled={!ledger || deleting} onClick={reload}>Refresh ledger</button>
    </div>
    {invalidPeriod ? <p className="fcrm-alert" role="alert">The start date must be on or before the end date.</p> : !ledger ? (
      !error && <p className="fcrm-state" role="status">Loading income ledger…</p>
    ) : <>
      <PeriodSummary summary={ledger.summary} />
      <div className="fcrm-toolbar">
        <label className="fcrm-search">Search ledger<input type="search" placeholder="Customer, invoice, reference, method…" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <span className="fcrm-muted" aria-live="polite">{filtered.length} of {ledger.rows.length} entries</span>
        <button type="button" className="btn secondary" disabled={!filtered.length} onClick={() => exportLedger(filtered)}>Export CSV</button>
      </div>
      {!filtered.length ? <p className="fcrm-state">{search || period ? 'No entries match your filters.' : 'No income recorded yet.'}</p> : (
        <RecordTable key={search} label="Income ledger" columns={['Received', 'Customer', 'Invoice', 'Amount (INR)', 'Payment', 'Reference', 'Actions']} rows={filtered} cells={(row) => <>
          <td><time dateTime={row.received_at}>{row.received_at}</time></td>
          <td>{row.customer_name || '—'}</td>
          <td>{row.invoice_id == null ? 'Manual' : <>
            <strong>{invoiceLabel(row)}</strong>
            <span className="fcrm-sub">{row.invoice_status || 'Paid'}{row.invoice_amount_paise != null && ` · ${money(row.invoice_amount_paise)}`}</span>
          </>}</td>
          <td className="num"><strong>{money(row.amount_paise)}</strong></td>
          <td>{row.payment_method || '—'}</td>
          <td>{row.reference || '—'}{row.notes && <span className="fcrm-sub">{row.notes}</span>}</td>
          <td className="fcrm-row-actions">{row.invoice_id != null ? <span className="fcrm-tag">Read-only</span> : <>
            <button type="button" className="btn secondary btn-sm" disabled={deleting} aria-label={`Edit income entry ${row.id}`} onClick={() => setDialog({ entry: row })}>Edit</button>
            <button type="button" className="btn danger btn-sm" disabled={deleting} aria-label={`Delete income entry ${row.id}`} onClick={() => void remove(row)}>Delete</button>
          </>}</td>
        </>} />
      )}
    </>}
  </section>;
}
