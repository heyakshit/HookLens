
# HookLens - Project Status

**Last Updated:** 13 December 2026

## Current Phase
Milestone C — Replay orchestration service (Step 3C)

## Completed
- [x] Project directory created
- [x] Git initialized locally
- [x] Project folders created
- [x] Initial documentation created
- [x] Initialize Express backend with health-check endpoint
- [x] Connect React frontend to backend health-check through Vite proxy
- [x] Capture webhook requests in a bounded in-memory event store
- [x] List and inspect captured webhook events from the React dashboard
- [x] Define Prisma models for webhook inboxes and events
- [x] Validate schema and generate Prisma Client
- [x] Generate and review the initial SQL migration
- [x] Apply the initial migration to the development Supabase database
- [x] Add a reusable Prisma Client with the PostgreSQL adapter
- [x] Add secure local inbox provisioning with a hashed database token
- [x] Persist webhook captures with raw request bytes
- [x] Verify JSON, text, empty, form, and binary captures against the development database
- [x] Read event lists and individual event details from PostgreSQL
- [x] Preserve newest-first ordering, response shapes, redacted headers, and omission of raw request bytes
- [x] Remove the temporary in-memory event cache
- [x] Verify persistent retrieval with existing development database events
- [x] Define ReplayAttempt status and persistence fields with an additive migration
- [x] Validate the replay schema and generate Prisma Client
- [x] Add destination URL validation and injected DNS/IP classification tests
- [x] Document the development-only loopback exception and remaining DNS pinning work
- [x] Add native HTTP/HTTPS transport pinned to validated destination addresses
- [x] Verify the connected socket peer before sending the request body
- [x] Preserve HTTP Host and TLS identity checks, disable redirects and connection reuse
- [x] Bound response body bytes and enforce an overall request timeout
- [x] Test HTTP, TLS, timeout, connection failure, redirects, peer validation, and body limits
- [x] Exercise the transport against the local webhook receiver
- [x] Add a replay service that loads the original event and raw bytes from PostgreSQL
- [x] Preserve the stored method and raw request bytes without accepting caller-supplied payloads
- [x] Filter sensitive, proxy, hop-by-hop, transport-controlled, and receiving-token headers
- [x] Allow only validated Authorization and X-API-Key replacement headers
- [x] Execute deliveries only through the destination validator and pinned transport
- [x] Classify HTTP responses, transport errors, and timeouts without persisting attempts
- [x] Test replay orchestration with injected dependencies and a local HTTP server

## Upcoming Tasks
- [ ] Review and apply the replay-attempt migration to the development database
- [ ] Persist replay attempts using the existing ReplayAttempt schema (Step 3D)
- [ ] Add a replay API route and authentication for the local MVP
- [ ] Integrate the replay service with the frontend and test the complete workflow
- [ ] Test and document the complete replay workflow
