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

The safe example setting in `backend/.env.example` is `ALLOW_LOCAL_REPLAY=false`. The transport only uses the exception when its caller validates the destination under these explicit environment settings; no replay route or service is wired yet.

## Pinned transport foundation

`backend/src/lib/pinned-http-transport.js` sends one native Node HTTP or HTTPS request using the exact destination object returned by the validator. The object is frozen and branded inside the validator module; the transport rejects copied or caller-constructed objects. For DNS names, its custom lookup returns only the already validated addresses and never calls DNS again. For literal addresses it connects directly to the normalized validated address. Before sending the request body it checks the socket's actual peer address against the validated set.

The transport preserves the original hostname and port in the HTTP `Host` header. HTTPS enables normal certificate validation, checks the certificate against the original hostname or IP literal, sends SNI for DNS hostnames, and omits SNI for IP literals. Native `http`/`https` does not follow redirects, and each request uses a one-off connection. It does not configure proxies or retry another unvalidated address.

The default overall request timeout is 10 seconds. Response bodies are streamed, with at most 16,384 bytes retained to match the `ReplayAttempt.responseBody` database limit. The transport counts bytes actually received rather than trusting `Content-Length`, indicates truncation, and keeps partial response details when a timeout or interrupted response occurs after headers arrive. It requests `Accept-Encoding: identity`; compressed responses are not decompressed. HTTP error statuses are returned as HTTP responses so a future replay service can classify them as unsuccessful deliveries instead of transport failures.

This is a tested transport foundation, not a complete replay workflow. No replay service or route invokes it yet, and callers must still select appropriate headers, redact sensitive values from persistence and API responses, and save the corresponding `ReplayAttempt`. Redirects are intentionally not followed, so there is no redirect destination validation path. Do not make outbound requests using the validator result directly; route requests through this transport.

## Tests

The validator and transport tests use injected DNS results and local HTTP/TLS servers, so they do not rely on external DNS or internet destinations. Run them from `backend/`:

```sh
npm test
```
