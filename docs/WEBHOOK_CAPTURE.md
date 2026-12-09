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

Events are held in a backend-process in-memory store capped at 500 entries. The newest event is first; older events are discarded when the cap is reached. Restarting the backend clears the store. PostgreSQL persistence and Prisma migrations are not configured for this milestone, even though Prisma-related setup files and packages exist in the repository.

This demo does not implement authentication, durable storage, webhook signature validation, replay, or public internet ingress. Postman must be able to reach the local backend.
