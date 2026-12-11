
# HookLens - Project Decisions

## Project Direction
Build a webhook inspection, debugging, and replay platform.

## Technology Stack (Planned)
- Frontend: React + Vite
- Backend: Node.js + Express
- Database: PostgreSQL
- ORM: Prisma
- Styling: Tailwind CSS

## Development Approach
- Build the core MVP first.
- Understand concepts while implementing them.
- Test backend APIs using Postman.
- Avoid unnecessary complexity.

## Local Frontend and Backend Integration
- The Vite development server proxies `/api` requests to `http://localhost:5000`.
- The React app uses relative `/api` paths, so local development does not need separate CORS configuration.
- The frontend polls the events API every three seconds to display newly captured requests.

## Initial Webhook Event Storage (Stage 1 history)
- Stage 1 initially kept a bounded in-memory cache (up to 500 events) for list/detail routes while capture writes moved to PostgreSQL.
- That cache was a temporary compatibility measure and was removed in Stage 2 when retrieval switched to PostgreSQL.
- Common credential and inbox-token headers are redacted before event records are created, and again before retrieval responses are serialized.

## Database Foundation
- Webhook inboxes and events are modeled as a one-to-many PostgreSQL relationship using Prisma ORM 7.
- Event headers and parsed JSON bodies use JSONB; raw request bytes are stored separately for future signature validation and faithful replay.
- SHA-256 inbox token hashes are unique; raw endpoint tokens must not be stored or returned with events. Captured paths should redact the receiving token.
- Event deletion is restricted when an inbox is deleted so event history is retained.
- The initial schema migration is additive. Capture writes and list/detail retrieval use Prisma; no migration was needed for Stage 2.

## Persistent Capture Stage 1
- A single Prisma Client is exported from `src/lib/prisma.js` using the existing `@prisma/adapter-pg`; runtime reads `DATABASE_URL` while Prisma CLI continues using `DIRECT_URL`.
- Receiving URLs use a cryptographically random token; only its SHA-256 hash is stored in `WebhookInbox`.
- The local provisioning command stores the actual development token in ignored `backend/.env.local` and never prints it.
- Request bytes are captured before parsing. JSON and text bodies retain structured API representations; other media types retain bytes and nullable JSON bodies.
- Captured request paths use a token-redacted route template. Stage 1 initially used a temporary event cache; Stage 2 replaced it with persistent retrieval.

## Persistent Event Retrieval Stage 2
- `GET /api/events` queries the newest 500 database events, ordered by `receivedAt` descending, and returns `{ events, count }` where `count` is the number returned.
- `GET /api/events/:id` queries PostgreSQL by event UUID and returns `{ event }`, or the established 404 response for malformed or unknown IDs.
- Both read paths omit `rawBody` and defensively redact sensitive headers before serialization. Prisma errors flow through the existing centralized Express error middleware.
- Event retrieval uses the existing event table and indexes. The API contract remains compatible with the React dashboard, which continues polling every three seconds.
- The in-memory event store was removed; newly captured records appear in the next list request because capture and retrieval share PostgreSQL.

## MVP Scope
1. Capture incoming webhooks.
2. Store webhook requests.
3. Inspect captured events.
4. Replay captured requests.
5. Track replay responses and failures.

## Deferred Features
- Redis and BullMQ
- Background job queues
- Advanced retry mechanisms
- Analytics and advanced security features
