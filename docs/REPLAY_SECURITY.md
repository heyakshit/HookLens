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

The safe example setting in `backend/.env.example` is `ALLOW_LOCAL_REPLAY=false`. This setting has no effect until a future replay route or service invokes the validator.

## DNS rebinding limitation

The returned address list preserves the validated addresses and normalized connect address/family for a future transport. This is preparation only: no outbound connection currently uses those addresses. A future transport must connect to a validated address directly (without a second uncontrolled DNS lookup), preserve the requested hostname for HTTP Host and TLS SNI, and validate any redirect destination before connecting. Until that is implemented, DNS rebinding protection is incomplete and this module alone must not be treated as authorization to make outbound requests.

## Tests

The destination validator tests use injected resolver results, so they do not rely on external DNS. Run them from `backend/`:

```sh
npm test
```
