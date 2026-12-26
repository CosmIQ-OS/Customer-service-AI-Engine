import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api } from './api';
import { fmtTime } from './components/UiPrimitives';
import './styles/finance-crm.css';

interface CustomerFields {
  name: string;
  company: string;
  email: string;
  phone: string;
  notes: string;
  source: string;
  status: 'active' | 'inactive';
}

export interface Customer extends CustomerFields { id: number }

interface Intake {
  id: number;
  company_name: string;
  channel: string;
  status: string;
  updated_at: string;
  external_user_id: string;
  contact_person?: string;
  email?: string;
}

interface Detail extends Customer {
  invoice_summary: { invoice_count: number; invoiced_paise: number; paid_paise: number };
  recent_intakes: Pick<Intake, 'id' | 'company_name' | 'channel' | 'status' | 'updated_at'>[];
  recent_conversations: { id: string; channel: string; external_user_id: string; updated_at: string }[];
}

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
export function money(paise: number | undefined) {
  return paise == null ? '—' : inr.format(paise / 100);
}

// Search, customer selection and ledger export need the full result, not just the first API page.
export async function loadPages<T>(request: (limit: number, offset: number) => Promise<{ rows: T[]; total: number }>) {
  const results: T[] = [];
  while (true) {
    const { rows, total } = await request(200, results.length);
    results.push(...rows);
    if (results.length >= total || !rows.length) return results;
  }
}

export function fetchCustomers(signal: AbortSignal) {
  return loadPages<Customer>(async (limit, offset) => {
    const { customers, total } = await api<{ customers: Customer[]; total: number }>(
      `/api/customers?limit=${limit}&offset=${offset}`, { signal },
    );
    return { rows: customers, total };
  });
}

export function useRecords<T>(fetchRows: (signal: AbortSignal) => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const reload = useCallback(() => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setData(null);
    setError('');
    fetchRows(controller.signal).then((result) => {
      if (!controller.signal.aborted) setData(result);
    }).catch((err) => {
      if (!controller.signal.aborted) setError(err.message || 'Could not load records.');
    });
  }, [fetchRows]);
  useEffect(() => {
    reload();
    return () => active.current?.abort();
  }, [reload]);
  return { data, error, setError, reload };
}

export function RecordTable<T extends { id: number }>({ label, columns, rows, cells }: {
  label: string; columns: string[]; rows: T[]; cells: (row: T) => ReactNode;
}) {
  const [page, setPage] = useState(0);
  const pageSize = 20;
  const pages = Math.ceil(rows.length / pageSize);
  const current = Math.min(page, pages - 1);
  return <>
    <div className="fcrm-table-wrap" role="region" aria-label={label} tabIndex={0}>
      <table className="fcrm-table" aria-label={label}>
        <thead><tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
        <tbody>{rows.slice(current * pageSize, (current + 1) * pageSize).map((row) => (
          <tr key={row.id}>{cells(row)}</tr>
        ))}</tbody>
      </table>
    </div>
    {pages > 1 && <nav className="fcrm-pagination" aria-label={`${label} pages`}>
      <span aria-live="polite">Page {current + 1} of {pages}</span>
      <div>
        <button type="button" className="btn secondary btn-sm" disabled={!current} onClick={() => setPage(current - 1)}>Previous</button>
        <button type="button" className="btn secondary btn-sm" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>Next</button>
      </div>
    </nav>}
  </>;
}

export function RecordDialog({ title, busy, onClose, children }: {
  title: string; busy?: boolean; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="fcrm-dialog" aria-label={title} onCancel={(event) => {
    event.preventDefault();
    if (!busy) onClose();
  }}>
    <div className="fcrm-form-heading">
      <h3>{title}</h3>
      <button type="button" className="btn secondary btn-sm" disabled={busy} onClick={onClose}>Close</button>
    </div>
    {children}
  </dialog>;
}

function CustomerDetails({ customer, onClose }: { customer: Customer; onClose: () => void }) {
  const fetchDetail = useCallback((signal: AbortSignal) => {
    return api<Detail>(`/api/customers/${customer.id}`, { signal });
  }, [customer.id]);
  const { data: detail, error } = useRecords(fetchDetail);

  return <RecordDialog title={customer.name} onClose={onClose}>
    {error ? <p role="alert" className="fcrm-alert">{error}</p> : !detail ? <p role="status">Loading details…</p> : <>
      <dl className="fcrm-details">
        <div><dt>Company</dt><dd>{detail.company || '—'}</dd></div>
        <div><dt>Status</dt><dd>{detail.status}</dd></div>
        <div><dt>Email</dt><dd>{detail.email || '—'}</dd></div>
        <div><dt>Phone</dt><dd>{detail.phone || '—'}</dd></div>
        <div><dt>Source</dt><dd>{detail.source || '—'}</dd></div>
        <div className="fcrm-wide"><dt>Notes</dt><dd>{detail.notes || '—'}</dd></div>
      </dl>
      <div className="fcrm-summary">
        <div><span className="fcrm-eyebrow">Invoices</span><strong>{detail.invoice_summary.invoice_count}</strong></div>
        <div><span className="fcrm-eyebrow">Invoiced</span><strong>{money(detail.invoice_summary.invoiced_paise)}</strong></div>
        <div><span className="fcrm-eyebrow">Paid</span><strong>{money(detail.invoice_summary.paid_paise)}</strong></div>
      </div>
      <h4>Recent intakes</h4>
      {detail.recent_intakes.length ? <ul className="fcrm-activity">{detail.recent_intakes.map((row) => (
        <li key={row.id}><span>#{row.id} · {row.company_name || row.channel} · {row.status}</span>
          <span className="fcrm-muted">{row.channel} · {fmtTime(row.updated_at)}</span></li>
      ))}</ul> : <p className="fcrm-muted">No matching intakes.</p>}
      <h4>Recent conversations</h4>
      {detail.recent_conversations.length ? <ul className="fcrm-activity">{detail.recent_conversations.map((row) => (
        <li key={row.id}><span>{row.channel} · {row.external_user_id}</span>
          <span className="fcrm-muted">{fmtTime(row.updated_at)}</span></li>
      ))}</ul> : <p className="fcrm-muted">No matching conversations.</p>}
    </>}
  </RecordDialog>;
}

function fetchIntakes(signal: AbortSignal) {
  return api<Intake[]>('/api/intakes?limit=200', { signal });
}

function IntakePicker({ onPick }: { onPick: (intake: Intake) => void }) {
  const { data: rows, error } = useRecords(fetchIntakes);
  if (error) return <span className="fcrm-wide fcrm-muted" role="status">Could not load intakes. You can still enter details manually.</span>;
  return <label className="fcrm-wide">Fill from a recent intake (optional)
    <select disabled={!rows?.length} defaultValue="" onChange={(event) => {
      const intake = rows?.find((row) => row.id === Number(event.target.value));
      if (intake) onPick(intake);
    }}>
      <option value="" disabled>{!rows ? 'Loading intakes…' : rows.length ? 'Select an intake…' : 'No recent intakes'}</option>
      {rows?.map((row) => <option key={row.id} value={row.id}>
        #{row.id} · {[row.contact_person, row.company_name, row.email || row.external_user_id, row.channel].filter(Boolean).join(' · ')}
      </option>)}
    </select>
  </label>;
}

function CustomerForm({ customer, onClose, onSaved }: {
  customer: Customer | null; onClose: () => void; onSaved: (message: string) => void;
}) {
  const [form, setForm] = useState<CustomerFields>({
    name: customer?.name ?? '', company: customer?.company ?? '', email: customer?.email ?? '',
    phone: customer?.phone ?? '', source: customer?.source ?? '', notes: customer?.notes ?? '', status: customer?.status ?? 'active',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function populate(row: Intake) {
    const externalId = row.external_user_id?.trim() || '';
    setForm({
      ...form, name: row.contact_person || row.company_name || '', company: row.company_name || '', email: row.email || '',
      phone: row.channel !== 'telegram' && /^\+?\d[\d ()-]{5,24}$/.test(externalId) ? externalId : '',
      source: row.channel,
    });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form.name.trim()) return setError('Enter a customer name.');
    setSaving(true);
    setError('');
    try {
      await api(customer ? `/api/customers/${customer.id}` : '/api/customers', {
        method: customer ? 'PATCH' : 'POST', body: JSON.stringify({ ...form, name: form.name.trim(), email: form.email.trim() }),
      });
      onSaved(customer ? 'Customer updated.' : 'Customer created.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save customer.');
      setSaving(false);
    }
  }

  return <RecordDialog title={customer ? 'Edit customer' : 'New customer'} busy={saving} onClose={onClose}>
    <form onSubmit={save}>
      <fieldset className="fcrm-form" disabled={saving}>
        {!customer && <IntakePicker onPick={populate} />}
        <label>Name<input required maxLength={255} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <label>Company<input maxLength={255} value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} /></label>
        <label>Email<input type="email" maxLength={255} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
        <label>Phone<input type="tel" maxLength={80} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
        <label>Source<input maxLength={100} value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} /></label>
        <label>Status<select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as CustomerFields['status'] })}>
          <option value="active">Active</option><option value="inactive">Inactive</option>
        </select></label>
        <label className="fcrm-wide">Notes<textarea rows={3} maxLength={10000} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
        {error && <div role="alert" className="fcrm-wide fcrm-alert">{error}</div>}
        <div className="fcrm-wide fcrm-actions"><button className="btn primary" type="submit">
          {saving ? 'Saving…' : customer ? 'Save changes' : 'Create customer'}
        </button></div>
      </fieldset>
    </form>
  </RecordDialog>;
}

export function Customers() {
  const { data: customers, error, setError, reload } = useRecords(fetchCustomers);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [dialog, setDialog] = useState<{ view: 'details'; customer: Customer } | { view: 'form'; customer: Customer | null } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState('');

  function changed(text: string) {
    setDialog(null);
    setMessage(text);
    reload();
  }

  async function remove(customer: Customer) {
    if (!window.confirm(`Delete ${customer.name}? This cannot be undone.`)) return;
    setDeleting(true);
    setMessage('');
    setError('');
    try {
      await api(`/api/customers/${customer.id}`, { method: 'DELETE' });
      changed('Customer deleted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete customer.');
    } finally {
      setDeleting(false);
    }
  }

  const search = query.trim().toLowerCase();
  const filtered = (customers ?? []).filter((row) => (!status || row.status === status) &&
    (!search || [row.name, row.company, row.email, row.phone, row.source].some((text) => text?.toLowerCase().includes(search))));

  return <section className="card fcrm" aria-labelledby="customers-heading">
    <header className="fcrm-head">
      <div><p className="fcrm-eyebrow">Customer directory</p><h2 id="customers-heading">Customers</h2></div>
      <button type="button" className="btn primary" disabled={deleting} onClick={() => setDialog({ view: 'form', customer: null })}>+ Add customer</button>
    </header>
    {error && <div className="fcrm-alert" role="alert">{error} <button type="button" className="btn secondary btn-sm" onClick={reload}>Reload</button></div>}
    {message && <div className="fcrm-success" role="status">{message}</div>}
    {dialog?.view === 'form' && <CustomerForm customer={dialog.customer} onClose={() => setDialog(null)} onSaved={changed} />}
    {dialog?.view === 'details' && <CustomerDetails customer={dialog.customer} onClose={() => setDialog(null)} />}
    <div className="fcrm-toolbar">
      <label className="fcrm-search">Search customers
        <input type="search" placeholder="Name, company, email, phone, source…" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <label>Status<select value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option>
      </select></label>
      {customers && <span className="fcrm-muted" aria-live="polite">{filtered.length} of {customers.length} customers</span>}
    </div>
    {!customers ? !error && <p className="fcrm-state" role="status">Loading customers…</p> : !filtered.length ? (
      <p className="fcrm-state">{status || search ? 'No customers match your filters.' : 'No customers yet. Add your first customer to get started.'}</p>
    ) : <RecordTable key={`${status}:${search}`} label="Customers" columns={['Customer', 'Contact', 'Source', 'Status', 'Actions']} rows={filtered} cells={(row) => <>
      <td><strong>{row.name}</strong>{row.company && <span className="fcrm-sub">{row.company}</span>}</td>
      <td>{row.email || row.phone || '—'}{row.email && row.phone && <span className="fcrm-sub">{row.phone}</span>}</td>
      <td>{row.source || '—'}</td>
      <td><span className="fcrm-tag">{row.status}</span></td>
      <td className="fcrm-row-actions">
        <button type="button" className="btn secondary btn-sm" disabled={deleting} aria-label={`View details for ${row.name}`} onClick={() => setDialog({ view: 'details', customer: row })}>Details</button>
        <button type="button" className="btn secondary btn-sm" disabled={deleting} aria-label={`Edit ${row.name}`} onClick={() => setDialog({ view: 'form', customer: row })}>Edit</button>
        <button type="button" className="btn danger btn-sm" disabled={deleting} aria-label={`Delete ${row.name}`} onClick={() => void remove(row)}>Delete</button>
      </td>
    </>} />}
  </section>;
}
