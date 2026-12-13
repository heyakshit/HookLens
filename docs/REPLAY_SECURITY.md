# Replay Destination Security

## Validation foundation

`backend/src/lib/destination-url.js` validates HTTP and HTTPS destination URLs and resolves DNS hostnames using Node's `dns.lookup()` with `all: true`. It validates every returned IPv4 and IPv6 address before allowing a destination. IP literals receive the same classification without DNS lookup.

The validator normalizes hostnames, checks ports, and rejects malformed URLs, URL credentials, fragments, and invalid hostnames. `ipaddr.js` classifies IPv4 and IPv6 special ranges, including loopback, private, link-local, reserved, multicast, and IPv4-mapped IPv6. A hostname is accepted only when all resolved addresses are public unicast, except for the explicit localhost development exception below.

The module returns the normalized URL, protocol, hostname, port, and validated address candidates. It does not make an HTTP request and is not yet connected to an API route.

## Local receiver exception

Loopback targets, including the local receiver at `http://127.0.0.1:6000`, are rejected by default. They are accepted only when both conditions hold:

- `NODE_ENV=development`
- `ALLOW_LOCAL_REPLAY=true`

The exception applies only to `localhost` names or loopback IP literals, and every DNS answer must be loopback. A mixed loopback/public answer is rejected. Private, link-local, reserved, multicast, and other non-public addresses remain rejected even when the exception is enabled. Production never enables the exception, even if `ALLOW_LOCAL_REPLAY=true` is set.

The safe example setting in `backend/.env.example` is `ALLOW_LOCAL_REPLAY=false`. The replay service invokes the validator using the backend's environment; localhost is available only when both development conditions are met. No replay API route is wired yet.

## Pinned transport foundation

`backend/src/lib/pinned-http-transport.js` sends one native Node HTTP or HTTPS request using the exact destination object returned by the validator. The object is frozen and branded inside the validator module; the transport rejects copied or caller-constructed objects. For DNS names, its custom lookup returns only the already validated addresses and never calls DNS again. For literal addresses it connects directly to the normalized validated address. Before sending the request body it checks the socket's actual peer address against the validated set.

The transport preserves the original hostname and port in the HTTP `Host` header. HTTPS enables normal certificate validation, checks the certificate against the original hostname or IP literal, sends SNI for DNS hostnames, and omits SNI for IP literals. Native `http`/`https` does not follow redirects, and each request uses a one-off connection. It does not configure proxies or retry another unvalidated address.

The default overall request timeout is 10 seconds. Response bodies are streamed, with at most 16,384 bytes retained to match the `ReplayAttempt.responseBody` database limit. The transport counts bytes actually received rather than trusting `Content-Length`, indicates truncation, and keeps partial response details when a timeout or interrupted response occurs after headers arrive. It requests `Accept-Encoding: identity`; compressed responses are not decompressed. HTTP error statuses are returned as HTTP responses and classified by the replay service as unsuccessful deliveries, not transport failures.

## Replay service (Step 3C)

`backend/src/services/replay.service.js` exports `executeReplay({ eventId, destinationUrl, replacementHeaders })`. It is independent of Express. The service loads the event from PostgreSQL by ID, selecting its method, original headers, and `rawBody` bytes. The stored bytes are the only replay payload source; caller-supplied `body` and `rawBody` fields are rejected. The parsed JSON `body` is not used, and the source event is not changed.

`backend/src/lib/replay-headers.js` preserves safe application headers such as `Content-Type`, `Accept`, and `User-Agent`. It filters credential and receiving-token headers, redacted values, proxy headers, hop-by-hop headers, `Connection`-nominated headers, and transport-controlled headers. The pinned transport reconstructs `Host`, `Content-Length`, `Connection`, and `Accept-Encoding`.

Replacement credentials are limited to `Authorization` and `X-API-Key`, with case-insensitive names. Other names, duplicate spellings, non-string values, and invalid HTTP header values are rejected. Replacement values are not logged or persisted. Response text and error codes redact literal values plus common JSON, URL, Base64, and Basic-auth component representations. Arbitrary transformations by a remote destination cannot be reliably recognized.

The service passes the validator's result directly to the pinned transport. HTTP 2xx responses are `SUCCEEDED`; other completed HTTP responses, including 3xx, 4xx, and 5xx, are `HTTP_ERROR`. Transport failures are `TRANSPORT_ERROR`, and timeouts are `TIMED_OUT`. Its result includes status, HTTP status, bounded response text, truncation, duration, safe error code, and timestamps. It does not expose request headers, raw request bytes, DNS candidates, destination URL, or stack traces.

This step does not persist `ReplayAttempt` records and adds no API route, authentication, or frontend integration. Step 3D must add persistence and route integration. The route must authenticate callers, keep replacement credentials out of logs and persistence, sanitize the destination before saving it, and return only safe service results. Redirects remain disabled.

## Tests

The validator, transport, and replay service tests use injected DNS/results and local HTTP/TLS servers, so they do not rely on external DNS or internet destinations. Run them from `backend/`:

```sh
npm test
```
