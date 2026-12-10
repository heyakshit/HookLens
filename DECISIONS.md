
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
- Captured events use a bounded in-memory store (up to 500 events) until database persistence is implemented.
- The API redacts common credential headers before storing captured request headers.
- The store is cleared whenever the backend process restarts; it does not claim durable persistence.

## Database Foundation
- Webhook inboxes and events are modeled as a one-to-many PostgreSQL relationship using Prisma ORM 7.
- Event headers and parsed JSON bodies use JSONB; raw request bytes are stored separately for future signature validation and faithful replay.
- SHA-256 inbox token hashes are unique; raw endpoint tokens must not be stored or returned with events. Captured paths should redact the receiving token.
- Event deletion is restricted when an inbox is deleted so event history is retained.
- The initial schema migration is additive. The Express capture routes still use the in-memory store until the persistence integration milestone.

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
