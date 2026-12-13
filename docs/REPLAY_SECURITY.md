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

The endpoint depends on migration `backend/prisma/migrations/20261211000000_add_replay_attempts/`. Its application to the development Supabase database has not been confirmed, and this implementation did not apply it. Review and apply it separately before database-backed endpoint testing. No migration is run by the automated replay tests.

This is a local MVP bearer-token gate, not multi-user authentication, rate limiting, or per-user authorization. The synchronous request remains open for up to the pinned transport timeout. There is no replay history retrieval API or frontend replay UI yet. Arbitrary destination transformations of credentials cannot be reliably detected in returned text, although literal and common encoded forms are scrubbed. Redirects remain disabled.

## Tests

The validator, transport, and replay service tests use injected DNS/results and local HTTP/TLS servers, so they do not rely on external DNS or internet destinations. Run them from `backend/`:

```sh
npm test
```
