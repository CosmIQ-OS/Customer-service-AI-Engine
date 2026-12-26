import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const text = z.string().refine((value) => value.trim().length > 0);
const etag = text.refine((value) => value.trim() !== '*' && !/[\r\n]/.test(value));
export const taskListSchema = z.strictObject({ calendar: text, limit: z.number().int().positive().optional() });
export const taskPlanSchema = z.discriminatedUnion('method', [
  z.strictObject({
    method: z.literal('tasks_create_task'),
    args: z.strictObject({ calendar: text, summary: text, due: z.iso.date().optional() }),
  }),
  z.strictObject({
    method: z.literal('tasks_complete_task'),
    args: z.strictObject({ calendar: text, uid: text, etag: etag.optional() }),
  }),
]);

type Obj = Record<string, unknown>;
type Write = z.infer<typeof taskPlanSchema>;
type StoredPlan = { adminId: string; write: Write; expiresAt: number };
type Session = { version: string; id: string | null };

export interface NextcloudTasksOptions {
  url?: string;
  authorization: string;
  fetch?: typeof fetch;
  now?: () => number;
  stateTtlMs?: number;
}

export class PlanUnavailable extends Error {}

export class NextcloudTasks {
  private readonly endpoint: URL;
  readonly #authorization: string;
  private readonly requestFetch: typeof fetch;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly plans = new Map<string, StoredPlan>();
  private session?: Promise<Session>;

  constructor(options: NextcloudTasksOptions) {
    const token = options.authorization?.trim();
    if (!token || !/^[A-Za-z0-9+/]+={0,2}$/.test(token)) throw new Error('Expected base64 Nextcloud authorization');
    this.#authorization = `Basic ${token}`;
    this.endpoint = new URL(options.url ?? 'https://nextcloud.taweeli.com/apps/mcp');
    if (this.endpoint.protocol !== 'https:' || this.endpoint.username || this.endpoint.password || this.endpoint.hash) {
      throw new Error('Expected an HTTPS Nextcloud MCP endpoint without credentials or fragment');
    }
    this.requestFetch = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.ttlMs = z
      .number()
      .int()
      .positive()
      .parse(options.stateTtlMs ?? 5 * 60_000);
  }

  isEnabled(): boolean {
    return Boolean(this.#authorization);
  }

  async listCalendars(): Promise<Obj[]> {
    return list(await this.callTool('tasks_list_calendars', {}), 'calendars');
  }

  async listTasks(calendar: string, limit?: number): Promise<Obj[]> {
    const input = taskListSchema.parse({ calendar, limit });
    return list(await this.callTool('tasks_list_tasks', input), 'tasks');
  }

  async planWrite(adminId: string, method: Write['method'], args: Obj): Promise<{ planId: string; plan: Obj }> {
    if (!adminId?.trim()) throw new Error('Admin identity required');
    // Parsing also snapshots the input before the first await. Never replay server-provided arguments.
    const write = taskPlanSchema.parse({ method, args });
    await this.checkCalendar(write.args.calendar);
    const plan = await this.callTool(write.method, write.args);
    if (!isRecord(plan) || plan.requiresConfirmation !== true || Object.keys(plan).length < 2) {
      throw new Error('Missing Nextcloud confirmation plan');
    }
    rejectShared(plan);
    checkPreview(write, plan);
    this.expirePlans();
    const planId = randomUUID();
    this.plans.set(planId, { adminId, write, expiresAt: this.now() + this.ttlMs });
    return { planId, plan };
  }

  async confirmWrite(adminId: string, planId: string): Promise<Obj> {
    this.expirePlans();
    const stored = this.plans.get(planId);
    if (!stored || stored.adminId !== adminId) throw new PlanUnavailable('Plan unavailable or expired');
    this.plans.delete(planId);
    const { method, args } = stored.write;
    await this.checkCalendar(args.calendar);
    if (stored.expiresAt <= this.now()) throw new PlanUnavailable('Plan expired');
    const result = await this.callTool(method, { ...args, confirm: true });
    if (
      !isRecord(result) ||
      (result.requiresConfirmation !== undefined && result.requiresConfirmation !== false) ||
      'plan' in result ||
      result.completed === false ||
      result.created === false ||
      !Object.keys(result).some((key) => key !== 'requiresConfirmation')
    ) {
      throw new Error('Nextcloud did not confirm the write');
    }
    return result;
  }

  private async checkCalendar(path: string): Promise<void> {
    const matches = (await this.listCalendars()).filter((item) => item.path === path);
    const [calendar] = matches;
    if (matches.length !== 1 || ![calendar.shared, calendar.isShared, calendar.is_shared].includes(false)) {
      throw new Error('Expected a known private calendar');
    }
    rejectShared(calendar);
  }

  private expirePlans(): void {
    const now = this.now();
    for (const [id, plan] of this.plans) if (plan.expiresAt <= now) this.plans.delete(id);
  }

  private async initialize(): Promise<Session> {
    const id = randomUUID();
    const response = await this.post({
      id,
      method: 'initialize',
      params: { protocolVersion: versions[0], capabilities: {}, clientInfo: { name: 'admin-tasks', version: '1.0' } },
    });
    const { protocolVersion } = await readResult(response, id);
    if (typeof protocolVersion !== 'string' || !versions.includes(protocolVersion)) {
      throw new Error('Unsupported MCP protocol version');
    }
    const session = { version: protocolVersion, id: response.headers.get('mcp-session-id') };
    const ack = await this.post({ method: 'notifications/initialized' }, session);
    if ((await ack.text()).trim()) throw new Error('Unexpected MCP notification response');
    return session;
  }

  private async callTool(name: string, args: Obj): Promise<unknown> {
    // Share one in-flight handshake. A failed request can reinitialize on a future call, never retry a write.
    this.session ??= this.initialize();
    const pending = this.session;
    try {
      const session = await pending;
      const id = randomUUID();
      const response = await this.post({ id, method: 'tools/call', params: { name, arguments: args } }, session);
      const result = await readResult(response, id);
      const value = unwrapContent(result);
      if (isRecord(value)) checkErrors(value);
      return value;
    } catch {
      if (this.session === pending) this.session = undefined;
      // Never propagate server text, parsing exceptions or fetch errors containing sensitive data.
      throw new Error('Nextcloud MCP request failed');
    }
  }

  private async post(message: Obj, session?: Session): Promise<Response> {
    const response = await this.requestFetch(this.endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: this.#authorization,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': session?.version ?? versions[0],
        ...(session?.id ? { 'Mcp-Session-Id': session.id } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
    });
    if (!response.ok || response.redirected) {
      await response.body?.cancel();
      throw new Error('Nextcloud HTTP error');
    }
    return response;
  }
}

function checkPreview(write: Write, plan: Obj): void {
  const details = isRecord(plan.plan) ? plan.plan : {};
  const sources = [plan, plan.args, plan.arguments, plan.task, details, details.args, details.arguments, details.task];
  for (const source of sources) {
    if (!isRecord(source)) continue;
    for (const [key, value] of Object.entries(write.args)) {
      if (key !== 'etag' && key in source && source[key] !== value) throw new Error('Nextcloud preview mismatch');
    }
    if (write.method === 'tasks_complete_task' && source.etag !== undefined) {
      const tag = etag.safeParse(source.etag);
      if (!tag.success || (write.args.etag !== undefined && write.args.etag !== tag.data)) {
        throw new Error('Nextcloud ETag mismatch');
      }
      write.args.etag = tag.data;
    }
  }
}

function rejectShared(value: unknown): void {
  if (Array.isArray(value)) value.forEach(rejectShared);
  if (!isRecord(value)) return;
  for (const [key, field] of Object.entries(value)) {
    if (/shared/i.test(key) && field !== false && !(Array.isArray(field) && field.length === 0)) {
      throw new Error('Shared writes are disabled');
    }
    rejectShared(field);
  }
}

function list(value: unknown, key: 'calendars' | 'tasks'): Obj[] {
  const items = isRecord(value) ? value[key] : value;
  if (!Array.isArray(items) || !items.every(isRecord)) throw new Error('Invalid Nextcloud list');
  return items;
}

function checkErrors(value: Obj): void {
  if (
    value.error != null ||
    value.isError ||
    value.success === false ||
    value.ok === false ||
    value.status === 'error' ||
    value.status === 'failed'
  ) {
    throw new Error('Nextcloud operation failed');
  }
}

function unwrapContent(result: Obj): unknown {
  if (result.structuredContent != null) return result.structuredContent;
  const block = Array.isArray(result.content) ? result.content.find((item) => item?.type === 'text') : undefined;
  if (typeof block?.text !== 'string') throw new Error('Missing Nextcloud tool result');
  return JSON.parse(block.text);
}

async function readResult(response: Response, id: string): Promise<Obj> {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const message: unknown = type === 'text/event-stream' ? await readEvent(response, id) : await response.json();
  if (
    !isRecord(message) ||
    message.jsonrpc !== '2.0' ||
    message.id !== id ||
    'error' in message ||
    !isRecord(message.result)
  ) {
    throw new Error('Invalid MCP reply');
  }
  checkErrors(message.result);
  return message.result;
}

// Stop on the matching reply: SSE streams can contain progress notifications and remain open indefinitely.
async function readEvent(response: Response, id: string): Promise<Obj> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty MCP stream');
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? '';
      for (const event of events) {
        const data = event
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5))
          .join('\n');
        if (!data.trim()) continue;
        const message: unknown = JSON.parse(data);
        if (isRecord(message) && message.id === id) return message;
      }
      if (done) throw new Error('Missing MCP reply');
    }
  } finally {
    await reader.cancel();
  }
}

function isRecord(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
