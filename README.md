# HookLens

**Webhook Inspection, Debugging & Replay Platform**

HookLens is a web-based developer tool for capturing, inspecting, debugging, and replaying HTTP webhook requests.

It helps developers understand incoming webhook events, troubleshoot failed deliveries, and test integrations by replaying previously captured requests.

## The Problem

Webhook debugging can be difficult when incoming events are not easily accessible, failures are hard to reproduce, or developers need to manually resend requests.

HookLens aims to simplify this process by providing a centralized platform to capture webhook events, inspect their contents, replay requests, and analyze delivery responses.

## Planned Features

- Create named inboxes and configurable public webhook endpoints.
- Replay captured requests to configurable destination URLs.
- Record replay status codes, response bodies, duration, and errors.
- View replay attempts and their outcomes.

## Current Functional Milestone

The first webhook capture demo is implemented. Send JSON to `POST /api/inboxes/demo/webhooks` to capture an event, then browse it in the React dashboard. The current event store is in memory and is cleared when the backend restarts. The Prisma schema and initial migration are applied to the development Supabase database, but the capture API is not database-backed yet. See [docs/WEBHOOK_CAPTURE.md](./docs/WEBHOOK_CAPTURE.md) for setup and Postman instructions.

## Tech Stack

- Frontend: React + Vite
- Backend: Node.js + Express
- Database: PostgreSQL
- ORM: Prisma 7.10.1 (schema foundation; runtime persistence planned)
- Styling: Tailwind CSS (planned)

*The technology stack will be updated to reflect the actual implementation.*

## Project Structure

```text
HookLens/
├── frontend/
├── backend/
├── docs/
├── README.md
├── PROJECT_STATUS.md
├── DECISIONS.md
└── .gitignore
```

## Project Status

The database foundation is applied to the development Supabase project; webhook capture still uses the in-memory store. See [PROJECT_STATUS.md](./PROJECT_STATUS.md) for implementation progress and upcoming tasks.

## Project Scope

The initial goal is to build a functional webhook capture, inspection, and replay workflow.

Advanced features such as background queues, automated retry infrastructure, and distributed processing are outside the initial MVP scope.

