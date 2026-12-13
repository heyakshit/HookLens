# First Webhook Capture Demo

HookLens can receive webhook requests through a tokenized inbox and persist each capture to PostgreSQL. The dashboard reads the same persisted records through the event list and detail APIs.

## Start the application

Open two terminals from the repository root.

Terminal 1, backend:

```sh
cd backend
npm install
npm run dev
```

Terminal 2, frontend:

```sh
cd frontend
npm install
npm run dev
```

Open the Vite URL printed in the frontend terminal (normally `http://localhost:5173`). The frontend calls relative `/api` routes; Vite forwards them to the backend at `http://localhost:5000`.

## Capture a request with Postman

1. From `backend/`, provision a local inbox once:

   ```sh
   npm run inbox:create -- "HookLens local demo"
   ```

   The command creates an inbox row in the development database and saves the actual token to ignored `backend/.env.local`. It never prints the token and refuses to overwrite an existing token file. Open that file locally and copy the token value into Postman.
2. Create a request with method **POST** and URL `http://localhost:5000/api/inboxes/<token>/webhooks`, replacing `<token>` with the value saved locally.
3. Select **Body → raw → JSON**. Postman will set `Content-Type: application/json`.
4. Send a payload such as:

```json
{
  "event": "payment.succeeded",
  "paymentId": "pay_demo_123",
  "amount": 2499,
  "currency": "INR"
}
```

The API returns **201 Created** with `status`, `message`, `eventId`, and the captured `event`. Unknown tokens return `404`. Credential headers such as `Authorization`, `Cookie`, and API-key headers are stored as `[REDACTED]`. The returned event omits `rawBody`, and its path uses a token-redacted route template.

The dashboard refreshes every three seconds. After signing in, create an inbox and copy its generated URL; the URL is shown only in the creation response and dashboard state. Select an inbox to see only its events, or choose **All inboxes** to retain the existing all-event view. Select an event to load its details, including the request headers and formatted JSON body.

## Create a dashboard inbox and capture a webhook locally

1. Start the backend and frontend as described above, then sign in to the dashboard.
2. Select **Create inbox**, enter a name, and submit. Copy the displayed webhook URL immediately. The raw token cannot be recovered from the database or inbox list after this response is gone.
3. In Postman, create a **POST** request and paste the copied URL. With the default local backend settings it has this form:

   ```text
   http://127.0.0.1:<PORT>/api/inboxes/<TOKEN>/webhooks
   ```

   `<PORT>` is the backend's configured `PORT`, defaulting to `5000`; it is not Vite's port. The URL points directly to the backend capture route.
4. Select **Body → raw → JSON**, enter a synthetic payload, and send. The capture route returns `201 Created` with the `eventId` and captured event.
5. The newly created inbox is selected in the dashboard. Its event appears on the next three-second poll. Select it to inspect headers and body. Use the inbox selector to switch between listed inboxes or **All inboxes**. HookLens does not automatically seed a `DEMO` inbox.

The dashboard uses `POST /api/dashboard/inboxes` and `GET /api/dashboard/inboxes`, both behind the existing HttpOnly dashboard session. Creation stores only the SHA-256 token hash. The one-time URL contains the raw token, so copy and handle it as a secret; it is never included in inbox-list responses or server logs.

By default, the generated URL origin is based on the backend's actual bind host and `PORT` (local binding defaults to `127.0.0.1`, port defaults to `5000`). To advertise a deployed endpoint, set `WEBHOOK_BASE_URL` in ignored `backend/.env`, for example `https://hooks.example.com`. It must be an HTTP(S) origin without a path, query, fragment, or credentials. A wildcard bind such as `0.0.0.0` requires this setting so HookLens does not publish an unusable wildcard URL. Configure the public origin reachable by the webhook sender; do not use the Vite development-server origin.

## API routes

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Confirm the API is running. |
| `POST` | `/api/inboxes/:token/webhooks` | Capture a request using the inbox's receiving token and return its event ID. |
| `GET` | `/api/events` | Return `{ "events": [...], "count": n }`, newest first. |
| `GET` | `/api/events?inboxId=<uuid>` | Return newest events for one inbox, with the same response shape. |
| `GET` | `/api/events/:id` | Return `{ "event": {...} }`, or `404` when it does not exist. |
| `GET` | `/api/dashboard/inboxes` | Authenticated list of inbox IDs, names, and creation timestamps; receiving tokens are omitted. |
| `POST` | `/api/dashboard/inboxes` | Authenticated inbox creation; accepts `{ "name": "..." }` and returns a one-time `webhookUrl`. |

The capture route accepts empty bodies, JSON, plain text, URL-encoded forms, and other content types up to 100 KB. JSON is parsed into its structured value, text and URL-encoded forms are represented as text/objects, and other binary content has a nullable structured body. Exact input bytes are saved separately in `rawBody`. Malformed JSON returns `400`.

## Storage and limitations

New events are persisted in PostgreSQL before the capture API responds. `GET /api/events` reads the newest 500 events from PostgreSQL, ordered by `receivedAt` descending, and returns `{ "events": [...], "count": n }`. `GET /api/events/:id` reads an individual event by UUID and returns `{ "event": {...} }`; unknown or malformed IDs return `404`. The 500-event list limit preserves the previous dashboard behavior while avoiding an unbounded response. Because both capture and retrieval use PostgreSQL, a newly captured event appears on the next dashboard poll and remains available after a backend restart.

The API serializer omits `rawBody` from both list and detail responses. Sensitive headers are redacted before storage and re-redacted on retrieval. The list route accepts an optional valid inbox UUID filter; without it, the established all-inbox newest-first listing is unchanged. Prisma query errors use the existing centralized Express error handler, which returns a generic `500` message to clients.

## Database foundation

Prisma ORM 7.10.1 models a `WebhookInbox` with a unique SHA-256 token hash, optional name, and creation timestamp. Each `WebhookEvent` belongs to one inbox through a foreign key. Events store their method, path, content type, headers, nullable JSON body, original raw bytes, and received timestamp. Event history is protected from accidental inbox deletion with a restrictive foreign key. The raw endpoint token is saved only in the ignored local token file during development; it is never stored in the database or returned with events.

The initial migration is in `backend/prisma/migrations/20261210000000_init_webhook_storage/`. It creates the inbox and event tables, the unique token-hash index, indexes for newest-first queries globally and per inbox, and the foreign-key constraint. The generated SQL was reviewed and applied to the configured development Supabase database on 10 December 2026. The API uses Prisma for capture writes and event list/detail reads; Stage 2 required no schema migration.

Stage 1 was verified against the development database with JSON, text, empty, URL-encoded, binary, and untyped bodies. The verification inbox and synthetic events remain in the development database; they were not deleted.

The reusable Prisma Client uses the installed PostgreSQL adapter and runtime `DATABASE_URL`; Prisma CLI configuration continues to read `DIRECT_URL`. Safe placeholder formats are in `backend/.env.example`. This migration was applied with `prisma migrate deploy`, which does not require a shadow database. Future `migrate dev` work needs one. This environment has no configured `SHADOW_DATABASE_URL` or local PostgreSQL service; the simplest development setup is to run local PostgreSQL and configure a separate local shadow database URL, never reuse the Supabase target URL. See the [Prisma v7 shadow database guidance](https://www.prisma.io/docs/orm/v7/prisma-migrate/understanding-prisma-migrate/shadow-database).

Webhook capture does not implement authentication, signature validation, or public internet ingress. The authenticated replay API and attempt persistence architecture are documented in [REPLAY_SECURITY.md](./REPLAY_SECURITY.md). The `ReplayAttempt` migration and a successful local-receiver replay with same-attempt persistence across a backend restart were verified against the development Supabase database on 13 December 2026. Postman must be able to reach the local backend. Do not send real secrets in event bodies; sensitive request headers are redacted before storage.
