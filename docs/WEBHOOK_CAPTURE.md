# First Webhook Capture Demo

HookLens can receive JSON webhook requests, keep them in the running backend process, and display and inspect them in the React dashboard.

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

1. Create a request with method **POST** and URL `http://localhost:5000/api/inboxes/demo/webhooks`.
2. Select **Body → raw → JSON**. Postman will set `Content-Type: application/json`.
3. Send a payload such as:

```json
{
  "event": "payment.succeeded",
  "paymentId": "pay_demo_123",
  "amount": 2499,
  "currency": "INR"
}
```

The API returns **201 Created** with `status`, `message`, `eventId`, and the captured `event`. Common credential headers such as `Authorization`, `Cookie`, and `X-API-Key` are stored as `[REDACTED]`.

The dashboard refreshes every three seconds. Select an event to load its details, including the request headers and formatted JSON body. Send another POST with a different body to see a second event at the top of the list.

## API routes

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Confirm the API is running. |
| `POST` | `/api/inboxes/:inboxId/webhooks` | Capture a JSON request and return its event ID. |
| `GET` | `/api/events` | Return `{ "events": [...], "count": n }`, newest first. |
| `GET` | `/api/events/:id` | Return `{ "event": {...} }`, or `404` when it does not exist. |

The capture route requires a JSON content type and body. Unsupported content types return `415`, a missing JSON body returns `400`, and malformed JSON is returned as a `400` error by the central Express error handler. Request bodies are limited to 100 KB.

## Storage and limitations

Events are still held in a backend-process in-memory store capped at 500 entries. The newest event is first; older events are discarded when the cap is reached. Restarting the backend clears the store. The Prisma schema foundation is described below, but the capture routes have not been switched to database persistence.

## Database foundation

Prisma ORM 7.10.1 models a `WebhookInbox` with a unique SHA-256 token hash, optional name, and creation timestamp. Each `WebhookEvent` belongs to one inbox through a foreign key. Events store their method, path, content type, headers, nullable JSON body, original raw bytes, and received timestamp. Event history is protected from accidental inbox deletion with a restrictive foreign key. The raw endpoint token must not be stored or returned in event responses; captured paths should redact it.

The initial migration is in `backend/prisma/migrations/20261210000000_init_webhook_storage/`. It creates the inbox and event tables, the unique token-hash index, indexes for newest-first queries globally and per inbox, and the foreign-key constraint. The generated SQL was reviewed and applied to the configured development Supabase database on 10 December 2026. A read-only schema comparison reported no difference, and both tables were empty after application. The Express capture API still uses in-memory storage; schema presence does not mean the API is database-backed.

Prisma CLI configuration reads `DIRECT_URL`. This migration was applied with `prisma migrate deploy`, which does not require a shadow database. Future `migrate dev` work needs one. This environment has no configured `SHADOW_DATABASE_URL` or local PostgreSQL service; the simplest development setup is to run local PostgreSQL and configure a separate local shadow database URL, never reuse the Supabase target URL. See the [Prisma v7 shadow database guidance](https://www.prisma.io/docs/orm/v7/prisma-migrate/understanding-prisma-migrate/shadow-database).

This demo does not implement authentication, durable storage, webhook signature validation, replay, or public internet ingress. Postman must be able to reach the local backend.
