# HookLens

**Webhook Inspection, Debugging & Replay Platform**

HookLens is a web-based developer tool for capturing, inspecting, debugging, and replaying HTTP webhook requests.

It helps developers understand incoming webhook events, troubleshoot failed deliveries, and test integrations by replaying previously captured requests.

## The Problem

Webhook debugging can be difficult when incoming events are not easily accessible, failures are hard to reproduce, or developers need to manually resend requests.

HookLens aims to simplify this process by providing a centralized platform to capture webhook events, inspect their contents, replay requests, and analyze delivery responses.

## Planned Features

- Configure public webhook endpoints for created inboxes.
- Replay captured requests to configurable destination URLs.
- Record replay status codes, response bodies, duration, and errors.
- View replay attempts and their outcomes.

## Current Functional Milestone

Webhook captures, event lists, and event details are persisted in the development Supabase PostgreSQL database. Event retrieval is newest-first and omits raw request bytes; sensitive headers are redacted. See [docs/WEBHOOK_CAPTURE.md](./docs/WEBHOOK_CAPTURE.md) for setup and Postman instructions.

The React dashboard supports password login through the backend's HttpOnly session cookie and can replay a selected event to an HTTP or HTTPS destination. It sends the destination and optional Authorization/X-API-Key replacements through the browser-authenticated route; the backend uses the original captured method and request bytes. Replay delivery status, response details, timing, and safe error codes are shown in the event detail view. The backend-only replay token remains server-side. Configure `DASHBOARD_PASSWORD`, `DASHBOARD_SESSION_SECRET`, and `DASHBOARD_ORIGIN` in ignored `backend/.env`; see [docs/REPLAY_SECURITY.md](./docs/REPLAY_SECURITY.md).

Authenticated dashboard users can create named inboxes, copy a one-time webhook URL, and switch the event list between inboxes. The raw receiving token is generated with Node's cryptographic random source; only its SHA-256 hash is stored. By default, generated URLs use the backend bind address and actual `PORT` (default `127.0.0.1:5000`), not Vite's port. Set `WEBHOOK_BASE_URL` in ignored `backend/.env` to advertise a public HTTP(S) origin for deployment. See [docs/WEBHOOK_CAPTURE.md](./docs/WEBHOOK_CAPTURE.md) for Postman instructions.

The replay-attempt migration was applied to the configured development Supabase database on 13 December 2026. Prisma reports the schema up to date, and the `ReplayAttempt` table, `ReplayStatus` enum, expected columns/index, and restrictive event foreign key were verified. An end-to-end replay to the local receiver returned API HTTP 201 and delivery status `SUCCEEDED` with receiver HTTP 200; the same attempt remained in Supabase after a graceful backend restart.

For local replay API testing, set a random `REPLAY_API_TOKEN` of at least 32 bytes in ignored `backend/.env`. The server binds to `127.0.0.1` by default, and the Vite proxy forwards `/api` requests to that address. See the replay security guide for the request contract and configuration details.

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

Persistent webhook capture, event list/detail retrieval, and the backend replay API are implemented. See [PROJECT_STATUS.md](./PROJECT_STATUS.md) for implementation progress and upcoming tasks.

## Project Scope

Previous replay results are shown during the current dashboard session. Replay history retrieval is not yet available through an API, so earlier attempts are not restored after a page reload. The initial goal is to build a functional webhook capture, inspection, and replay workflow.

Advanced features such as background queues, automated retry infrastructure, and distributed processing are outside the initial MVP scope.

