# Nextcloud Tasks MCP contract

This integration is opt-in. `NEXTCLOUD_AUTHORIZATION` contains **only the base64 value**. The connector sends `Authorization: Basic <value>` without re-encoding it. The endpoint defaults to `https://nextcloud.taweeli.com/apps/mcp` and can be overridden with `NEXTCLOUD_MCP_URL` (HTTPS only). With no credential, pass `undefined` to the router.

## Backend class

`src/tools/nextcloud.ts` exports `NextcloudTasks`.

```ts
new NextcloudTasks({
  url?: string,
  authorization: string,
  fetch?: typeof fetch,
  now?: () => number,
  stateTtlMs?: number,
})
```

The constructor rejects non-HTTPS URLs and missing credentials. It accepts an injected `fetch` for tests. Methods:

- `isEnabled(): boolean`
- `listCalendars()` → calls MCP `tasks_list_calendars({})` and returns an array.
- `listTasks(calendar, limit?)` → calls `tasks_list_tasks({ calendar, limit })` and returns an array. Use the exact calendar `path` from `listCalendars()`.
- `planWrite(adminId, method, args)` → previews **without** `confirm`, requires `requiresConfirmation: true`, and returns `{ planId, plan }`. Show the complete server response (`plan`) to the admin as text. The backend saves a snapshot of the validated input, never arguments supplied by the server. Completion can also use the preview's ETag.
- `confirmWrite(adminId, planId)` → reserved for the confirmation endpoint. On explicit approval by the same admin, sends the stored arguments with `confirm: true`. Plans are process-local, expire after five minutes by default, and are consumed before network I/O. A failed or uncertain confirmation cannot be replayed. Check the task state before planning again.

Supported write methods are `tasks_create_task` (`calendar`, `summary`, optional `due` in `YYYY-MM-DD`) and `tasks_complete_task` (`calendar`, `uid`, optional `etag`). Client-supplied `confirm` and sharing overrides are rejected. A conflicting preview ETag invalidates the plan.

Before both preview and confirmation the connector lists calendars again. Write controls should be enabled only for an exact, unique `path` with an explicit boolean `false` for `shared`, `isShared` or `is_shared`. Missing or conflicting sharing information blocks writes. A preview that indicates sharing is also rejected.

The first tool call initializes the Streamable HTTP session (`initialize`, then `notifications/initialized`). Subsequent POSTs carry `MCP-Protocol-Version` and the server-issued `Mcp-Session-Id` when present. Requests time out after 15 seconds, reject redirects and do not automatically retry. The client accepts `structuredContent` or JSON text over JSON or SSE. HTTP, JSON-RPC and tool errors, malformed responses, shared targets and a second confirmation request all fail closed.

## Admin router

`src/server/nextcloud-routes.ts` exports `createNextcloudRouter(tasks?: NextcloudTasks)`. The caller mounts the returned router under `/api` after its admin middleware. All routes require the caller-provided admin middleware context to expose a stable `res.locals.admin.id`; otherwise requests fail closed.

- `GET /nextcloud/status` → `{ enabled: boolean }` (configuration only; no MCP request).
- `GET /nextcloud/calendars` → `{ calendars: [...] }`.
- `GET /nextcloud/tasks?calendar=<path>&limit=<positive integer>` → `{ tasks: [...] }`. `limit` is optional. URL-encode the calendar path.
- `POST /nextcloud/plan` with `{ "method": "tasks_create_task", "args": { ... } }` or `{ "method": "tasks_complete_task", "args": { ... } }` → preview and return `{ planId, plan }`; no write is committed.
- `POST /nextcloud/confirm` with only `{ "planId": "..." }` → `{ result: ... }`. Call this only in response to the admin's explicit confirmation, never from an AI tool.

Responses use `400` for invalid input, `403` for missing admin context, `409` for unavailable plans, `502` for rejected or failed MCP operations, and `503` when disabled. The outer admin middleware may return `401` first. Only `status` is available when disabled.
