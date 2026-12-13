import { spawnSync } from 'node:child_process';
import { readFileSync, readlinkSync } from 'node:fs';
import { endianness } from 'node:os';
import { loopbackKey } from './address.js';
import { toolEnvironment } from './environment.js';

// lsof lists only the processes this user may inspect. A server started with
// sudo, by another account or in a container still answers on the port. The
// kernel's socket table shows those sockets too, without naming their owner.

const TIMEOUT_MS = 5000;
const MAX_OUTPUT = 16 * 1024 * 1024;
const NETSTAT_HEADER = /^Proto\s+Recv-Q\s+Send-Q\s+Local Address\b/m;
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

// nettop uses host:port for IPv4 and host.port for IPv6, grouped under name.pid,, rows.
function parseNettop(output, port) {
  const rows = output.split('\n').filter(row => !/^[^<>]*\.\d+,,$/.test(row));
  if (rows.shift() !== ',state,' || rows.pop() !== '' || !rows.length) {
    throw new Error('No usable socket table from netstat or nettop. Try Node from nodejs.org.');
  }
  return rows.flatMap(row => {
    const match = /^tcp[46] ([^,<>]+)[:.](\d+|\*)<->[^,]+,([^,]+),$/.exec(row);
    if (!match) throw new Error('Unexpected nettop socket.');
    const [, host, service, state] = match;
    if (state.trim().toLowerCase() !== 'listen') return [];
    if (service === '*') throw new Error('Unexpected nettop listener port.');
    if (Number(service) !== port) return [];
    const key = loopbackKey(host, 'nettop');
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

function macTable(run, command, args) {
  const { error, signal, status, stdout } = run(command, args, {
    env: toolEnvironment(),
    encoding: 'utf8',
    timeout: TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT,
  });
  if (error || signal || status !== 0) {
    throw new Error(`Could not read the socket table with ${command}. Try again.`);
  }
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

// Use fixed system paths. Tests can substitute the platform and readers.
export function kernelListeners(port, { platform = process.platform, read = readFileSync, run = spawnSync } = {}) {
  if (platform === 'darwin') {
    const output = macTable(run, '/usr/sbin/netstat', ['-anl', '-p', 'tcp']);
    // On macOS 27, netstat can exit successfully with no output under Homebrew Node.
    if (output !== '') return parseNetstat(output, port);
    const snapshot = macTable(run, '/usr/bin/nettop', ['-n', '-m', 'tcp', '-L', '1', '-J', 'state']);
    return parseNettop(snapshot, port);
  }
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
