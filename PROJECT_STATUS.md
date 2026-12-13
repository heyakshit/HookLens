
# HookLens - Project Status

**Last Updated:** 13 December 2026

## Current Phase
Milestone C — Replay persistence and API (Step 3D)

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
- [x] Refactor replay service into preparation and prepared execution without duplicate lookups or DNS resolution
- [x] Sanitize destination URLs for persistence while using the exact validated URL for delivery
- [x] Persist replay attempts before and after synchronous delivery without holding a transaction open
- [x] Add route-specific bearer-token authentication and request validation for replay
- [x] Bind the backend to IPv4 loopback by default and require explicit host configuration for non-local binding
- [x] Keep the Vite API proxy aligned with the backend's IPv4 loopback binding
- [x] Test replay persistence outcomes, authentication order, request limits, and response safety
- [x] Redact replacement credentials from decoded and encoded destination path/query components before persistence
- [x] Apply shared credential-like header filtering to webhook capture, event responses, and replay forwarding
- [x] Add regression tests for credential URL encodings, sensitive header flows, and redacted placeholders

## Upcoming Tasks
- [ ] Review and apply the replay-attempt migration to the development database
- [ ] Configure a local backend-only REPLAY_API_TOKEN and test the endpoint against the development database after migration review
- [ ] Integrate replay controls and replay history with the frontend (Step 3E)
- [ ] Test and document the complete replay workflow
