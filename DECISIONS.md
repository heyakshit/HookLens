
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
