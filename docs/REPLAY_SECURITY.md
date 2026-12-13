# Replay Destination Security

## Validation foundation

`backend/src/lib/destination-url.js` validates HTTP and HTTPS destination URLs and resolves DNS hostnames using Node's `dns.lookup()` with `all: true`. It validates every returned IPv4 and IPv6 address before allowing a destination. IP literals receive the same classification without DNS lookup.

The validator normalizes hostnames, checks ports, and rejects malformed URLs, URL credentials, fragments, and invalid hostnames. `ipaddr.js` classifies IPv4 and IPv6 special ranges, including loopback, private, link-local, reserved, multicast, and IPv4-mapped IPv6. A hostname is accepted only when all resolved addresses are public unicast, except for the explicit localhost development exception below.

The validator returns the normalized URL, protocol, hostname, port, and validated address candidates without making a request. The Step 3D replay service consumes that result and passes it to the pinned transport; the transport does not perform another DNS lookup.

## Local receiver exception

Loopback targets, including the local receiver at `http://127.0.0.1:6000`, are rejected by default. They are accepted only when both conditions hold:

- `NODE_ENV=development`
- `ALLOW_LOCAL_REPLAY=true`

The exception applies only to `localhost` names or loopback IP literals, and every DNS answer must be loopback. A mixed loopback/public answer is rejected. Private, link-local, reserved, multicast, and other non-public addresses remain rejected even when the exception is enabled. Production never enables the exception, even if `ALLOW_LOCAL_REPLAY=true` is set.

The safe example setting in `backend/.env.example` is `ALLOW_LOCAL_REPLAY=false`. The Step 3D replay route reaches the validator through the replay service; localhost is available only when both development conditions are met.

## Pinned transport foundation

`backend/src/lib/pinned-http-transport.js` sends one native Node HTTP or HTTPS request using the exact destination object returned by the validator. The object is frozen and branded inside the validator module; the transport rejects copied or caller-constructed objects. For DNS names, its custom lookup returns only the already validated addresses and never calls DNS again. For literal addresses it connects directly to the normalized validated address. Before sending the request body it checks the socket's actual peer address against the validated set.

The transport preserves the original hostname and port in the HTTP `Host` header. HTTPS enables normal certificate validation, checks the certificate against the original hostname or IP literal, sends SNI for DNS hostnames, and omits SNI for IP literals. Native `http`/`https` does not follow redirects, and each request uses a one-off connection. It does not configure proxies or retry another unvalidated address.

The default overall request timeout is 10 seconds. Response bodies are streamed, with at most 16,384 bytes retained to match the `ReplayAttempt.responseBody` database limit. The transport counts bytes actually received rather than trusting `Content-Length`, indicates truncation, and keeps partial response details when a timeout or interrupted response occurs after headers arrive. It requests `Accept-Encoding: identity`; compressed responses are not decompressed. HTTP error statuses are returned as HTTP responses and classified by the replay service as unsuccessful deliveries, not transport failures.

## Replay service (Step 3C)

`backend/src/services/replay.service.js` exports `executeReplay({ eventId, destinationUrl, replacementHeaders })`. It is independent of Express. The service loads the event from PostgreSQL by ID, selecting its method, original headers, and `rawBody` bytes. The stored bytes are the only replay payload source; caller-supplied `body` and `rawBody` fields are rejected. The parsed JSON `body` is not used, and the source event is not changed.

`backend/src/lib/sensitive-headers.js` supplies the shared sensitive-header classifier used when storing captured headers, serializing event responses, and preparing replay headers. It redacts common credentials and custom header names containing credential terms such as `secret`, `token`, `api-key`, `signature`, `authorization`, or `cookie`. `backend/src/lib/replay-headers.js` also removes redacted placeholders, proxy headers, hop-by-hop headers, `Connection`-nominated headers, and transport-controlled headers. Safe application headers such as `Content-Type`, `Accept`, and `User-Agent` are retained. Explicit `Authorization` and `X-API-Key` replacements remain supported; redacted placeholders are rejected. The pinned transport reconstructs `Host`, `Content-Length`, `Connection`, and `Accept-Encoding`.

Replacement credentials are limited to `Authorization` and `X-API-Key`, with case-insensitive names. Other names, duplicate spellings, non-string values, and invalid HTTP header values are rejected. Replacement values are not logged or persisted. Response text and error codes redact literal values plus common JSON, URL, Base64, and Basic-auth component representations. Arbitrary transformations by a remote destination cannot be reliably recognized.

The service passes the validator's result directly to the pinned transport. HTTP 2xx responses are `SUCCEEDED`; other completed HTTP responses, including 3xx, 4xx, and 5xx, are `HTTP_ERROR`. Transport failures are `TRANSPORT_ERROR`, and timeouts are `TIMED_OUT`. Its result includes status, HTTP status, bounded response text, truncation, duration, safe error code, and timestamps. It does not expose request headers, raw request bytes, DNS candidates, destination URL, or stack traces.

## Replay persistence and API (Step 3D)

`backend/src/services/replay-attempt.service.js` coordinates a synchronous attempt. It prepares the replay first, creates an `IN_PROGRESS` row, performs network delivery without an open database transaction, then updates that row with the delivery result. HTTP 3xx/4xx/5xx responses, connection failures, and timeouts are recorded as attempt outcomes. The original `WebhookEvent` remains unchanged. If execution throws unexpectedly after row creation, the service writes a generic transport failure where possible. If the final database update fails, the API returns a server error and does not claim the outcome was saved. A process interruption can leave an `IN_PROGRESS` row; that is an ambiguous outcome.

Preparation loads the event and `rawBody` from PostgreSQL once, validates the destination once, and retains the validated destination privately until delivery. `executePreparedReplay()` uses that same destination object and the pinned transport without a second DNS lookup. For persistence, a separate sanitizer removes URL user information and redacts sensitive query values, credential-like path values, and supplied replacement credentials found in decoded query/path components. It accounts for repeated percent encoding and URL query/path serializer differences. It never substitutes the sanitized URL into the outbound request. Replacement credentials are not saved. Response text is redacted and capped to the schema's 16,384-character field; response headers are not stored.

### API and authentication

`POST /api/events/:id/replays` requires `Authorization: Bearer <token>` and accepts an `application/json` object:

```json
{
  "destinationUrl": "https://example.test/webhook",
  "replacementHeaders": {
    "authorization": "Bearer example-token"
  }
}
```

`replacementHeaders` is optional and only `Authorization` and `X-API-Key` are accepted. Unknown fields and caller-supplied `body` or `rawBody` are rejected. The endpoint returns `201` with an `{ "attempt": { ... } }` envelope after persistence; the attempt contains its ID, event ID, status, HTTP status, bounded response body, truncation flag, duration, safe error code, and timestamps. It omits destination URLs, request headers, request bytes, credentials, DNS data, and stack traces. `SUCCEEDED`, `HTTP_ERROR`, `TRANSPORT_ERROR`, and `TIMED_OUT` describe delivery outcome. A delivery failure still returns 201 if it was successfully persisted.

Missing or invalid credentials return 401. Replay authentication that is not configured returns 503. Invalid requests and destinations return 400; missing events return 404; unexpected or persistence failures return 500. Authentication executes before route body parsing and before event lookup. The replay parser has an 8 KB limit; the webhook route's raw-body parser remains separate.

Set `REPLAY_API_TOKEN` in ignored `backend/.env` (loaded by the existing `dotenv/config` setup), using at least 32 random bytes. Generate a local value with Node's `crypto.randomBytes(32).toString('base64url')`, then keep it only in the backend environment. Do not use a `VITE_*` variable or expose the token to React. The checked-in `.env.example` contains only a blank placeholder. For local development, the server binds to `127.0.0.1`. Binding elsewhere requires explicit `API_LOCAL_ONLY=false` and `API_HOST` configuration. Vite's `/api` proxy targets `http://127.0.0.1:5000`.

### Browser dashboard authentication

The direct `POST /api/events/:id/replays` endpoint remains protected by `Authorization: Bearer <REPLAY_API_TOKEN>`. React must never call it with that token. The browser uses these same-origin endpoints instead:

| Endpoint | Contract |
| --- | --- |
| `POST /api/dashboard/login` | Requires the configured `Origin` and JSON `{ "password": "..." }`. Returns `{ "authenticated": true, "expiresAt": "..." }` and sets the session cookie. Invalid credentials return 401; missing configuration returns 503. |
| `GET /api/dashboard/session` | Returns the authenticated state and expiry, or 401 if the session is missing/invalid/expired. |
| `POST /api/dashboard/logout` | Requires the configured `Origin`, invalidates the server-side session, clears the cookie, and returns 204. |
| `POST /api/dashboard/events/:id/replays` | Requires a valid session and configured `Origin`; accepts the same JSON body and returns the same `{ attempt }` response as the direct replay route. |

Configure these values in ignored `backend/.env`:

- `DASHBOARD_PASSWORD`: a strong dashboard password of at least 16 UTF-8 bytes. The backend derives a salted scrypt verifier in memory at startup and uses a timing-safe comparison at login. It is never returned or logged.
- `DASHBOARD_SESSION_SECRET`: at least 32 random bytes, encoded as base64url. Generate a value locally with `node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))"`. This key signs session cookies and is never sent to the browser.
- `DASHBOARD_ORIGIN`: the exact frontend origin, without a path (for example `http://localhost:5173` in local Vite development). Login, logout, and replay reject missing or different origins. Production requires an HTTPS origin.
- `DASHBOARD_SESSION_TTL_SECONDS`: optional, defaults to 28,800 seconds (8 hours), and is limited to 60–86,400 seconds.

The session cookie is HttpOnly, SameSite=Strict, scoped to `/api/dashboard`, and Secure in production. It contains a random session ID, expiry, and HMAC signature; session IDs are also kept in a bounded in-memory store so logout invalidates them immediately. Sessions do not survive a backend restart. No CORS configuration or Vite secret is used. Keep the frontend and API same-origin so the browser sends the cookie automatically.

The browser replay middleware validates the cookie and Origin, then invokes the existing replay-token authentication middleware using the server-side `REPLAY_API_TOKEN`. The token is not copied into the request from the browser, returned by any endpoint, or added to the Vite bundle. The existing direct bearer endpoint and replay service remain unchanged. Existing event list/detail endpoints are still unauthenticated. This MVP uses one shared dashboard password, process-local sessions, and no login rate limiter; multi-user authorization and shared session storage are future work.

The React app checks `/api/dashboard/session` before mounting the event dashboard, and uses the login/logout endpoints above. Its shared same-origin API helper sends `credentials: 'include'`; the browser manages the HttpOnly cookie. Passwords and session credentials are not written to localStorage or sessionStorage. Session validity is rechecked periodically and at the server-provided expiry time; expiry or logout unmounts the dashboard and stops event polling. The frontend does not send the backend replay token. Vite's existing `/api` proxy targets `http://127.0.0.1:5000` and is compatible with these same-origin paths.

The selected event detail view submits a destination URL and optional JSON replacement headers to `POST /api/dashboard/events/:id/replays`. The accepted request is `{ "destinationUrl": "https://example.test/webhook", "replacementHeaders": { "authorization": "Bearer example-token" } }`; the optional `replacementHeaders` object may contain only `Authorization` and `X-API-Key` string values. The frontend validates URL syntax/protocol and JSON object shape for clearer feedback, while the backend remains authoritative for destination security and header validation. The request includes no body or rawBody: the backend loads the original event and raw bytes from PostgreSQL. The shared API helper sends the HttpOnly session cookie; the replay token is never included.

The response is `{ "attempt": { "id", "eventId", "status", "httpStatus", "responseBody", "responseBodyTruncated", "durationMs", "errorCode", "startedAt", "completedAt" } }` with the actual values returned by the backend. The UI distinguishes `SUCCEEDED` from delivery failures, including `HTTP_ERROR`, `TRANSPORT_ERROR`, and `TIMED_OUT`, and renders the available response, truncation, timing, and safe error details. A replay that returns HTTP 4xx/5xx from its destination is still a persisted attempt returned by the API with HTTP 201; it is displayed as an unsuccessful delivery. API errors such as invalid input or expired authentication are shown separately from delivery outcomes.

Replay form values are cleared when submission begins. The in-flight state and returned attempt remain in parent React memory if session expiry unmounts the dashboard while the synchronous request finishes; after signing in, select the same event to see the result. The backend has no replay-history GET route, so results are not restored after a page reload. If the network or server fails after submission, the UI warns that the delivery may have occurred and should be checked before retrying.

### Step 3E migration and manual verification

The replay migration is `backend/prisma/migrations/20261211000000_add_replay_attempts/migration.sql`. The initial read-only check found it pending and both database objects absent. After explicit project-owner approval, `npm exec prisma -- migrate deploy` was run from `backend/`; Prisma 7 used `DIRECT_URL`. Deployment succeeded. A subsequent `npm exec prisma -- migrate status` reported that the schema was up to date.

Read-only catalog checks confirmed the `ReplayStatus` labels (`IN_PROGRESS`, `SUCCEEDED`, `HTTP_ERROR`, `TRANSPORT_ERROR`, `TIMED_OUT`), all 11 expected `ReplayAttempt` columns and their types, the `ReplayAttempt_eventId_startedAt_idx` index on event and descending start time, and `ReplayAttempt_eventId_fkey` referencing `WebhookEvent` with `ON DELETE RESTRICT`. No reset, `db push`, manual SQL application, or destructive operation was used. The migration creates the enum and table, adds the index, and adds the restrictive foreign key; it does not alter existing webhook rows.

The schema migration and an end-to-end replay persistence check have both been verified. On 13 December 2026, a synthetic JSON POST was captured through the existing inbox endpoint and replayed to the local `/inspect` receiver. The authenticated API returned HTTP 201 with `SUCCEEDED` and receiver HTTP 200. The receiver confirmed the original `POST`, payload, and `X-Replay-Test: step-3e` header; replay authorization and cookie headers were absent. A read-only Supabase query confirmed the matching event ID, attempt ID, status, HTTP response status, response body, duration, and start/completion timestamps. After a graceful backend restart, a read-only query found the same attempt ID with its original status and timestamps; the event API also continued returning the original event without `rawBody`.

During this run, a backend process that did not inherit `REPLAY_API_TOKEN` returned HTTP 503 before creating an attempt. The successful run explicitly supplied `REPLAY_API_TOKEN` and `ALLOW_LOCAL_REPLAY=true` to the development server process from the ignored local configuration. Ensure the running process receives both settings; do not expose their values in logs or frontend configuration.

#### Manual end-to-end procedure and verification record

1. In ignored `backend/.env`, configure `NODE_ENV=development`, `ALLOW_LOCAL_REPLAY=true`, and a private `REPLAY_API_TOKEN` of at least 32 bytes. Keep `API_LOCAL_ONLY=true`; never place the replay token in a Vite variable or paste it into logs.
2. Start the receiver in one terminal with `cd testing/receiver` then `npm start`. It listens on `127.0.0.1:6000`.
3. Start HookLens in another terminal with `cd backend` then `npm run dev`.
4. If no local inbox token file exists, provision a development inbox with `npm run inbox:create -- "Step 3E verification"`. If `backend/.env.local` already exists, reuse that inbox/token and skip the provisioning command; the script refuses to overwrite an existing token file.
5. In Postman, POST JSON to `http://127.0.0.1:5000/api/inboxes/<receiving-token>/webhooks` with `Content-Type: application/json`, a safe test header such as `X-Replay-Test: step-3e`, and a synthetic JSON body. Record the returned `eventId`.
6. GET `http://127.0.0.1:5000/api/events/<event-id>` and confirm the method, safe headers, and body. The response must omit `rawBody` and redact credential-like headers.
7. POST to `http://127.0.0.1:5000/api/events/<event-id>/replays` with `Authorization: Bearer <local-replay-token>` and JSON `{"destinationUrl":"http://127.0.0.1:6000/inspect"}`. The API should return `201` with a safe attempt envelope. `/inspect` should show the original method/body and safe headers; transport-controlled headers are reconstructed and sensitive headers are filtered.
8. Try destinations `/success` and `/created` for successful statuses, `/bad-request`, `/unauthorized`, and `/server-error` for `HTTP_ERROR`, `/slow` for a response before the 10-second transport timeout, and `/timeout` for `TIMED_OUT` after the transport timeout. Each successfully persisted attempt should still return API status `201`.
9. In the Supabase SQL editor, verify attempt rows without selecting their destination URLs or credentials:

   ```sql
   SELECT id, "eventId", status, "httpStatus", "responseBodyTruncated",
          "durationMs", "startedAt", "completedAt"
   FROM public."ReplayAttempt"
   ORDER BY "startedAt" DESC
   LIMIT 10;
   ```

10. Restart the backend, query the same row by its attempt `id`, and confirm its status and timestamps remain present. There is no replay-history GET route yet, so persistence across restart is verified through the database rather than the API. This base `/inspect` workflow and restart check passed on 13 December 2026. The other status, slow, and timeout endpoints remain available for separate delivery-outcome tests.

Use only synthetic payloads and test credentials with the local receiver; `/inspect` echoes received headers. Its supported paths are `/success`, `/created`, `/bad-request`, `/unauthorized`, `/server-error`, `/slow`, `/timeout`, and `/inspect`.

This is a local MVP bearer-token gate, not multi-user authentication, rate limiting, or per-user authorization. The synchronous request remains open for up to the pinned transport timeout. The frontend replay interface is implemented; replay-history retrieval through an API and restoration after a page reload are deferred. Arbitrary destination transformations of credentials cannot be reliably detected in returned text, although literal and common encoded forms are scrubbed. Redirects remain disabled.

## Tests

The validator, transport, and replay service tests use injected DNS/results and local HTTP/TLS servers, so they do not rely on external DNS or internet destinations. Run them from `backend/`:

```sh
npm test
```

The backend automated suite completed with 94 passing tests when checked on 13 December 2026, including dashboard login/session/logout, invalid and expired sessions, cookie tampering, Origin enforcement, browser-authenticated replay, and the unchanged direct bearer route. Replay, destination/IP, transport, capture, and event retrieval coverage remains included. These tests use injected database clients where applicable. The separate live Supabase check recorded above verified one successful `/inspect` replay and persistence of that same attempt across a backend restart; it did not exercise every HTTP error, timeout, or connection-failure outcome against Supabase.
