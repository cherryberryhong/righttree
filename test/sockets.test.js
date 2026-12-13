import assert from 'node:assert/strict';
import test from 'node:test';
import { loopbackKey } from '../src/address.js';
import { kernelListeners, parseNetstat, parseProcNet, socketId, unattributed } from '../src/sockets.js';

const failing = code => () => {
  throw Object.assign(new Error(code), { code });
};

test('names the loopback address a socket accepts, or none', () => {
  for (const host of ['*', '0.0.0.0', '::', '[::]', '::ffff:0.0.0.0', '[::ffff:0:0]']) {
    assert.equal(loopbackKey(host), '*', host);
  }
  for (const host of ['127.0.0.1', '[::ffff:127.0.0.1]', '::ffff:7f00:1']) {
    assert.equal(loopbackKey(host), '127.0.0.1', host);
  }
  for (const host of ['::1', '[::1]', '0:0:0:0:0:0:0:1', '::1%lo0']) {
    assert.equal(loopbackKey(host), '::1', host);
  }
  for (const host of ['192.0.2.1', '127.0.0.2', '2001:db8::1', 'fe80::1%en0', '[fe80::1%en0]',
    '::ffff:192.0.2.1', '::127.0.0.1']) {
    assert.equal(loopbackKey(host), null, host);
  }
  for (const host of ['localhost', '', '300.1.1.1', '[::1', 'app.test']) {
    assert.throws(() => loopbackKey(host), /address/, host);
  }
});

// Rows as printed by `netstat -anl -p tcp` on macOS.
const netstatRow = (proto, local, state, peer = '*.*') =>
  `${proto.padEnd(5)}      0      0  ${local.padEnd(45)} ${peer.padEnd(45)} ${state}     `;
const NETSTAT = [
  'Active Internet connections (including servers)',
  'Proto Recv-Q Send-Q  Local Address                                 Foreign Address                               (state)    ',
  netstatRow('tcp4', '192.0.2.7.60522', 'ESTABLISHED', '198.51.100.9.443'),
  netstatRow('tcp6', '::1.3000', 'LISTEN'),
  netstatRow('tcp4', '*.3000', 'LISTEN'),
  netstatRow('tcp46', '*.3000', 'LISTEN'),
  netstatRow('tcp4', '127.0.0.1.3000', 'LISTEN'),
  netstatRow('tcp4', '127.0.0.1.3000', 'LISTEN'),
  netstatRow('tcp4', '192.0.2.7.3000', 'LISTEN'),
  netstatRow('tcp6', 'fe80::1%lo0.3000', 'LISTEN'),
  netstatRow('tcp4', '127.0.0.1.13000', 'LISTEN'),
  netstatRow('tcp4', '127.0.0.1.3000', 'ESTABLISHED', '127.0.0.1.51000'),
  '',
].join('\n');

test('reads the listening sockets of one port from the macOS socket table', () => {
  assert.deepEqual(parseNetstat(NETSTAT, 3000), ['::1', '*', '*', '127.0.0.1', '127.0.0.1']);
  assert.deepEqual(parseNetstat(NETSTAT, 13000), ['127.0.0.1']);
  assert.deepEqual(parseNetstat(NETSTAT, 80), []);
});

test('an unfamiliar socket table is an error, not an empty one', () => {
  assert.throws(() => parseNetstat('', 3000), /netstat/);
  assert.throws(() => parseNetstat('netstat: sysctl: Operation not permitted\n', 3000), /netstat/);
  const odd = NETSTAT + netstatRow('tcp4', 'garbage.3000', 'LISTEN') + '\n';
  assert.throws(() => parseNetstat(odd, 3000), /address/);
});

// Rows as printed by /proc/net/tcp and /proc/net/tcp6 on Linux.
const procRow = (n, local, state) => `${String(n).padStart(4)}: ${local} ${'0'.repeat(local.length - 5)}:0000 ` +
  `${state} 00000000:00000000 00:00000000 00000000  1000        0 ${4000 + n} 1 0000000000000000 100 0 0 10 0`;
const table = (header, ...rows) => [header, ...rows, ''].join('\n');
const TCP4 = table(
  '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
  procRow(0, '0100007F:0BB8', '0A'),
  procRow(1, '00000000:0BB8', '0A'),
  procRow(2, '0100007F:0BB8', '01'),
  procRow(3, '0200007F:0BB8', '0A'),
  procRow(4, '0100007F:0BB9', '0A'),
);
const TCP6 = table(
  '  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
  procRow(0, '00000000000000000000000001000000:0BB8', '0A'),
  procRow(1, '00000000000000000000000000000000:0BB8', '0A'),
  procRow(2, '0000000000000000FFFF00000100007F:0BB8', '0A'),
  procRow(3, '000080FE000000000000000001000000:0BB8', '0A'),
  procRow(4, '00000000000000000000000001000000:0bb8', '0a'),
);

test('reads the listening sockets of one port from the Linux socket tables', () => {
  assert.deepEqual(parseProcNet(TCP4, 3000), ['127.0.0.1', '*']);
  assert.deepEqual(parseProcNet(TCP4, 3001), ['127.0.0.1']);
  assert.deepEqual(parseProcNet(TCP6, 3000), ['::1', '*', '127.0.0.1', '::1']);
  assert.deepEqual(parseProcNet('', 3000), []);
  // The kernel prints each 32-bit word in host byte order.
  const bigEndian = table('  sl  local_address', procRow(0, '7F000001:0BB8', '0A'),
    procRow(1, '00000000000000000000000000000001:0BB8', '0A'));
  assert.deepEqual(parseProcNet(bigEndian, 3000, false), ['127.0.0.1', '::1']);
});

test('an unfamiliar Linux socket table is an error', () => {
  for (const text of ['no header\n', table('  sl  local_address', '   0: nonsense'),
    table('  sl  local_address', '   0: 0100007F:0BB8 00000000:0000')]) {
    assert.throws(() => parseProcNet(text, 3000), /proc/);
  }
});

test('reads both Linux socket tables and fails closed when one cannot be read', () => {
  const linux = read => ({ platform: 'linux', read });
  const tables = { '/proc/net/tcp': TCP4, '/proc/net/tcp6': TCP6 };
  assert.deepEqual(kernelListeners(3000, linux(path => tables[path])),
    ['127.0.0.1', '*', '::1', '*', '127.0.0.1', '::1']);
  // A kernel without IPv6 has no tcp6 table.
  const withoutIpv6 = path => (path.endsWith('tcp6') ? failing('ENOENT')() : TCP4);
  assert.deepEqual(kernelListeners(3000, linux(withoutIpv6)), ['127.0.0.1', '*']);
  const denied = path => (path.endsWith('tcp6') ? failing('EACCES')() : TCP4);
  assert.throws(() => kernelListeners(3000, linux(denied)), /\/proc\/net/);
  assert.throws(() => kernelListeners(3000, linux(failing('ENOENT'))), /\/proc\/net/);
  assert.throws(() => kernelListeners(3000, linux(failing('EACCES'))), /\/proc\/net/);
  // An empty table would read as a free port.
  assert.throws(() => kernelListeners(3000, linux(() => '')), /\/proc\/net/);
});

test('reads the macOS socket table from the fixed netstat path and fails closed', () => {
  const calls = [];
  const darwin = result => ({
    platform: 'darwin',
    run: (...args) => {
      calls.push(args);
      return result;
    },
  });
  assert.deepEqual(kernelListeners(13000, darwin({ status: 0, signal: null, stdout: NETSTAT })), ['127.0.0.1']);
  assert.equal(calls[0][0], '/usr/sbin/netstat');
  assert.deepEqual(Object.keys(calls[0][2].env).sort(), ['GIT_TERMINAL_PROMPT', 'LC_ALL', 'PATH']);
  for (const result of [
    { status: 1, signal: null, stdout: NETSTAT },
    { status: null, signal: 'SIGTERM', stdout: NETSTAT },
    { status: null, signal: null, stdout: '', error: Object.assign(new Error('late'), { code: 'ETIMEDOUT' }) },
    { status: 0, signal: null, stdout: 'unexpected' },
  ]) assert.throws(() => kernelListeners(13000, darwin(result)), /netstat/, JSON.stringify(result));
  assert.throws(() => kernelListeners(13000, darwin({ status: 1, signal: null, stdout: '' })), /Could not read/);
  assert.ok(calls.every(([path]) => path === '/usr/sbin/netstat'));
});

test('only an empty successful netstat falls back to one numeric TCP snapshot', () => {
  const header = ',state,\nnode.123,,\n';
  const table = header + [
    'tcp4 127.0.0.1:3000<->*:*,Listen,',
    'tcp4 127.0.0.1:3000<->*:*,Listen,',
    'tcp6 ::1.3000<->*.*,Listen,',
    'tcp4 *:3000<->*:*,Listen,',
    'tcp6 *.3000<->*.*,LISTEN ,',
    'tcp4 *:*<->*:*,Closed,',
    'tcp4 192.0.2.1:3000<->*:*,Listen,',
    'tcp4 127.0.0.1:3000<->127.0.0.1:50000,Established,',
    'tcp6 ::1.13000<->*.*,Listen,',
    '',
  ].join('\n');
  const fallback = (stdout, status = 0) => ({
    platform: 'darwin',
    run(path, args, options) {
      if (path === '/usr/sbin/netstat') return { status: 0, stdout: '' };
      assert.equal(path, '/usr/bin/nettop');
      assert.deepEqual(args, ['-n', '-m', 'tcp', '-L', '1', '-J', 'state']);
      assert.deepEqual(Object.keys(options.env).sort(), ['GIT_TERMINAL_PROMPT', 'LC_ALL', 'PATH']);
      return { status, stdout };
    },
  });
  assert.deepEqual(kernelListeners(3000, fallback(table)), ['127.0.0.1', '127.0.0.1', '::1', '*', '*']);
  assert.deepEqual(kernelListeners(80, fallback(table)), []);
  assert.throws(() => kernelListeners(3000, fallback('')), /nettop.*nodejs\.org/);
  for (const output of [header, table.slice(1), table.trimEnd(), table + 'tcp4 broken,Listen,\n',
    table + 'tcp4 *:*<->*:*,Listen,\n']) {
    assert.throws(() => kernelListeners(3000, fallback(output)), /nettop/);
  }
  assert.throws(() => kernelListeners(3000, fallback(table, 1)), /nettop/);
});

test('names a socket so that one shared by several processes counts once', () => {
  const link = path => (['/proc/7/fd/12', '/proc/8/fd/3'].includes(path) ? 'socket:[555]' : 'socket:[556]');
  assert.equal(socketId({ pid: 7, fd: '12' }, 'linux', link), 'socket:[555]');
  assert.equal(socketId({ pid: 8, fd: '3' }, 'linux', link), 'socket:[555]');
  assert.equal(socketId({ pid: 8, fd: '4' }, 'linux', link), 'socket:[556]');
  // The process and the descriptor number name a descriptor, not a socket.
  assert.equal(socketId({ pid: 7, fd: '12' }, 'linux', failing('ENOENT')), null);
  assert.equal(socketId({ pid: 7, fd: '12', inode: '555' }, 'linux', failing('ENOENT')), 'socket:[555]');
  // lsof prints descriptor 10062 as *062, which names no path under /proc.
  // Linux lsof gives the socket number in its device field instead.
  assert.equal(socketId({ pid: 7, fd: '*062', inode: '555' }, 'linux', failing('ENOENT')), 'socket:[555]');
  // *062 stands for 10062, 20062 and so on, so it cannot name a socket either.
  assert.equal(socketId({ pid: 7, fd: '*062' }, 'linux', link), null);
  assert.equal(socketId({ pid: 7, fd: '*062' }, 'darwin', link), null);
  assert.equal(socketId({ pid: 7, fd: '12', device: '0xabc' }, 'darwin', link), '0xabc');
  assert.equal(socketId({ pid: 7, fd: '*062', device: '0xabc' }, 'darwin', link), '0xabc');
  assert.equal(socketId({ pid: 7, fd: '12' }, 'darwin', link), null);
});

test('an lsof that does not name sockets cannot cover a socket nobody owns', () => {
  // Two sockets on the address. A parent and its child hold one of them, and
  // the owner of the other is not visible. Counted by descriptor, the two
  // descriptors would stand for both sockets.
  const kernel = ['127.0.0.1', '127.0.0.1'];
  const seen = platform => [7, 8].map(pid => ({
    address: '127.0.0.1', id: socketId({ pid, fd: '12' }, platform, failing('EACCES')),
  }));
  assert.deepEqual(unattributed(kernel, seen('darwin')), ['127.0.0.1']);
  assert.deepEqual(unattributed(kernel, seen('linux')), ['127.0.0.1']);
});

test('a descriptor whose socket has no name accounts for no socket', () => {
  const seen = (address, id) => ({ address, id });
  // It may be one more descriptor of a socket that is already counted, so it
  // must not cover a socket nobody else owns.
  assert.deepEqual(unattributed(['::1', '::1'], [seen('::1', 'a'), seen('::1', null)]), ['::1']);
  assert.deepEqual(unattributed(['::1'], [seen('::1', null), seen('::1', null)]), ['::1']);
  assert.deepEqual(unattributed(['::1'], [seen('::1', 'a'), seen('::1', null)]), []);
});

test('a kernel socket that no visible process owns is unattributed', () => {
  const seen = (address, id) => ({ address, id });
  assert.deepEqual(unattributed(['127.0.0.1'], [seen('127.0.0.1', 'a')]), []);
  // The reproduced false pass: another user on the wildcard, a visible server on ::1.
  assert.deepEqual(unattributed(['*', '::1'], [seen('::1', 'a')]), ['*']);
  // One socket shared by a parent and its child is still one socket.
  assert.deepEqual(unattributed(['127.0.0.1'], [seen('127.0.0.1', 'a'), seen('127.0.0.1', 'a')]), []);
  assert.deepEqual(unattributed(['127.0.0.1', '127.0.0.1'],
    [seen('127.0.0.1', 'a'), seen('127.0.0.1', 'a')]), ['127.0.0.1']);
  // SO_REUSEPORT: two sockets, two owners.
  assert.deepEqual(unattributed(['127.0.0.1', '127.0.0.1'],
    [seen('127.0.0.1', 'a'), seen('127.0.0.1', 'b')]), []);
  assert.deepEqual(unattributed([], [seen('*', 'a')]), []);
  assert.deepEqual(unattributed(['*', '::1', '*'], []), ['*', '::1']);
});
