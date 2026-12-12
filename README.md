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

Webhook captures, event lists, and event details are persisted in the development Supabase PostgreSQL database. Event retrieval is newest-first and omits raw request bytes; sensitive headers are redacted. See [docs/WEBHOOK_CAPTURE.md](./docs/WEBHOOK_CAPTURE.md) for setup and Postman instructions.

The replay-attempt database schema and an additive migration are prepared for review; the migration has not been applied, and replay is not implemented yet.

A reusable destination URL/DNS/IP validator and pinned native HTTP/HTTPS transport foundation are in place. The transport uses validated addresses, verifies the connected peer and TLS identity, does not follow redirects, and bounds request duration and response bytes. No replay service or API invokes it yet; replay is not available. See [docs/REPLAY_SECURITY.md](./docs/REPLAY_SECURITY.md).

## Tech Stack

- Frontend: React + Vite
- Backend: Node.js + Express
- Database: PostgreSQL
- ORM: Prisma 7.10.1 with the PostgreSQL driver adapter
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

Persistent webhook capture and event list/detail retrieval are implemented. See [PROJECT_STATUS.md](./PROJECT_STATUS.md) for implementation progress and upcoming tasks.

## Project Scope

The initial goal is to build a functional webhook capture, inspection, and replay workflow.

Advanced features such as background queues, automated retry infrastructure, and distributed processing are outside the initial MVP scope.

