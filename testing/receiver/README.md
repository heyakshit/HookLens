# HookLens Local Replay Test Receiver

This small, standalone Express server provides local endpoints for testing HookLens replay behavior. It listens only on `127.0.0.1:6000` and does not use the HookLens backend or database.

## Install and start

From the repository root:

```sh
cd testing/receiver
npm install
npm start
```

The receiver accepts request bodies up to 1 MB. It supports JSON (`application/json` and `application/*+json`) and text (`text/*`). Empty bodies are accepted. Malformed JSON returns HTTP 400; unsupported non-empty content types return HTTP 415; unknown routes return HTTP 404. All responses are JSON.

## Endpoints

All endpoints accept `POST` requests.

| Endpoint | Behavior |
| --- | --- |
| `/success` | Returns HTTP 200. |
| `/created` | Returns HTTP 201. |
| `/bad-request` | Returns HTTP 400. |
| `/unauthorized` | Returns HTTP 401. |
| `/server-error` | Returns HTTP 500. |
| `/slow` | Returns HTTP 200 after approximately 5 seconds. |
| `/timeout` | Returns HTTP 200 after approximately 30 seconds. |
| `/inspect` | Returns the received method, headers, and parsed JSON or text body. |

Status endpoints return a JSON object with `status`, `endpoint`, and `message`. `/inspect` returns those fields plus a `request` object containing `method`, `headers`, and `body`. The receiver intentionally echoes headers for local inspection; use test credentials only.

## Example requests

JSON request with curl:

```sh
curl -i http://127.0.0.1:6000/inspect \
  -H "Content-Type: application/json" \
  -H "X-Replay-Test: example" \
  --data '{"event":"payment.succeeded","amount":2499}'
```

Text request with curl:

```sh
curl -i http://127.0.0.1:6000/inspect \
  -H "Content-Type: text/plain" \
  --data "sample webhook payload"
```

To simulate an HTTP error or a slow response, send the same kind of POST request to `/bad-request`, `/server-error`, `/slow`, or `/timeout`.

## Use with HookLens replay

To test HookLens replay, start this receiver in one terminal and HookLens in another. Use a receiver URL such as `http://127.0.0.1:6000/inspect` as the replay destination. Use `/success`, `/created`, `/bad-request`, `/unauthorized`, and `/server-error` to exercise status handling. Use `/slow` and `/timeout` to check replay timeout behavior. In ignored `backend/.env`, set both `NODE_ENV=development` and `ALLOW_LOCAL_REPLAY=true` to permit this loopback destination; production never allows the exception. Replay persistence also requires the migration and backend-only token described in [docs/REPLAY_SECURITY.md](../../docs/REPLAY_SECURITY.md).
