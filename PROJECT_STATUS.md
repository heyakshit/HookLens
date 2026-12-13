
# HookLens - Project Status

**Last Updated:** 13 December 2026

## Current Phase
Milestone D — Frontend replay integration (backend browser-auth foundation complete)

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
- [x] Run the complete backend automated suite: 80 tests passed
- [x] Add injected-Prisma regression coverage for webhook capture and event list/detail redaction
- [x] Check the replay migration state and confirm its table and enum are not present in development Supabase
- [x] Apply the replay-attempt migration after project-owner approval
- [x] Verify Prisma migration status and the ReplayStatus enum, ReplayAttempt columns, index, and restrictive foreign key
- [x] Capture a synthetic webhook, replay it to the local receiver, and verify the persisted attempt in Supabase
- [x] Restart the backend and verify the same ReplayAttempt and original event remain available
- [x] Add backend dashboard login, session check, and logout endpoints
- [x] Add browser-session replay route while retaining backend-only replay-token authentication
- [x] Verify password checking, session cookies, Origin checks, expiration, tampering, logout, and direct replay authentication
- [x] Run the complete backend test suite after inbox integration: 94 tests passed
- [x] Add frontend login, startup session verification, and logout using the browser-safe API
- [x] Keep event fetching and polling gated behind authenticated session state
- [x] Run frontend lint and production build
- [x] Add destination URL and optional replacement-header inputs to the selected event detail view
- [x] Submit replays through the browser-authenticated dashboard route without exposing the replay token
- [x] Display delivery status, HTTP status, response body/truncation, duration, timestamps, and errors
- [x] Preserve replay progress/results in memory across session expiry while the request completes
- [x] Run frontend lint and production build after replay integration
- [x] Add authenticated inbox listing and creation without a database migration
- [x] Reuse cryptographic token generation and SHA-256 hashing for dashboard and CLI inbox creation
- [x] Generate one-time webhook URLs from the configured backend origin and actual server port
- [x] Filter event listing by selected inbox while preserving the unfiltered endpoint
- [x] Add frontend inbox creation, one-time URL display/copy, and inbox switching
- [x] Add focused tests for auth, token uniqueness/hash storage, URL generation, and capture association

## Deferred
- Replay-history API and restoration of previous attempt results after a page reload; deferred and not part of the current MVP.

## Inbox Integration Verification
- Focused inbox API tests verify URL generation from backend port/bind configuration and capture association using injected database clients.
- Live verification against the configured development database and already-running backend passed: dashboard login and inbox creation, URL token hash verification, webhook capture through the generated URL, inbox-scoped and all-inbox listing, and event detail retrieval.
- Historical events remained visible. The configured development database did not contain an inbox named `DEMO`; the dashboard lists the actual existing inboxes rather than assuming a seeded demo inbox.
- The live workflow created two synthetic inbox/event records. They were retained; no deletion or schema change was performed.
- The React UI was linted and production-built, but no browser-driven visual test was performed.

## Verification Notes
- Frontend lint and production build pass. The complete backend suite passes all 94 tests. The first sandboxed attempt failed because Node's test runner could not spawn child processes (`EPERM`); the elevated rerun completed successfully.
- A live browser-driven UI test was not performed. The authenticated local API workflow was tested against the configured running backend; frontend behavior was checked with lint and production build.
