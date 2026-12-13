
# HookLens - Project Decisions

## Project Direction
Build a webhook inspection, debugging, and replay platform.

## Technology Stack (Current Implementation)
- Frontend: React + Vite
- Backend: Node.js + Express
- Database: PostgreSQL
- ORM: Prisma
- Styling: regular CSS (Tailwind CSS was part of the initial plan but is not used)

## Development Approach
- Build the core MVP first.
- Understand concepts while implementing them.
- Test backend APIs using Postman.
- Avoid unnecessary complexity.

## Local Frontend and Backend Integration
- At initial frontend/backend integration, the Vite development server proxied `/api` requests to `http://localhost:5000`. Step 3D changed the proxy target to `http://127.0.0.1:5000` to match the backend's IPv4 loopback binding.
- The React app uses relative `/api` paths, so local development does not need separate CORS configuration.
- The frontend polls the events API every three seconds to display newly captured requests.

## Initial Webhook Event Storage (Stage 1 history)
- Stage 1 initially kept a bounded in-memory cache (up to 500 events) for list/detail routes while capture writes moved to PostgreSQL.
- That cache was a temporary compatibility measure and was removed in Stage 2 when retrieval switched to PostgreSQL.
- Common credential and inbox-token headers are redacted before event records are created, and again before retrieval responses are serialized.

## Database Foundation
- Webhook inboxes and events are modeled as a one-to-many PostgreSQL relationship using Prisma ORM 7.
- Event headers and parsed JSON bodies use JSONB; raw request bytes are stored separately for future signature validation and faithful replay.
- SHA-256 inbox token hashes are unique; raw endpoint tokens must not be stored or returned with events. Captured paths should redact the receiving token.
- Event deletion is restricted when an inbox is deleted so event history is retained.
- The initial schema migration is additive. Capture writes and list/detail retrieval use Prisma; no migration was needed for Stage 2.

## Persistent Capture Stage 1
- A single Prisma Client is exported from `src/lib/prisma.js` using the existing `@prisma/adapter-pg`; runtime reads `DATABASE_URL` while Prisma CLI continues using `DIRECT_URL`.
- Receiving URLs use a cryptographically random token; only its SHA-256 hash is stored in `WebhookInbox`.
- The local provisioning command stores the actual development token in ignored `backend/.env.local` and never prints it.
- Request bytes are captured before parsing. JSON and text bodies retain structured API representations; other media types retain bytes and nullable JSON bodies.
- Captured request paths use a token-redacted route template. Stage 1 initially used a temporary event cache; Stage 2 replaced it with persistent retrieval.

## Dashboard Inbox Management
- `GET /api/dashboard/inboxes` requires a valid dashboard session and lists only inbox IDs, names, and creation timestamps. `POST /api/dashboard/inboxes` requires the dashboard session and exact configured Origin; it accepts an optional name, returns a one-time webhook URL, and never returns `tokenHash`.
- Dashboard and CLI provisioning share `generateInboxToken()` and `hashInboxToken()`. Tokens contain 32 cryptographically random bytes encoded as base64url. The unique database constraint on `tokenHash` is the final uniqueness guard; the dashboard retries a rare unique-hash collision before reporting failure.
- Generated webhook URLs use `WEBHOOK_BASE_URL` when configured. Otherwise they derive `http://<backend-bind-host>:<actual-PORT>` from the same bind and port helpers used by the server; local defaults are `127.0.0.1` and port 5000. Wildcard binds require an explicit advertised base URL. The setting must be an HTTP(S) origin without a path or credentials.
- `GET /api/events` remains compatible and returns all newest events when no filter is provided. `GET /api/events?inboxId=<uuid>` filters the same response to that inbox. No schema change was required; `WebhookEvent.inboxId` already records the relationship.

## Persistent Event Retrieval Stage 2
- `GET /api/events` queries the newest 500 database events, ordered by `receivedAt` descending, and returns `{ events, count }` where `count` is the number returned.
- `GET /api/events/:id` queries PostgreSQL by event UUID and returns `{ event }`, or the established 404 response for malformed or unknown IDs.
- Both read paths omit `rawBody` and defensively redact sensitive headers before serialization. Prisma errors flow through the existing centralized Express error middleware.
- Event retrieval uses the existing event table and indexes. The API contract remains compatible with the React dashboard, which continues polling every three seconds.
- The in-memory event store was removed; newly captured records appear in the next list request because capture and retrieval share PostgreSQL.

## Replay Persistence Foundation (Milestone C, Step 3A)
- Each replay is represented by a separate `ReplayAttempt` related to its original `WebhookEvent`; original events remain unchanged and event deletion remains restricted.
- Replay outcomes use `IN_PROGRESS`, `SUCCEEDED`, `HTTP_ERROR`, `TRANSPORT_ERROR`, and `TIMED_OUT` statuses. Attempts are indexed by event and newest start time.
- Persist only a sanitized destination URL and sanitized error code. Replacement credentials are not fields in the schema. The replay service must remove credentials and sensitive query values before writing the destination URL.
- Response headers are omitted from the initial schema to avoid persisting sensitive downstream headers. Response text has a 16,384-character database limit and a truncation flag.
- The additive migration was generated by diffing the previous committed schema against the new Prisma schema. It has not been applied to Supabase; review and approval precede application.

## Destination Security Foundation (Milestone C, Step 3B.1)
- At the end of Step 3B.1, replay destination validation existed as a reusable library in `src/lib/destination-url.js`; Step 3B.2 added the pinned transport. Step 3C connected both through the replay service, and Step 3D later added the authenticated API route and persistence described below.
- Use Node DNS lookup with all A/AAAA results and `ipaddr.js` range classification. Reject the destination if any result is not public unicast, except that a localhost name or loopback literal may resolve only to loopback when `NODE_ENV=development` and `ALLOW_LOCAL_REPLAY=true`.
- The local setting defaults to false in `.env.example`; production never permits the exception. Private, link-local, reserved, multicast, and mixed loopback/non-loopback answers remain denied.
- Validation returns the normalized destination and validated address candidates, including normalized connect address/family for mapped IPv6. Step 3B.2 added a transport that pins requests to these addresses. Redirects are not followed, so no redirect target is contacted.
- `ipaddr.js` is the only new runtime dependency because the validator needs maintained IPv4/IPv6 special-range and mapped-address classification. Tests use Node's built-in `node:test` and injected DNS responses, so they do not make network lookups.

## Pinned Outbound Transport Foundation (Milestone C, Step 3B.2)
- Outbound HTTP(S) requests use Node's native `http` and `https` modules. The transport accepts only the exact opaque result returned by `validateDestinationUrl()`, preventing callers from substituting an unchecked address list.
- DNS hostname connections use a custom lookup callback over the validated candidates only. The transport sends no request body until the connected socket's peer address matches a validated candidate; IPv4-mapped addresses are compared in their normalized connect form. IP literals connect directly to their validated connect address.
- HTTP `Host` retains the validated destination hostname and port. HTTPS keeps certificate validation enabled, checks the certificate against the original hostname/IP, sends SNI for DNS names, and omits SNI for IP literals.
- Use one request with no automatic redirects, proxy configuration, retries, or pooled sockets. Redirect responses are returned as HTTP responses without contacting their `Location`. Hop-by-hop, connection-nominated, host, transfer-encoding, and content-length input headers are removed or reconstructed. Response compression is requested as identity and not decompressed.
- The transport has a 10-second overall timeout and retains at most 16,384 response bytes, matching the replay response field's database limit. It counts received bytes independently of declared `Content-Length`; partial response details are returned with timeout/transport outcomes when available.
- At the end of Step 3B.2, the transport had been tested as an isolated library and against the local receiver; the later Step 3C service and Step 3D API/persistence work are recorded below.

## Replay Orchestration Service (Milestone C, Step 3C)
- `src/services/replay.service.js` exports `executeReplay({ eventId, destinationUrl, replacementHeaders })` and is independent of Express. It retrieves the selected event from PostgreSQL and selects only `id`, `method`, `headers`, and `rawBody`.
- The database `rawBody` bytes are authoritative. The service rejects caller-supplied `body` or `rawBody`, copies the stored bytes into a Buffer, preserves the stored method, and never mutates the original event.
- Outgoing headers are built by `src/lib/replay-headers.js`. It drops Authorization, Cookie, API/auth credentials, HookLens receiving-token headers, redacted placeholders, proxy headers, standard hop-by-hop headers, connection-nominated headers, and transport-controlled headers. Safe application headers are preserved.
- The only replacement credentials allowed are case-insensitive `authorization` and `x-api-key`. Names and values are validated; duplicate names and all other replacements are rejected with value-free messages. Replacements are neither persisted nor logged, and matching replacement values are removed from response bodies and error codes returned by the service.
- Destination validation and outbound requests reuse `destination-url.js` and `pinned-http-transport.js` directly. HTTP 2xx responses map to `SUCCEEDED`; other HTTP statuses map to `HTTP_ERROR`; the transport's timeout and transport-error kinds map to `TIMED_OUT` and `TRANSPORT_ERROR`.
- At the end of Step 3C, the service returned a sanitized result with status, HTTP status, bounded response text and truncation flag, duration, sanitized error code, and timestamps, without creating or updating `ReplayAttempt`. Step 3D adds persistence and route/auth integration as recorded below; frontend integration remains later work.

## Replay Persistence and API (Milestone C, Step 3D)
- `replay.service.js` separates `prepareReplay()` from `executePreparedReplay()`. Preparation loads the event once, validates and resolves the destination once, and keeps the exact validated destination and request data in private in-memory state. Prepared execution reuses that state and the pinned transport; `executeReplay()` remains as a convenience wrapper.
- `replay-attempt.service.js` creates an `IN_PROGRESS` row before delivery and updates it with the final outcome afterward. No database transaction stays open during network I/O. HTTP errors, transport errors, and timeouts are persisted as completed attempts. If the process stops between writes, the row may remain `IN_PROGRESS` with an ambiguous outcome; a failed final database update returns an error and is not reported as a successfully persisted attempt.
- The stored destination is sanitized from the same validated URL used by transport. URL credentials, sensitive query values, credential-like path values, and occurrences of the supplied replacement credential values are removed or redacted. This sanitizer is for persistence only and never changes the delivery target. Replacement credentials are not stored; response text and error codes are bounded and scrubbed before persistence.
- `POST /api/events/:id/replays` is a synchronous backend-only endpoint. It accepts only `destinationUrl` and optional validated `replacementHeaders`, rejects caller-provided `body`/`rawBody`, and returns `201 { attempt }` when the attempt is persisted. A delivery failure is represented by the attempt status rather than an HTTP error response.
- The route uses a backend-only bearer token from `REPLAY_API_TOKEN`, at least 32 UTF-8 bytes, compared as fixed-size SHA-256 digests with `timingSafeEqual`. It is never placed in a Vite variable. Authentication runs before the route JSON parser and before event lookup. The route body limit is 8 KB.
- The shared sensitive-header classifier is applied before event storage, during list/detail serialization, and when preparing outbound replay headers. Credential-like custom names are redacted/filtered, and redacted placeholders are never forwarded. Replacement Authorization and X-API-Key values remain supported.
- Destination replacement-credential scrubbing compares decoded URL path/query components and their nested percent-encoded forms before persistence. Only the sanitized copy is stored; delivery continues to use the unchanged validated destination.
- The backend binds to `127.0.0.1` by default. Setting `API_LOCAL_ONLY=false` requires an explicit `API_HOST`; this is an explicit deployment choice. Vite targets `127.0.0.1:5000` so local proxy behavior remains consistent.
- At the end of Step 3D, migration `20261211000000_add_replay_attempts` still needed to be applied to Supabase, and neither the browser replay UI nor a replay-history endpoint was included at that checkpoint. The browser replay UI was added in the later frontend integration; replay-history retrieval remains deferred.
- The initial Step 3E read-only check on 13 December 2026 found the migration pending and both `public."ReplayAttempt"` and `public."ReplayStatus"` absent; no write was performed during that check. After explicit project-owner approval, `prisma migrate deploy` applied the migration. `prisma migrate status` then reported the schema up to date, and catalog checks confirmed the enum labels, all 11 expected table columns, the event/start-time index, and the foreign key's `ON DELETE RESTRICT` action. End-to-end replay persistence and backend-restart verification were still pending at that checkpoint and were completed later as recorded below.
- Step 3E end-to-end verification completed on 13 December 2026 using a synthetic captured POST and the local `/inspect` receiver. The authenticated replay API returned HTTP 201 with `SUCCEEDED` and receiver HTTP 200; the receiver confirmed the original method, payload, and safe test header, with authorization/cookie headers absent. A read-only Supabase query matched the response and showed the completed attempt fields. After a graceful backend restart, the same attempt ID and event were still present with the same status and timestamps. Replay history remains database-only because no history GET endpoint exists.

## Browser Dashboard Authentication and Frontend Replay
- The browser never receives `REPLAY_API_TOKEN`. A separate backend-configured `DASHBOARD_PASSWORD` is checked with scrypt and a timing-safe digest comparison.
- Successful login issues an opaque, HMAC-signed session cookie marked HttpOnly and SameSite=Strict. Production cookies are Secure. Sessions are stored in process memory, expire, and are invalidated by logout; restarting the backend invalidates all sessions.
- Login, logout, and browser replay require an exact configured `DASHBOARD_ORIGIN` match. The browser replay route validates the session and then reuses the existing replay-token middleware and replay router; the direct bearer-token replay endpoint is unchanged.
- This is one shared dashboard credential, not user management. Session state is process-local and no login rate limiter is included in this MVP. Existing event list/detail endpoints remain unauthenticated.
- The React client uses one same-origin API helper with `credentials: 'include'` for session, login, logout, and event requests. It never stores the password or session cookie in Web Storage and never sends `REPLAY_API_TOKEN`. The dashboard mounts only after session verification succeeds; logout or expiry unmounts it and stops its event polling.
- The selected event detail view submits `{ destinationUrl, replacementHeaders? }` to `/api/dashboard/events/:id/replays` through that same helper. The backend remains authoritative for replay payload, URL/DNS security, and allowed replacement headers; the frontend never supplies the event body or raw bytes.
- The UI presents the returned attempt's status, HTTP status, response body/truncation, duration, start/completion timestamps, and safe error code. A replay result and in-flight state remain in parent React memory if the dashboard session expires during the request, so a completed response can be shown again after signing in and selecting the event. Results are not restored after a page reload because there is no replay-history GET endpoint.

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
