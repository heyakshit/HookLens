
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
- The frontend checks `GET /api/health` to display whether the backend is reachable.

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
