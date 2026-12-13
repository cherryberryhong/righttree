import { isIP } from 'node:net';

const WILDCARD = '*';
// Canonical URL hosts, which fold every spelling of an IPv6 address into one.
const IPV6_KEYS = new Map([
  ['[::]', WILDCARD],
  ['[::ffff:0:0]', WILDCARD],
  ['[::1]', '::1'],
  ['[::ffff:7f00:1]', '127.0.0.1'],
]);

// Names what a connection to localhost reaches on a listening socket: '*' for
// a wildcard bind, '127.0.0.1' or '::1' for a loopback bind, and null for any
// other address. Throws on text that is not an address.
export function loopbackKey(host, source = 'socket') {
  if (host === WILDCARD) return WILDCARD;
  const [address] = host.replace(/^\[(.*)\]$/, '$1').split('%');
  const family = isIP(address);
  if (family === 4) {
    if (address === '0.0.0.0') return WILDCARD;
    return address === '127.0.0.1' ? address : null;
  }
  if (family !== 6) throw new Error(`Unexpected ${source} address.`);
  return IPV6_KEYS.get(new URL(`http://[${address}]/`).hostname) ?? null;
}
