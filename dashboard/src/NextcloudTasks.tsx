import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from './api';

type RecordValue = Record<string, unknown>;
interface CalendarOption { value: string; label: string; raw: unknown }
interface TaskOption { uid: string; summary: string; due?: string; etag?: string; raw: unknown }
interface WritePlan { planId: string; plan: unknown }

function record(value: unknown): RecordValue | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : null;
}

function collection(value: unknown, keys: string[]): unknown[] {
  if (Array.isArray(value)) return value;
  const object = record(value);
  if (!object) return [];
  for (const key of keys) if (Array.isArray(object[key])) return object[key] as unknown[];
  return [];
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length ? value : undefined;
}

function calendarOptions(payload: unknown): CalendarOption[] {
  return collection(payload, ['calendars']).flatMap((item) => {
    const object = record(item);
    if (!object) {
      const value = text(item);
      return value ? [{ value, label: value, raw: item }] : [];
    }
    const value = text(object.path) ?? text(object.calendar) ?? text(object.href) ?? text(object.url) ?? text(object.id);
    if (!value) return [];
    const label = text(object.displayname) ?? text(object.displayName) ?? text(object.name) ?? value;
    return [{ value, label: `${label}${label === value ? '' : ` · ${value}`}`, raw: item }];
  });
}

function taskOptions(payload: unknown): TaskOption[] {
  return collection(payload, ['tasks']).flatMap((item) => {
    const object = record(item);
    if (!object) return [];
    const uid = text(object.uid);
    if (!uid) return [];
    return [{
      uid,
      summary: text(object.summary) ?? text(object.title) ?? '(Untitled task)',
      due: text(object.due) ?? text(object.dueDate),
      etag: text(object.etag),
      raw: item,
    }];
  });
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.status === 503) return 'Nextcloud tasks are disabled. Configure the server integration to enable this admin feature.';
  return error instanceof Error ? error.message : fallback;
}

export function NextcloudTasks() {
  const [question, setQuestion] = useState('');
  const [reply, setReply] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [calendars, setCalendars] = useState<CalendarOption[]>([]);
  const [calendar, setCalendar] = useState('');
  const [tasks, setTasks] = useState<TaskOption[]>([]);
  const [summary, setSummary] = useState('');
  const [due, setDue] = useState('');
  const [plan, setPlan] = useState<WritePlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const selected = record(calendars.find(option => option.value === calendar)?.raw);
  const canWrite = selected?.path === calendar && [selected?.shared, selected?.isShared, selected?.is_shared].includes(false);

  const loadCalendars = useCallback(async () => {
    const response = await api<unknown>('/api/nextcloud/calendars');
    const options = calendarOptions(response);
    setCalendars(options);
    setCalendar((current) => options.some((option) => option.value === current) ? current : options[0]?.value ?? '');
    return options;
  }, []);

  const loadTasks = useCallback(async (selected: string) => {
    if (!selected) { setTasks([]); return; }
    const response = await api<unknown>(`/api/nextcloud/tasks?calendar=${encodeURIComponent(selected)}`);
    setTasks(taskOptions(response));
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api<{ enabled: boolean }>('/api/nextcloud/status').then((status) => {
      if (!active || !status.enabled) return;
      setEnabled(true);
      return api<unknown>('/api/nextcloud/calendars');
    }).then((response) => {
      if (!active) return;
      const options = calendarOptions(response);
      setCalendars(options);
      setCalendar(options[0]?.value ?? '');
      if (!options.length) setTasks([]);
      return options[0] ? api<unknown>(`/api/nextcloud/tasks?calendar=${encodeURIComponent(options[0].value)}`).then((payload) => {
        if (active) setTasks(taskOptions(payload));
      }) : undefined;
    }).catch((err: unknown) => { if (active) setError(errorMessage(err, 'Could not load Nextcloud calendars')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function ask(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(''); setMessage(''); setReply(''); setPlan(null);
    try {
      const result = await api<{reply: string; preview?: WritePlan}>('/api/founder/ask', {
        method: 'POST', body: JSON.stringify({text: question, calendar: calendar || undefined}),
      });
      setReply(result.reply);
      setPlan(result.preview ?? null);
    } catch (err) { setError(errorMessage(err, 'Could not retrieve records.')); }
    finally { setBusy(false); }
  }

  async function selectCalendar(value: string) {
    setCalendar(value);
    setTasks([]);
    setPlan(null);
    setError('');
    setLoading(true);
    try { await loadTasks(value); }
    catch (err) { setError(errorMessage(err, 'Could not load tasks')); }
    finally { setLoading(false); }
  }

  async function createPlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(''); setMessage(''); setPlan(null);
    try {
      const args: { calendar: string; summary: string; due?: string } = { calendar, summary: summary.trim() };
      if (due) args.due = due;
      setPlan(await api<WritePlan>('/api/nextcloud/plan', {
        method: 'POST', body: JSON.stringify({ method: 'tasks_create_task', args }),
      }));
    } catch (err) { setError(errorMessage(err, 'Could not prepare task creation')); }
    finally { setBusy(false); }
  }

  async function completePlan(task: TaskOption) {
    setBusy(true); setError(''); setMessage(''); setPlan(null);
    try {
      const args: { calendar: string; uid: string; etag?: string } = { calendar, uid: task.uid };
      if (task.etag) args.etag = task.etag;
      setPlan(await api<WritePlan>('/api/nextcloud/plan', {
        method: 'POST', body: JSON.stringify({ method: 'tasks_complete_task', args }),
      }));
    } catch (err) { setError(errorMessage(err, 'Could not prepare task completion')); }
    finally { setBusy(false); }
  }

  async function confirmPlan() {
    if (!plan) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await api<unknown>('/api/nextcloud/confirm', { method: 'POST', body: JSON.stringify({ planId: plan.planId }) });
      setPlan(null); setReply(''); setSummary(''); setDue('');
      setMessage('Nextcloud confirmed the task change.');
      await loadCalendars();
      await loadTasks(calendar);
    } catch (err) { setPlan(null); setError(`${errorMessage(err, 'Could not confirm the task change')}. Refresh and check the task before retrying.`); }
    finally { setBusy(false); }
  }

  return (
    <section className="card" aria-labelledby="nextcloud-heading">
      <form className="form" onSubmit={ask}>
        <h2 className="panel-title"><strong>Founder assistant</strong><span>Admin only</span></h2>
        <div className="toolbar">
          {['Show pending invoices', 'Income report', 'List customers', 'Open requests', 'List services', 'Add task: Follow up'].map(example => (
            <button key={example} type="button" className="btn secondary btn-sm" onClick={() => setQuestion(example)}>{example}</button>
          ))}
        </div>
        <label>Ask about your business or prepare a task
          <input required maxLength={2000} value={question} onChange={event => setQuestion(event.target.value)} placeholder="Find customers: Acme" />
        </label>
        <div className="toolbar"><button type="submit" className="btn primary" disabled={busy || !question.trim()}>Ask assistant</button>
          <span className="muted small">The configured AI provider receives your question, not the retrieved records.</span>
        </div>
        {reply && <div role="status" className="list-row" style={{whiteSpace: 'pre-wrap', overflowWrap: 'anywhere'}}>{reply}</div>}
      </form>
      <hr style={{margin: '24px 0', border: '1px solid var(--border-default)'}} />
      <h2 className="panel-title" id="nextcloud-heading">
        <strong>Nextcloud Tasks</strong>
        <span>browse calendars and review changes before confirming</span>
      </h2>

      {error && <div className="banner error" role="alert" style={{ marginBottom: 12 }}>{error}</div>}
      {message && <div className="banner success" role="status" style={{ marginBottom: 12 }}>{message}</div>}

      {!enabled && !loading && <p className="muted">Nextcloud is not connected. Configure the server’s MCP credentials to enable tasks.</p>}
      {enabled && <>
      <div className="toolbar" style={{ marginBottom: 16 }}>
        <label htmlFor="nextcloud-calendar">Calendar</label>
        <select id="nextcloud-calendar" value={calendar} onChange={(event) => void selectCalendar(event.target.value)} disabled={loading || busy || calendars.length === 0}>
          {calendars.length === 0 && <option value="">No calendars available</option>}
          {calendars.map((item) => <option value={item.value} key={item.value}>{item.label}</option>)}
        </select>
        <button className="btn secondary btn-sm" type="button" disabled={loading || busy} onClick={() => {
          setLoading(true); setError('');
          loadCalendars().then((options) => loadTasks(options.find((item) => item.value === calendar)?.value ?? options[0]?.value ?? ''))
            .catch((err: unknown) => setError(errorMessage(err, 'Could not refresh Nextcloud tasks'))).finally(() => setLoading(false));
        }}>Refresh</button>
      </div>

      {loading ? <p className="muted" role="status" aria-live="polite">Loading Nextcloud tasks…</p> : calendars.length === 0 ? (
        <p className="muted" role="status">No calendars are available.</p>
      ) : tasks.length === 0 ? (
        <p className="muted" role="status">No tasks in this calendar.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Task</th><th>Due</th><th>Details</th><th className="act">Action</th></tr></thead>
            <tbody>{tasks.map((task) => <tr key={task.uid}>
              <td>{task.summary}<div className="muted small mono">{task.uid}</div></td>
              <td>{task.due ?? <span className="muted">—</span>}</td>
              <td><details><summary>View task data</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(task.raw, null, 2)}</pre></details></td>
              <td className="act"><button className="btn secondary btn-sm" type="button" disabled={busy || !canWrite} onClick={() => void completePlan(task)}>Prepare completion</button></td>
            </tr>)}</tbody>
          </table>
        </div>
      )}

      <form className="form" onSubmit={(event) => void createPlan(event)} style={{ marginTop: 18, maxWidth: 520 }}>
        <h3 style={{ margin: 0 }}>Create a task</h3>
        <label>Task summary<input required value={summary} onChange={(event) => setSummary(event.target.value)} maxLength={500} /></label>
        <label>Due date (optional)<input type="date" value={due} onChange={(event) => setDue(event.target.value)} /></label>
        {!loading && !canWrite && <p>Choose a private task calendar to enable changes.</p>}
        <button className="btn primary" type="submit" disabled={busy || loading || !canWrite || !summary.trim()}>{busy ? 'Working…' : 'Prepare task'}</button>
      </form>

      {plan && <section aria-labelledby="nextcloud-plan-heading" style={{ marginTop: 18, padding: 16, background: 'var(--bg-elevated)', border: '1px solid var(--border-default)' }}>
        <h3 id="nextcloud-plan-heading">Server-provided plan</h3>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(plan.plan, null, 2)}</pre>
        <p className="muted small">Review this exact server plan. It is not applied until you explicitly confirm it.</p>
        <button className="btn primary" type="button" disabled={busy} onClick={() => void confirmPlan()}>{busy ? 'Confirming…' : 'Confirm this plan'}</button>
        <button className="btn secondary" type="button" disabled={busy} onClick={() => {setPlan(null); setReply('');}}>Cancel</button>
      </section>}
      </>}
    </section>
  );
}
