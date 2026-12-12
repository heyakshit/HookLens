import assert from 'node:assert/strict';
import test from 'node:test';
import { validateDestinationUrl } from '../src/lib/destination-url.js';

const developmentWithLocalReplay = {
  NODE_ENV: 'development',
  ALLOW_LOCAL_REPLAY: 'true',
};

function validateWith(addresses, options = {}) {
  return (url) => validateDestinationUrl(url, {
    env: options.env ?? { NODE_ENV: 'test' },
    resolveHost: options.resolveHost ?? (async () => addresses),
  });
}

async function rejectsWithCode(promise, code) {
  await assert.rejects(promise, (error) => error.code === code);
}

test('accepts valid HTTP and HTTPS destinations and returns normalized resolved addresses', async () => {
  const resolverCalls = [];
  const result = await validateDestinationUrl('HTTPS://EXAMPLE.COM.:443/path', {
    env: { NODE_ENV: 'production' },
    resolveHost: async (hostname) => {
      resolverCalls.push(hostname);
      return [{ address: '8.8.8.8', family: 4 }];
    },
  });

  assert.equal(result.url, 'https://example.com/path');
  assert.equal(result.protocol, 'https:');
  assert.equal(result.hostname, 'example.com');
  assert.equal(result.port, 443);
  assert.deepEqual(resolverCalls, ['example.com']);
  assert.deepEqual(result.addresses, [{
    address: '8.8.8.8',
    family: 4,
    connectAddress: '8.8.8.8',
    connectFamily: 4,
  }]);

  const httpResult = await validateDestinationUrl('http://example.com', {
    env: { NODE_ENV: 'production' },
    resolveHost: async () => [{ address: '1.1.1.1', family: 4 }],
  });
  assert.equal(httpResult.protocol, 'http:');
  assert.equal(httpResult.port, 80);

  const dualStack = await validateDestinationUrl('https://dualstack.example', {
    env: { NODE_ENV: 'production' },
    resolveHost: async () => [
      { address: '8.8.4.4', family: 4 },
      { address: '2606:4700:4700::1111', family: 6 },
    ],
  });
  assert.deepEqual(dualStack.addresses.map(({ family }) => family), [4, 6]);

  const publicIpv6 = await validateDestinationUrl('https://[2606:4700:4700::1111]/', {
    env: { NODE_ENV: 'production' },
  });
  assert.equal(publicIpv6.addresses[0].family, 6);
});

test('rejects malformed URLs, missing hosts, unsupported protocols, credentials, and invalid ports', async (t) => {
  const validate = validateWith([{ address: '8.8.8.8', family: 4 }]);

  for (const url of ['', 'not-a-url', 'https:///missing-host', 'http://', 'http://999.0.0.1', 'http://bad_host.example', 'http://[:::1]/']) {
    await t.test(`rejects ${JSON.stringify(url)}`, async () => {
      await assert.rejects(validate(url));
    });
  }

  await rejectsWithCode(validate('ftp://example.com'), 'UNSUPPORTED_PROTOCOL');
  await rejectsWithCode(validate('file:///etc/passwd'), 'INVALID_URL');
  await rejectsWithCode(validate('http://user:password@example.com'), 'URL_CREDENTIALS_NOT_ALLOWED');
  await rejectsWithCode(validate('http://@example.com'), 'URL_CREDENTIALS_NOT_ALLOWED');

  for (const url of [
    'http://example.com:0',
    'http://example.com:65536',
    'http://example.com:abc',
    'http://example.com:',
  ]) {
    await t.test(`rejects invalid port in ${url}`, async () => {
      await rejectsWithCode(validate(url), 'INVALID_PORT');
    });
  }
});

test('accepts public IPv4 literals and rejects private, loopback, link-local, and reserved IPv4 ranges', async (t) => {
  const allowPublic = validateWith([]);
  const result = await allowPublic('http://8.8.8.8:8080');
  assert.equal(result.addresses[0].address, '8.8.8.8');
  assert.equal(result.port, 8080);

  const blocked = [
    ['10.1.2.3', 'private'],
    ['172.20.1.2', 'private'],
    ['192.168.1.5', 'private'],
    ['127.0.0.1', 'loopback'],
    ['169.254.10.20', 'link-local'],
    ['100.64.0.1', 'carrier-grade NAT'],
    ['224.0.0.1', 'multicast'],
    ['192.0.2.1', 'documentation/reserved'],
  ];

  for (const [address, description] of blocked) {
    await t.test(`rejects ${description} IPv4 ${address}`, async () => {
      await assert.rejects(validateWith([])(`http://${address}`));
    });
  }
});

test('rejects IPv6 loopback, private, link-local, multicast, and documentation ranges', async (t) => {
  for (const [address, description] of [
    ['::1', 'loopback'],
    ['fc00::1', 'unique-local'],
    ['fe80::1', 'link-local'],
    ['ff02::1', 'multicast'],
    ['2001:db8::1', 'documentation/reserved'],
  ]) {
    await t.test(`rejects IPv6 ${description} ${address}`, async () => {
      await assert.rejects(validateWith([])(`http://[${address}]/`));
    });
  }
});

test('classifies IPv4-mapped IPv6 addresses using their embedded IPv4 address', async () => {
  await rejectsWithCode(
    validateWith([])('http://[::ffff:192.168.1.10]/'),
    'NON_PUBLIC_ADDRESS',
  );

  const result = await validateWith([])('https://[::ffff:8.8.8.8]/');
  assert.equal(result.addresses[0].family, 6);
  assert.equal(result.addresses[0].connectAddress, '8.8.8.8');
  assert.equal(result.addresses[0].connectFamily, 4);
});

test('rejects any destination with a mixed public and non-public DNS result', async () => {
  await rejectsWithCode(
    validateWith([
      { address: '8.8.8.8', family: 4 },
      { address: '10.0.0.2', family: 4 },
    ])('https://mixed.example'),
    'NON_PUBLIC_ADDRESS',
  );
});

test('fails closed when DNS fails, returns no addresses, or returns malformed addresses', async () => {
  await rejectsWithCode(
    validateDestinationUrl('https://failure.example', {
      resolveHost: async () => { throw new Error('resolver failure'); },
    }),
    'DNS_RESOLUTION_FAILED',
  );
  await rejectsWithCode(validateWith([])('https://empty.example'), 'DNS_NO_RESULTS');
  await rejectsWithCode(validateWith([{ address: 'not-an-ip', family: 0 }])('https://bad.example'), 'INVALID_DNS_ADDRESS');
});

test('allows only loopback destinations when explicitly enabled in development', async () => {
  await rejectsWithCode(
    validateDestinationUrl('http://127.0.0.1:6000', {
      env: { NODE_ENV: 'development' },
    }),
    'LOCAL_REPLAY_DISABLED',
  );

  const ipv4Loopback = await validateDestinationUrl('http://127.0.0.1:6000', {
    env: developmentWithLocalReplay,
  });
  assert.equal(ipv4Loopback.addresses[0].address, '127.0.0.1');

  const localhost = await validateDestinationUrl('http://localhost:6000', {
    env: developmentWithLocalReplay,
    resolveHost: async () => [
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 },
    ],
  });
  assert.equal(localhost.addresses.length, 2);

  await rejectsWithCode(
    validateDestinationUrl('http://127.0.0.1:6000', {
      env: { NODE_ENV: 'production', ALLOW_LOCAL_REPLAY: 'true' },
    }),
    'LOCAL_REPLAY_DISABLED',
  );

  await rejectsWithCode(
    validateDestinationUrl('http://localhost:6000', {
      env: { NODE_ENV: 'production', ALLOW_LOCAL_REPLAY: 'true' },
      resolveHost: async () => [{ address: '127.0.0.1', family: 4 }],
    }),
    'LOCAL_REPLAY_DISABLED',
  );

  await rejectsWithCode(
    validateDestinationUrl('http://localhost:6000', {
      env: developmentWithLocalReplay,
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    }),
    'LOCALHOST_NOT_LOOPBACK',
  );
});

test('rejects mixed localhost DNS answers and private addresses even with local replay enabled', async () => {
  await rejectsWithCode(
    validateDestinationUrl('http://localhost:6000', {
      env: developmentWithLocalReplay,
      resolveHost: async () => [
        { address: '127.0.0.1', family: 4 },
        { address: '8.8.8.8', family: 4 },
      ],
    }),
    'MIXED_LOCAL_RESOLUTION',
  );

  await rejectsWithCode(
    validateDestinationUrl('http://localhost:6000', {
      env: developmentWithLocalReplay,
      resolveHost: async () => [
        { address: '127.0.0.1', family: 4 },
        { address: '192.168.1.4', family: 4 },
      ],
    }),
    'NON_PUBLIC_ADDRESS',
  );
});

test('rejects a non-local hostname that resolves to loopback even when local replay is enabled', async () => {
  await rejectsWithCode(
    validateDestinationUrl('http://public-name.example', {
      env: developmentWithLocalReplay,
      resolveHost: async () => [{ address: '127.0.0.1', family: 4 }],
    }),
    'LOOPBACK_HOSTNAME_NOT_ALLOWED',
  );
});

test('normalizes alternate IPv4 literal notation before applying loopback policy', async () => {
  await rejectsWithCode(
    validateDestinationUrl('http://0177.0.0.1', { env: { NODE_ENV: 'test' } }),
    'LOCAL_REPLAY_DISABLED',
  );
});
