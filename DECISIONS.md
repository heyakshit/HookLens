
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

## Initial Webhook Event Storage
- The event list/detail routes still use a bounded in-memory cache (up to 500 events) while their database integration is deferred.
- New captures are persisted before being mirrored into that cache; restarting the backend clears the cache but does not remove database records.
- Common credential and inbox-token headers are redacted before event records and API responses are created.

## Database Foundation
- Webhook inboxes and events are modeled as a one-to-many PostgreSQL relationship using Prisma ORM 7.
- Event headers and parsed JSON bodies use JSONB; raw request bytes are stored separately for future signature validation and faithful replay.
- SHA-256 inbox token hashes are unique; raw endpoint tokens must not be stored or returned with events. Captured paths should redact the receiving token.
- Event deletion is restricted when an inbox is deleted so event history is retained.
- The initial schema migration is additive. Capture now writes to Prisma; list/detail retrieval remains cache-backed until its separate integration step.

## Persistent Capture Stage 1
- A single Prisma Client is exported from `src/lib/prisma.js` using the existing `@prisma/adapter-pg`; runtime reads `DATABASE_URL` while Prisma CLI continues using `DIRECT_URL`.
- Receiving URLs use a cryptographically random token; only its SHA-256 hash is stored in `WebhookInbox`.
- The local provisioning command stores the actual development token in ignored `backend/.env.local` and never prints it.
- Request bytes are captured before parsing. JSON and text bodies retain structured API representations; other media types retain bytes and nullable JSON bodies.
- Captured request paths use a token-redacted route template. The existing event retrieval endpoints remain cache-backed until their separate integration step.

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
