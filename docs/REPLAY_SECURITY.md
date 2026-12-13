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

### Step 3E migration and manual verification

The replay migration is `backend/prisma/migrations/20261211000000_add_replay_attempts/migration.sql`. A read-only `prisma migrate status` check on 13 December 2026 reported it pending on the configured development Supabase database. A read-only PostgreSQL catalog query confirmed that `public."ReplayAttempt"` and the `public."ReplayStatus"` enum are both absent. No migration was applied and no database writes were performed during this check. The SQL is additive: it creates the enum, table, event/start-time index, and restrictive event foreign key.

After explicit review and approval, the safe application command is `npm exec prisma -- migrate deploy` from `backend/`; Prisma 7 reads the migration connection from `DIRECT_URL`. Then run `npm exec prisma -- migrate status` and repeat the catalog check. `migrate deploy` applies pending migrations without a shadow database. Do not use `migrate reset` or `db push`; no migration is run by automated tests. Until this migration is applied and verified, do not treat replay persistence as database-verified.

#### Manual end-to-end procedure (after migration approval)

1. In ignored `backend/.env`, configure `NODE_ENV=development`, `ALLOW_LOCAL_REPLAY=true`, and a private `REPLAY_API_TOKEN` of at least 32 bytes. Keep `API_LOCAL_ONLY=true`; never place the replay token in a Vite variable or paste it into logs.
2. Start the receiver in one terminal with `cd testing/receiver` then `npm start`. It listens on `127.0.0.1:6000`.
3. Start HookLens in another terminal with `cd backend` then `npm run dev`.
4. Provision or reuse a development inbox with `npm run inbox:create -- "Step 3E verification"`. Keep the receiving token local; the provisioning command stores it in ignored `backend/.env.local`.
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

10. Restart the backend, query the same row by its attempt `id`, and confirm its status and timestamps remain present. There is no replay-history GET route yet, so persistence across restart is verified through the database rather than the API.

Use only synthetic payloads and test credentials with the local receiver; `/inspect` echoes received headers. Its supported paths are `/success`, `/created`, `/bad-request`, `/unauthorized`, `/server-error`, `/slow`, `/timeout`, and `/inspect`.

This is a local MVP bearer-token gate, not multi-user authentication, rate limiting, or per-user authorization. The synchronous request remains open for up to the pinned transport timeout. There is no replay history retrieval API or frontend replay UI yet. Arbitrary destination transformations of credentials cannot be reliably detected in returned text, although literal and common encoded forms are scrubbed. Redirects remain disabled.

## Tests

The validator, transport, and replay service tests use injected DNS/results and local HTTP/TLS servers, so they do not rely on external DNS or internet destinations. Run them from `backend/`:

```sh
npm test
```

The 80-test backend suite currently covers replay preparation and delivery, authentication, injected persistence outcomes, destination/IP validation, pinned transport, webhook capture redaction, and event list/detail redaction. These are automated tests with injected database clients; they do not establish live Supabase persistence. Persistence across a backend restart and the end-to-end receiver workflow remain pending migration approval and database-backed verification.
