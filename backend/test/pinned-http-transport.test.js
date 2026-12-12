import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { validateDestinationUrl } from '../src/lib/destination-url.js';
import { sendPinnedHttpRequest } from '../src/lib/pinned-http-transport.js';

const fixtureDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const localTlsKey = await readFile(path.join(fixtureDir, 'local-test-key.pem'));
const localTlsCert = await readFile(path.join(fixtureDir, 'local-test-cert.pem'));
const mismatchTlsKey = await readFile(path.join(fixtureDir, 'mismatch-test-key.pem'));
const mismatchTlsCert = await readFile(path.join(fixtureDir, 'mismatch-test-cert.pem'));

const localEnv = { NODE_ENV: 'development', ALLOW_LOCAL_REPLAY: 'true' };

async function listen(server, host = '127.0.0.1') {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  return server.address();
}

async function close(server) {
  if (!server.listening) return;
  await new Promise((resolve) => server.close(resolve));
}

async function localDestination(protocol, hostname, port, resolveHost) {
  const authorityHost = hostname.includes(':') ? `[${hostname}]` : hostname;
  return validateDestinationUrl(`${protocol}//${authorityHost}:${port}/inspect?from=test`, {
    env: localEnv,
    resolveHost: resolveHost ?? (async () => [{ address: '127.0.0.1', family: 4 }]),
  });
}

test('sends HTTP method, body, safe headers, and the destination Host header', async () => {
  let received;
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      received = {
        method: request.method,
        host: request.headers.host,
        body: Buffer.concat(chunks).toString(),
        connection: request.headers.connection,
        acceptEncoding: request.headers['accept-encoding'],
        nominatedHeader: request.headers['x-remove-me'],
      };
      response.writeHead(201, { 'content-type': 'application/json; charset=utf-8' });
      response.end('{"ok":true}');
    });
  });
  const address = await listen(server);
  try {
    const destination = await localDestination('http:', 'localhost', address.port);
    const result = await sendPinnedHttpRequest(destination, {
      method: 'PATCH',
      headers: {
        host: 'attacker.example',
        connection: 'keep-alive, x-remove-me',
        'x-remove-me': 'should not pass',
        'accept-encoding': 'gzip',
        'content-type': 'application/json',
      },
      body: '{"value":4}',
    });

    assert.equal(result.kind, 'http_response');
    assert.equal(result.statusCode, 201);
    assert.equal(result.responseBody, '{"ok":true}');
    assert.equal(result.responseBytesReceived, 11);
    assert.equal(result.responseBodyTruncated, false);
    assert.equal(received.method, 'PATCH');
    assert.equal(received.host, `localhost:${address.port}`);
    assert.equal(received.body, '{"value":4}');
    assert.equal(received.connection, 'close');
    assert.equal(received.acceptEncoding, 'identity');
    assert.equal(received.nominatedHeader, undefined);
  } finally {
    await close(server);
  }
});

test('preserves text responses, HTTP error statuses, and does not follow redirects', async () => {
  let redirectedRequestCount = 0;
  const server = http.createServer((request, response) => {
    if (request.url === '/redirected') redirectedRequestCount += 1;
    if (request.url.startsWith('/redirect')) {
      response.writeHead(302, { location: '/redirected' });
      response.end('redirect body');
      return;
    }
    if (request.url.includes('bad')) {
      response.writeHead(400, { 'content-type': 'text/plain' });
      response.end('bad request');
      return;
    }
    response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('server error');
  });
  const address = await listen(server);
  try {
    const badDestination = await validateDestinationUrl(`http://127.0.0.1:${address.port}/bad`, { env: localEnv });
    const bad = await sendPinnedHttpRequest(badDestination, { method: 'POST', body: 'x' });
    assert.equal(bad.kind, 'http_response');
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.responseBody, 'bad request');
    const serverDestination = await validateDestinationUrl(`http://127.0.0.1:${address.port}/server-error`, { env: localEnv });
    const serverError = await sendPinnedHttpRequest(serverDestination, { method: 'POST', body: 'x' });
    assert.equal(serverError.kind, 'http_response');
    assert.equal(serverError.statusCode, 500);
    const redirectDestination = await validateDestinationUrl(`http://127.0.0.1:${address.port}/redirect`, { env: localEnv });
    const redirect = await sendPinnedHttpRequest(redirectDestination, { method: 'POST' });
    assert.equal(redirect.statusCode, 302);
    assert.equal(redirect.responseBody, 'redirect body');
    assert.equal(redirectedRequestCount, 0);
  } finally {
    await close(server);
  }
});

test('sends binary request bodies byte-for-byte', async () => {
  const expectedBody = Buffer.from([0x00, 0x7f, 0x80, 0xff, 0x41]);
  let actualBody;
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      actualBody = Buffer.concat(chunks);
      response.end('ok');
    });
  });
  const address = await listen(server);
  try {
    const destination = await validateDestinationUrl(`http://127.0.0.1:${address.port}/binary`, { env: localEnv });
    const result = await sendPinnedHttpRequest(destination, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: expectedBody,
    });
    assert.equal(result.statusCode, 200);
    assert.deepEqual(actualBody, expectedBody);
  } finally {
    await close(server);
  }
});

test('caps retained response bytes while counting the complete chunked response', async () => {
  const responseText = 'x'.repeat(100_000);
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain', 'transfer-encoding': 'chunked' });
    response.end(responseText);
  });
  const address = await listen(server);
  try {
    const destination = await localDestination('http:', '127.0.0.1', address.port);
    const result = await sendPinnedHttpRequest(destination, { method: 'GET' }, { maxResponseBytes: 32 });
    assert.equal(result.responseBody.length, 32);
    assert.equal(result.responseBodyTruncated, true);
    assert.equal(result.responseBytesReceived, Buffer.byteLength(responseText));
  } finally {
    await close(server);
  }
});

test('caps a response whose advertised Content-Length is misleading', async () => {
  const responseText = 'y'.repeat(100_000);
  const server = net.createServer((socket) => {
    socket.once('data', () => {
      socket.end(
        `HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 1000000\r\nConnection: close\r\n\r\n${responseText}`,
      );
    });
  });
  const address = await listen(server);
  try {
    const destination = await localDestination('http:', '127.0.0.1', address.port);
    const result = await sendPinnedHttpRequest(destination, { method: 'GET' }, { maxResponseBytes: 24 });
    assert.equal(result.kind, 'transport_error');
    assert.equal(result.statusCode, 200);
    assert.equal(result.responseBody.length, 24);
    assert.equal(result.responseBodyTruncated, true);
    assert.equal(result.responseBytesReceived, Buffer.byteLength(responseText));
  } finally {
    await close(server);
  }
});

test('uses only validated addresses for lookup and rejects a mismatched socket peer', async () => {
  let lookupCalls = 0;
  const server = http.createServer((_request, response) => response.end('ok'));
  const address = await listen(server);
  try {
    const destination = await localDestination('http:', 'localhost', address.port, async () => [
      { address: '127.0.0.1', family: 4 },
      { address: '8.8.8.8', family: 4 },
    ]);
    // Mixed loopback/public DNS answers are intentionally rejected by the validator.
    assert.fail(`unexpected destination: ${destination.url}`);
  } catch (error) {
    assert.equal(error.code, 'MIXED_LOCAL_RESOLUTION');
  } finally {
    await close(server);
  }

  const publicDestination = await validateDestinationUrl('http://example.test:80/', {
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
  });
  let peerMismatchRequest;
  class FakeRequest extends EventEmitter {
    end() { this.ended = true; }
    destroy(error) { this.destroyedWith = error; }
  }
  const resultPromise = sendPinnedHttpRequest(publicDestination, { method: 'POST', body: 'must not be sent' }, {
    httpRequest(options) {
      const lookup = options.lookup;
      lookup('example.test', { all: true }, (error, results) => {
        assert.ifError(error);
        lookupCalls += 1;
        assert.deepEqual(results, [{ address: '8.8.8.8', family: 4 }]);
      });
      peerMismatchRequest = new FakeRequest();
      queueMicrotask(() => {
        const socket = new EventEmitter();
        socket.connecting = false;
        socket.remoteAddress = '1.1.1.1';
        peerMismatchRequest.emit('socket', socket);
      });
      return peerMismatchRequest;
    },
  });
  const result = await resultPromise;
  assert.equal(lookupCalls, 1);
  assert.equal(peerMismatchRequest.ended, undefined);
  assert.equal(result.kind, 'transport_error');
  assert.equal(result.errorCode, 'ERR_UNAPPROVED_PEER');
  assert.throws(() => sendPinnedHttpRequest({ ...publicDestination }, { method: 'GET' }), /returned by validateDestinationUrl/);
});

test('pins literal IPv4, IPv6, and IPv4-mapped IPv6 destinations', async (t) => {
  const ipv4Server = http.createServer((_request, response) => response.end('v4'));
  const ipv4Address = await listen(ipv4Server);
  try {
    const mapped = await validateDestinationUrl(`http://[::ffff:127.0.0.1]:${ipv4Address.port}/mapped`, { env: localEnv });
    const mappedResult = await sendPinnedHttpRequest(mapped, { method: 'POST' });
    assert.equal(mappedResult.statusCode, 200);
    assert.equal(mappedResult.responseBody, 'v4');
    assert.equal(mapped.addresses[0].connectAddress, '127.0.0.1');
  } finally {
    await close(ipv4Server);
  }

  const ipv6Server = http.createServer((_request, response) => response.end('v6'));
  let ipv6Address;
  try {
    ipv6Address = await listen(ipv6Server, '::1');
  } catch (error) {
    if (['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EPROTONOSUPPORT'].includes(error.code)) {
      t.skip(`IPv6 loopback is unavailable in this environment (${error.code}).`);
      return;
    }
    throw error;
  }
  try {
    const destination = await validateDestinationUrl(`http://[::1]:${ipv6Address.port}/v6`, { env: localEnv });
    const result = await sendPinnedHttpRequest(destination, { method: 'GET' });
    assert.equal(result.statusCode, 200);
    assert.equal(result.responseBody, 'v6');
  } finally {
    await close(ipv6Server);
  }
});

test('uses TLS SNI and certificate identity checks, omitting SNI for IP literals', async () => {
  let dnsServerName;
  const server = https.createServer({ key: localTlsKey, cert: localTlsCert }, (request, response) => {
    response.end('secure');
  });
  server.on('secureConnection', (socket) => { dnsServerName = socket.servername; });
  const address = await listen(server);
  try {
    const destination = await localDestination('https:', 'localhost', address.port);
    const result = await sendPinnedHttpRequest(destination, { method: 'GET' }, {
      httpsRequest: (options, callback) => https.request({ ...options, ca: localTlsCert }, callback),
    });
    assert.equal(result.kind, 'http_response');
    assert.equal(result.responseBody, 'secure');
    assert.equal(dnsServerName, 'localhost');

    const ipDestination = await validateDestinationUrl(`https://127.0.0.1:${address.port}/ip`, { env: localEnv });
    dnsServerName = 'not-cleared';
    const ipResult = await sendPinnedHttpRequest(ipDestination, { method: 'GET' }, {
      httpsRequest: (options, callback) => https.request({ ...options, ca: localTlsCert }, callback),
    });
    assert.equal(ipResult.kind, 'http_response');
    assert.equal(dnsServerName, false);
  } finally {
    await close(server);
  }
});

test('rejects untrusted certificates and certificates for a different hostname', async () => {
  const server = https.createServer({ key: mismatchTlsKey, cert: mismatchTlsCert }, (_request, response) => response.end('secure'));
  const address = await listen(server);
  try {
    const destination = await localDestination('https:', 'localhost', address.port);
    const untrusted = await sendPinnedHttpRequest(destination, { method: 'GET' });
    assert.equal(untrusted.kind, 'transport_error');
    assert.match(untrusted.errorCode, /CERT|TLS/);

    const hostnameMismatch = await sendPinnedHttpRequest(destination, { method: 'GET' }, {
      httpsRequest: (options, callback) => https.request({ ...options, ca: mismatchTlsCert }, callback),
    });
    assert.equal(hostnameMismatch.kind, 'transport_error');
    assert.equal(hostnameMismatch.errorCode, 'ERR_TLS_CERT_ALTNAME_INVALID');
  } finally {
    await close(server);
  }
});

test('applies an overall timeout even while the server keeps sending data', async () => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' });
    const interval = setInterval(() => response.write('x'), 25);
    response.on('close', () => clearInterval(interval));
  });
  const address = await listen(server);
  try {
    const destination = await localDestination('http:', '127.0.0.1', address.port);
    const result = await sendPinnedHttpRequest(destination, { method: 'GET' }, { timeoutMs: 125 });
    assert.equal(result.kind, 'timeout');
    assert.equal(result.errorCode, 'ETIMEDOUT');
    assert.equal(result.statusCode, 200);
    assert.ok(result.responseBytesReceived > 0);
    assert.ok(result.responseBody.length > 0);
    assert.ok(result.durationMs < 1000);
  } finally {
    await close(server);
  }
});

test('reports connection failures as transport errors', async () => {
  const probe = net.createServer();
  const address = await listen(probe);
  await close(probe);
  const destination = await localDestination('http:', '127.0.0.1', address.port);
  const result = await sendPinnedHttpRequest(destination, { method: 'GET' });
  assert.equal(result.kind, 'transport_error');
  assert.equal(result.statusCode, null);
  assert.match(result.errorCode, /^E/);
});

