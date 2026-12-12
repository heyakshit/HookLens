import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import ipaddr from 'ipaddr.js';

const LOCAL_HOSTNAMES = new Set(['localhost']);
const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const validatedDestinationResults = new WeakSet();

export function isValidatedDestination(value) {
  return validatedDestinationResults.has(value);
}

export class DestinationValidationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DestinationValidationError';
    this.code = code;
    this.status = 400;
  }
}

async function resolveAllAddresses(hostname) {
  return lookup(hostname, { all: true, verbatim: true });
}

function invalid(code, message) {
  throw new DestinationValidationError(code, message);
}

function getExplicitPort(input) {
  const match = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i.exec(input);
  if (!match) {
    return null;
  }

  const authority = match[1];
  const hostPort = authority.slice(authority.lastIndexOf('@') + 1);
  let portText;

  if (hostPort.startsWith('[')) {
    const closingBracket = hostPort.indexOf(']');
    if (closingBracket === -1) {
      return null;
    }

    const suffix = hostPort.slice(closingBracket + 1);
    if (!suffix) {
      return null;
    }
    if (!suffix.startsWith(':')) {
      return null;
    }
    portText = suffix.slice(1);
  } else {
    const colon = hostPort.lastIndexOf(':');
    if (colon === -1) {
      return null;
    }
    portText = hostPort.slice(colon + 1);
  }

  if (!/^\d+$/.test(portText)) {
    invalid('INVALID_PORT', 'Destination URL has an invalid port.');
  }

  const port = Number(portText);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    invalid('INVALID_PORT', 'Destination port must be between 1 and 65535.');
  }

  return port;
}

function normalizeHostname(url) {
  let hostname = url.hostname.toLowerCase();
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1);
  }

  if (isIP(hostname)) {
    return { hostname, isIpLiteral: true };
  }

  // WHATWG URL parsing normalizes many unusual IPv4 forms. Reject remaining
  // numeric-only hosts instead of treating malformed IP literals as DNS names.
  if (/^[\d.]+$/.test(hostname)) {
    invalid('INVALID_HOSTNAME', 'Destination URL contains a malformed IP address.');
  }

  hostname = hostname.replace(/\.$/, '');
  const asciiHostname = domainToASCII(hostname).toLowerCase();
  if (
    !asciiHostname
    || asciiHostname.length > 253
    || asciiHostname.split('.').some((label) => (
      label.length > 63 || !DNS_LABEL_PATTERN.test(label)
    ))
  ) {
    invalid('INVALID_HOSTNAME', 'Destination URL contains an invalid hostname.');
  }

  // Remove a final root dot for consistent DNS lookup and URL output.
  url.hostname = asciiHostname;
  return { hostname: asciiHostname, isIpLiteral: false };
}

function classifyAddress(value) {
  if (typeof value !== 'string' || !ipaddr.isValid(value)) {
    invalid('INVALID_DNS_ADDRESS', 'DNS returned an invalid IP address.');
  }

  const parsed = ipaddr.parse(value);
  const connectAddress = ipaddr.process(value);
  return {
    address: parsed.toString(),
    family: parsed.kind() === 'ipv4' ? 4 : 6,
    connectAddress: connectAddress.toString(),
    connectFamily: connectAddress.kind() === 'ipv4' ? 4 : 6,
    range: connectAddress.range(),
  };
}

function isLocalHostname(hostname) {
  return LOCAL_HOSTNAMES.has(hostname) || hostname.endsWith('.localhost');
}

function isLoopbackLiteral(address) {
  return isIP(address) !== 0 && classifyAddress(address).range === 'loopback';
}

function localReplayIsEnabled(env) {
  return env.NODE_ENV === 'development' && env.ALLOW_LOCAL_REPLAY === 'true';
}

function validateResolvedAddresses(addresses, { hostname, isIpLiteral, env }) {
  if (!Array.isArray(addresses) || addresses.length === 0) {
    invalid('DNS_NO_RESULTS', 'Destination hostname did not resolve to any IP addresses.');
  }

  const classified = addresses.map((record) => {
    const address = typeof record === 'string' ? record : record?.address;
    return classifyAddress(address);
  });

  const nonPublicNonLoopback = classified.find(
    ({ range }) => range !== 'unicast' && range !== 'loopback',
  );
  if (nonPublicNonLoopback) {
    invalid('NON_PUBLIC_ADDRESS', 'Destination resolves to a non-public IP address.');
  }

  const localTarget = isLocalHostname(hostname)
    || (isIpLiteral && isLoopbackLiteral(hostname));
  if (localTarget && !localReplayIsEnabled(env)) {
    invalid('LOCAL_REPLAY_DISABLED', 'Localhost destinations require development mode and ALLOW_LOCAL_REPLAY=true.');
  }

  const loopbackAddresses = classified.filter(({ range }) => range === 'loopback');
  if (localTarget) {
    if (loopbackAddresses.length !== classified.length) {
      if (loopbackAddresses.length > 0) {
        invalid('MIXED_LOCAL_RESOLUTION', 'Destination resolves to a mix of loopback and non-loopback addresses.');
      }
      invalid('LOCALHOST_NOT_LOOPBACK', 'Localhost destinations must resolve only to loopback addresses.');
    }
  } else if (loopbackAddresses.length > 0) {
    if (!localReplayIsEnabled(env)) {
      invalid('LOCAL_REPLAY_DISABLED', 'Loopback destinations are disabled.');
    }

    invalid('LOOPBACK_HOSTNAME_NOT_ALLOWED', 'Only localhost names or loopback IP literals may target loopback.');
  }

  return classified.map(({ address, family, connectAddress, connectFamily }) => ({
    address,
    family,
    connectAddress,
    connectFamily,
  }));
}

/**
 * Validates and resolves an HTTP(S) destination without making a request.
 * The frozen result is branded for the pinned transport, which connects only
 * to these validated candidates. This function alone does not prevent rebinding.
 */
export async function validateDestinationUrl(input, {
  env = process.env,
  resolveHost = resolveAllAddresses,
} = {}) {
  if (
    typeof input !== 'string'
    || input.length === 0
    || input !== input.trim()
    || /[\u0000-\u001f\u007f\\]/.test(input)
    || !/^[a-z][a-z\d+.-]*:\/\//i.test(input)
  ) {
    invalid('INVALID_URL', 'Destination must be a well-formed absolute URL.');
  }

  const authorityMatch = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i.exec(input);
  if (!authorityMatch || !authorityMatch[1] || /\s/.test(authorityMatch[1])) {
    invalid('INVALID_URL', 'Destination URL must include a valid authority and hostname.');
  }

  const explicitPort = getExplicitPort(input);
  let url;
  try {
    url = new URL(input);
  } catch {
    invalid('INVALID_URL', 'Destination must be a well-formed absolute URL.');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    invalid('UNSUPPORTED_PROTOCOL', 'Destination protocol must be HTTP or HTTPS.');
  }
  if (url.username || url.password || /:\/\/[^/?#]*@/.test(input)) {
    invalid('URL_CREDENTIALS_NOT_ALLOWED', 'Destination URL must not contain embedded credentials.');
  }
  if (input.includes('#')) {
    invalid('URL_FRAGMENT_NOT_ALLOWED', 'Destination URL must not contain a fragment.');
  }

  const { hostname, isIpLiteral } = normalizeHostname(url);
  if (!hostname) {
    invalid('INVALID_HOSTNAME', 'Destination URL must include a hostname.');
  }

  const port = explicitPort ?? (url.protocol === 'https:' ? 443 : 80);
  let resolvedAddresses;

  if (isIpLiteral) {
    resolvedAddresses = [{ address: hostname, family: isIP(hostname) }];
  } else {
    try {
      resolvedAddresses = await resolveHost(hostname);
    } catch {
      invalid('DNS_RESOLUTION_FAILED', 'Destination hostname could not be resolved.');
    }
  }

  const addresses = validateResolvedAddresses(resolvedAddresses, {
    hostname,
    isIpLiteral,
    env,
  });

  const result = Object.freeze({
    url: url.toString(),
    protocol: url.protocol,
    hostname,
    port,
    addresses: Object.freeze(addresses.map((address) => Object.freeze(address))),
  });
  validatedDestinationResults.add(result);
  return result;
}
