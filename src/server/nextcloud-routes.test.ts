import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Response as ExpressResponse, Request } from 'express';
import { loadConfig } from '../config/index.js';
import { NextcloudTasks, PlanUnavailable } from '../tools/nextcloud.js';
import { createNextcloudRouter } from './nextcloud-routes.js';

type Obj = Record<string, unknown>;
type Rpc = { id: string; method: string; params: { name: string; arguments: Obj; protocolVersion: string } };
const authorization = 'bW9jaw==';
const calendar = { path: '/personal/', shared: false };
const complete = { method: 'tasks_complete_task', args: { calendar: calendar.path, uid: 'task-1' } } as const;
const preview = { requiresConfirmation: true, plan: 'Complete task-1', etag: 'version-1' };

function reply(id: string, result: unknown) {
  return Response.json({ jsonrpc: '2.0', id, result });
}

function mockClient(tool?: (call: Rpc) => Response, now = Date.now) {
  const requests: { rpc: Rpc; init: RequestInit; url: string }[] = [];
  const calls: Rpc['params'][] = [];
  const client = new NextcloudTasks({
    authorization,
    now,
    fetch: async (url, init = {}) => {
      const rpc = JSON.parse(String(init.body)) as Rpc;
      requests.push({ rpc, init, url: String(url) });
      if (rpc.method === 'initialize') {
        const response = reply(rpc.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} } });
        response.headers.set('mcp-session-id', 'test-session');
        return response;
      }
      if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 });
      calls.push(rpc.params);
      if (tool) return tool(rpc);
      const { name, arguments: args } = rpc.params;
      if (name === 'tasks_list_calendars') return reply(rpc.id, { structuredContent: { calendars: [calendar] } });
      if (name === 'tasks_list_tasks') {
        return reply(rpc.id, { content: [{ type: 'text', text: JSON.stringify({ tasks: [{ uid: 'task-1' }] }) }] });
      }
      return reply(rpc.id, { structuredContent: args.confirm ? { success: true } : preview });
    },
  });
  return { client, requests, calls };
}

// Exercise the Express router directly: no listener, loopback socket or network fetch.
function api(client?: NextcloudTasks) {
  const router = createNextcloudRouter(client);
  return (path: string, body?: unknown, admin: number | null = 1) => {
    const url = `/nextcloud/${path}`;
    const query = Object.fromEntries(new URLSearchParams(url.split('?')[1]));
    const req = { method: body ? 'POST' : 'GET', url, query, body, headers: {} } as Request;
    return new Promise<{ status: number; data: Obj }>((resolve, reject) => {
      let status = 200;
      const res = {
        locals: { admin: admin === null ? undefined : { id: admin } },
        set() {},
        status(code: number) {
          status = code;
          return this;
        },
        json(data: Obj) {
          resolve({ status, data });
        },
      } as unknown as ExpressResponse;
      router(req, res, (err) => reject(err ?? new Error('Route missing')));
    });
  };
}

describe('Nextcloud admin router', () => {
  it('requires admin context even for status and reports configuration without contacting MCP', async () => {
    const { client, requests } = mockClient();
    const request = api(client);
    for (const path of ['status', 'tasks', 'calendars', 'plan', 'confirm']) {
      const body = path === 'plan' || path === 'confirm' ? {} : undefined;
      assert.equal((await request(path, body, null)).status, 403);
    }
    assert.deepEqual(await request('status'), { status: 200, data: { enabled: true } });
    assert.deepEqual(await api()('status'), { status: 200, data: { enabled: false } });
    assert.equal((await api()('calendars')).status, 503);
    assert.equal(requests.length, 0);
  });

  it('normalizes list envelopes and shares one negotiated handshake across concurrent calls', async () => {
    const { client, requests, calls } = mockClient();
    const request = api(client);
    const [calendars, tasks] = await Promise.all([
      request('calendars'),
      request('tasks?calendar=%2Fpersonal%2F&limit=8'),
    ]);
    assert.deepEqual(calendars.data, { calendars: [calendar] });
    assert.deepEqual(tasks.data, { tasks: [{ uid: 'task-1' }] });
    assert.deepEqual(calls, [
      { name: 'tasks_list_calendars', arguments: {} },
      { name: 'tasks_list_tasks', arguments: { calendar: calendar.path, limit: 8 } },
    ]);
    assert.deepEqual(
      requests.map(({ rpc }) => rpc.method),
      ['initialize', 'notifications/initialized', 'tools/call', 'tools/call'],
    );
    assert.equal('id' in requests[1].rpc, false);
    for (const { init, url, rpc } of requests) {
      const headers = new Headers(init.headers);
      assert.equal(url, 'https://nextcloud.taweeli.com/apps/mcp');
      assert.equal(headers.get('authorization'), `Basic ${authorization}`);
      assert.equal(init.redirect, 'error');
      assert.ok(init.signal instanceof AbortSignal);
      const first = rpc.method === 'initialize';
      assert.equal(headers.get('mcp-session-id'), first ? null : 'test-session');
      assert.equal(headers.get('mcp-protocol-version'), first ? rpc.params.protocolVersion : '2025-06-18');
    }
  });

  it('requires explicit same-admin confirmation, adds only the preview ETag and consumes once', async () => {
    const { client, calls } = mockClient();
    const request = api(client);
    const planned = await request('plan', complete);
    assert.equal(planned.status, 200);
    assert.deepEqual(planned.data.plan, preview);
    const body = { planId: planned.data.planId };
    assert.deepEqual(calls.at(-1), { name: complete.method, arguments: complete.args });
    assert.equal((await request('confirm', body, 2)).status, 409);
    assert.equal((await request('confirm', { ...body, args: {} })).status, 400);
    assert.equal(calls.length, 2);
    const results = await Promise.all([request('confirm', body), request('confirm', body)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.deepEqual(results.find((r) => r.status === 200)?.data, { result: { success: true } });
    assert.deepEqual(
      calls.filter((call) => call.arguments.confirm),
      [{ name: complete.method, arguments: { ...complete.args, etag: preview.etag, confirm: true } }],
    );
  });

  it('rejects unapproved fields, invalid dates, arbitrary methods and invalid list queries before MCP', async () => {
    const { client, requests } = mockClient();
    const request = api(client);
    for (const body of [
      { ...complete, confirm: true },
      { ...complete, args: { ...complete.args, confirm: true } },
      { ...complete, args: { ...complete.args, allowShared: true } },
      { ...complete, args: { ...complete.args, etag: '*' } },
      { ...complete, method: 'tasks_delete_task' },
      { method: 'tasks_create_task', args: { calendar: calendar.path, summary: 'Test', due: '2026-02-30' } },
    ]) {
      assert.equal((await request('plan', body)).status, 400);
    }
    assert.equal((await request('tasks?calendar=x&limit=0')).status, 400);
    assert.equal(requests.length, 0);
  });
});

describe('Nextcloud Streamable HTTP client', () => {
  it('requires base64-only credentials and HTTPS', () => {
    assert.equal(loadConfig({ NEXTCLOUD_AUTHORIZATION: ' ' }).NEXTCLOUD_AUTHORIZATION, undefined);
    assert.throws(() => loadConfig({ NEXTCLOUD_MCP_URL: 'http://example.invalid' }));
    assert.throws(() => new NextcloudTasks({ authorization: `Basic ${authorization}` }));
    assert.throws(() => new NextcloudTasks({ authorization, url: 'http://example.invalid' }));
  });

  it('reads raw arrays from split SSE events, ignoring progress and closing the stream on the matching ID', async () => {
    let cancelled = 0;
    const { client } = mockClient(({ id, params }) => {
      const items = params.name === 'tasks_list_calendars' ? [calendar] : [{ uid: 'a' }];
      const result = { content: [{ type: 'text', text: JSON.stringify(items) }] };
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.from('data: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\nda'));
          controller.enqueue(Buffer.from(`ta: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\r\n\r\n`));
        },
        cancel() {
          cancelled++;
        },
      });
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
    });
    assert.deepEqual(await client.listCalendars(), [calendar]);
    assert.deepEqual(await client.listTasks(calendar.path), [{ uid: 'a' }]);
    assert.equal(cancelled, 2);
  });

  it('snapshots creation inputs and never adds preview-supplied fields, even after caller mutation', async () => {
    const { client, calls } = mockClient(({ id, params }) => {
      if (params.name === 'tasks_list_calendars') return reply(id, { structuredContent: [calendar] });
      const plan = { ...preview, args: { unexpected: 'ignored', confirm: true } };
      return reply(id, { structuredContent: params.arguments.confirm ? { created: true } : plan });
    });
    const args = { calendar: calendar.path, summary: 'Original', due: '2027-01-01' };
    const expected = { ...args };
    const planning = client.planWrite('1', 'tasks_create_task', args);
    args.summary = 'Modified';
    const { planId, plan } = await planning;
    plan.args = { calendar: 'other' };
    await client.confirmWrite('1', planId);
    assert.deepEqual(calls[1].arguments, expected);
    assert.deepEqual(calls.at(-1)?.arguments, { ...expected, confirm: true });
  });

  it('rejects unknown or shared targets and sharing changes between preview and confirmation', async () => {
    for (const calendars of [[], [{ path: calendar.path }], [{ ...calendar, shared: true }]]) {
      const { client, calls } = mockClient(({ id }) => reply(id, { structuredContent: calendars }));
      await assert.rejects(client.planWrite('1', complete.method, complete.args));
      assert.equal(calls.length, 1);
    }
    let shared = false;
    const { client, calls } = mockClient(({ id, params }) => {
      const value = params.name === 'tasks_list_calendars' ? [{ ...calendar, shared }] : preview;
      return reply(id, { structuredContent: value });
    });
    const { planId } = await client.planWrite('1', complete.method, complete.args);
    shared = true;
    await assert.rejects(client.confirmWrite('1', planId));
    assert.equal(
      calls.some((call) => call.arguments.confirm),
      false,
    );
  });

  it('rejects missing confirmation, shared plans, retargeting and conflicting ETags', async () => {
    for (const plan of [
      { requiresConfirmation: false },
      { requiresConfirmation: true },
      { ...preview, plan: { isShared: true } },
      { ...preview, args: { allowShared: true } },
      { ...preview, args: { uid: 'other' } },
      { ...preview, etag: 'different' },
    ]) {
      const { client } = mockClient(({ id, params }) => {
        const value = params.name === 'tasks_list_calendars' ? [calendar] : plan;
        return reply(id, { structuredContent: value });
      });
      await assert.rejects(client.planWrite('1', complete.method, { ...complete.args, etag: preview.etag }));
    }
  });

  it('expires plans and rejects repeated previews without retrying or restoring the plan', async () => {
    let now = 0;
    const { client, calls } = mockClient(
      ({ id, params }) => {
        const value = params.name === 'tasks_list_calendars' ? [calendar] : preview;
        return reply(id, { structuredContent: value });
      },
      () => now,
    );
    const expired = await client.planWrite('1', complete.method, complete.args);
    now += 300_000;
    await assert.rejects(client.confirmWrite('1', expired.planId), PlanUnavailable);
    const request = api(client);
    const { data } = await request('plan', complete);
    const body = { planId: data.planId };
    assert.equal((await request('confirm', body)).status, 502);
    assert.equal((await request('confirm', body)).status, 409);
    assert.equal(calls.filter((call) => call.arguments.confirm).length, 1);
  });

  it('fails closed on HTTP, RPC, tool and content errors and does not leak upstream details', async () => {
    for (const respond of [
      () => new Response('upstream detail', { status: 403 }),
      () => reply('wrong-id', { structuredContent: [] }),
      (id: string) => Response.json({ jsonrpc: '2.0', id, error: { message: 'upstream detail' } }),
      (id: string) => reply(id, { isError: true, structuredContent: [] }),
      (id: string) => reply(id, { structuredContent: { calendars: [], error: 'upstream detail' } }),
      (id: string) => reply(id, { structuredContent: { calendars: {} } }),
      (id: string) => reply(id, { content: [{ type: 'text', text: 'upstream detail' }] }),
    ]) {
      const { client } = mockClient(({ id }) => respond(id));
      assert.deepEqual(await api(client)('calendars'), { status: 502, data: { error: 'Nextcloud request failed' } });
    }
  });
});
