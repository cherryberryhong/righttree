import { spawnSync } from 'node:child_process';
import { readFileSync, readlinkSync } from 'node:fs';
import { endianness } from 'node:os';
import { loopbackKey } from './address.js';
import { toolEnvironment } from './environment.js';

// lsof lists only the processes this user may inspect. A server started with
// sudo, by another account or in a container still answers on the port. The
// kernel's socket table shows those sockets too, without naming their owner.

// A fixed system path, so that nothing on PATH can stand in for it.
const NETSTAT = '/usr/sbin/netstat';
const NETSTAT_TIMEOUT_MS = 5000;
const MAX_OUTPUT = 16 * 1024 * 1024;
const NETSTAT_HEADER = /^Proto\s+Recv-Q\s+Send-Q\s+Local Address\b/m;
const NETSTAT_EMPTY = 'netstat listed no sockets at all. macOS can hide them from a program with an ad-hoc ' +
  'code signature, such as Node from Homebrew, and from what that program starts. ' +
  'Try the Node from nodejs.org.';
const PROC_HEADER = /^\s*sl\s+local_address\b/;
const PROC_ADDRESS = '([0-9A-F]{8}|[0-9A-F]{32}):([0-9A-F]{4})';
const PROC_ROW = new RegExp(`^\\s*\\d+:\\s+${PROC_ADDRESS}\\s+${PROC_ADDRESS}\\s+([0-9A-F]{2})\\s`, 'i');
const PROC_UNEXPECTED = 'Unexpected /proc/net socket table.';
const TCP_LISTEN = 0x0a;

// Loopback addresses of the sockets listening on a port, one entry per
// socket, from `netstat -anl -p tcp` on macOS.
export function parseNetstat(output, port) {
  const header = NETSTAT_HEADER.exec(output);
  if (!header) throw new Error('Unexpected netstat output.');
  return output.slice(header.index).split('\n').flatMap(line => {
    const [protocol, , , local, , state] = line.trim().split(/\s+/);
    if (!/^tcp(4|6|46)$/.test(protocol) || state !== 'LISTEN') return [];
    const dot = local.lastIndexOf('.');
    const service = local.slice(dot + 1);
    if (dot < 1 || !/^(\d+|\*)$/.test(service)) throw new Error('Unexpected netstat address.');
    if (Number(service) !== port) return [];
    const key = loopbackKey(local.slice(0, dot), 'netstat');
    return key === null ? [] : [key];
  });
}

// The kernel prints an address as 32-bit words in host byte order.
function procAddress(hex, littleEndian) {
  const bytes = hex.match(/.{8}/g).flatMap(word => {
    const pairs = word.match(/../g);
    return littleEndian ? pairs.toReversed() : pairs;
  });
  if (bytes.length === 4) return bytes.map(byte => parseInt(byte, 16)).join('.');
  return bytes.join('').match(/.{4}/g).join(':');
}

// The same, from /proc/net/tcp or /proc/net/tcp6 on Linux.
export function parseProcNet(text, port, littleEndian = endianness() === 'LE') {
  if (text === '') return [];
  const [header, ...rows] = text.replace(/\n$/, '').split('\n');
  if (!PROC_HEADER.test(header)) throw new Error(PROC_UNEXPECTED);
  return rows.flatMap(row => {
    const match = PROC_ROW.exec(row);
    if (!match) throw new Error(PROC_UNEXPECTED);
    const [, address, service, , , state] = match;
    if (parseInt(state, 16) !== TCP_LISTEN || parseInt(service, 16) !== port) return [];
    const key = loopbackKey(procAddress(address, littleEndian), '/proc/net');
    return key === null ? [] : [key];
  });
}

// Addresses on which the kernel has more listening sockets than the visible
// processes account for. kernel: one address per socket. visible: one
// { address, id } per open descriptor, where id names the socket.
// A descriptor whose socket has no name (id null) accounts for none: it may
// be one more descriptor of a socket already counted.
export function unattributed(kernel, visible) {
  const sockets = address => kernel.filter(key => key === address).length;
  const owned = address => new Set(visible
    .filter(socket => socket.address === address && socket.id !== null)
    .map(socket => socket.id)).size;
  return [...new Set(kernel)].filter(address => sockets(address) > owned(address)).sort();
}

function netstat(run) {
  const { error, signal, status, stdout } = run(NETSTAT, ['-anl', '-p', 'tcp'], {
    env: toolEnvironment(),
    encoding: 'utf8',
    timeout: NETSTAT_TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT,
  });
  if (error || signal || status !== 0) {
    throw new Error('Could not read the socket table with netstat. Try again.');
  }
  // netstat prints its header together with the first socket, and a running
  // Mac has sockets. No output at all means the system withheld them.
  if (stdout === '') throw new Error(NETSTAT_EMPTY);
  return stdout;
}

function procTable(read, path, required) {
  try {
    return read(path, 'utf8');
  } catch (error) {
    // Without IPv6 the kernel has no tcp6 table.
    if (!required && error?.code === 'ENOENT') return '';
    throw new Error('Could not read the socket table under /proc/net.');
  }
}

// The paths and the netstat program are fixed. The platform and the two
// readers are parameters only so that tests can stand in for the system.
export function kernelListeners(port, { platform = process.platform, read = readFileSync, run = spawnSync } = {}) {
  if (platform === 'darwin') return parseNetstat(netstat(run), port);
  const tcp = procTable(read, '/proc/net/tcp', true);
  if (tcp === '') throw new Error(PROC_UNEXPECTED);
  return [...parseProcNet(tcp, port), ...parseProcNet(procTable(read, '/proc/net/tcp6', false), port)];
}

// One listening socket can be open in several processes after a fork. This
// names the socket itself, so that it counts once. null: nothing names the
// socket. The process and the descriptor number do not: after a fork or a dup
// two of them are one socket, and counted as two they would cover a socket
// whose owner is not visible.
export function socketId({ pid, fd, device, inode }, platform = process.platform, readlink = readlinkSync) {
  if (platform !== 'linux') return device ?? null;
  // lsof shortens a descriptor from 10000 up (*062), which names no path.
  if (/^\d+$/.test(fd)) {
    try {
      return readlink(`/proc/${pid}/fd/${fd}`);
    } catch {
      // The process may have exited. Use what lsof reported.
    }
  }
  return inode ? `socket:[${inode}]` : null;
}
