import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { loopbackKey } from './address.js';
import { toolEnvironment } from './environment.js';
import { kernelListeners, socketId, unattributed } from './sockets.js';
import { unescapeCandidates } from './unescape.js';

// Set as the code of an error that a second attempt may not repeat.
export const BUSY = 'RIGHTTREE_BUSY';
const LSOF_TIMEOUT_MS = 5000;
const MAX_OUTPUT = 16 * 1024 * 1024;
const LSOF_FAILED = 'Could not inspect listeners. Check lsof permissions and try again.';
const LSOF_MISSING = 'lsof was not found. Install it, or add its directory to PATH.';
const UNEXPECTED = 'Unexpected lsof record.';
const NOT_FIELDS = 'This lsof does not print field output (BusyBox lsof does not). Install the lsof package.';
// macOS keeps lsof here. A PATH set up by an editor, a service or a container
// often leaves the directory out.
const SYSTEM_LSOF = process.platform === 'darwin' ? ['/usr/sbin/lsof'] : [];
const PROCESS_ID = /^[1-9]\d{0,9}$/;
// lsof before 4.99.7 prints a descriptor from 10000 up as * and its last three
// digits. Later versions print the number in full.
const DESCRIPTOR = /^(0|[1-9]\d*|\*\d{3})$/;
const HEX = /^0x[0-9a-f]+$/i;
const SOCKET_NUMBER = /^[1-9]\d*$/;
const ENDPOINT = /^(.+):(\d+)(?: \(LISTEN\))?$/;
// Linux lsof appends the source of an NFS mount: "/home/dev/app (filer:/export)".
const NFS_SOURCE = / \([^()]*:\/[^()]*\)$/;

const busy = message => Object.assign(new Error(message), { code: BUSY });

// PATH decides which lsof runs. The system's own is tried only when PATH has
// none that can be started.
function spawnLsof(args) {
  const options = {
    env: toolEnvironment(),
    encoding: 'utf8',
    timeout: LSOF_TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT,
  };
  for (const command of ['lsof', ...SYSTEM_LSOF]) {
    const result = spawnSync(command, args, options);
    if (result.error?.code !== 'ENOENT') return result;
  }
  throw new Error(LSOF_MISSING);
}

// -w silences warnings about mounts lsof cannot stat. They say nothing about
// the port. What lsof cannot see is found through the kernel's socket table.
function lsof(args, { partial = false } = {}) {
  const { error, signal, status, stdout } = spawnLsof(['-nP', '-w', '-a', ...args]);
  if (error?.code === 'ETIMEDOUT') throw busy('lsof timed out. Try again.');
  if (error || signal) throw new Error(LSOF_FAILED);
  // Exit 1 without output: nothing matched. Exit 1 with output is accepted
  // only where a listed process may have exited in the meantime.
  if (status === 0 || (status === 1 && (partial || stdout === ''))) return stdout;
  throw new Error(LSOF_FAILED);
}

function fieldsOf(set) {
  const pairs = set.split('\0').map(field => [field[0], field.slice(1)]);
  const keys = pairs.map(([key]) => key);
  if (keys.includes(undefined) || new Set(keys).size !== keys.length) throw new Error(UNEXPECTED);
  return Object.fromEntries(pairs);
}

function processOf({ p, c, f }) {
  if (!PROCESS_ID.test(p)) throw new Error('Invalid lsof process ID.');
  if (f !== undefined) throw new Error(UNEXPECTED);
  return { pid: Number(p), command: c ?? null };
}

// -F0 ends each field with NUL and each process or file set with NUL and a
// newline. A file name cannot contain NUL, so nothing inside a name can start
// a field or a set. Splitting on newline alone would.
function* files(output) {
  if (output === '') return;
  if (!output.includes('\0')) throw new Error(NOT_FIELDS);
  if (!output.endsWith('\0\n')) throw new Error(UNEXPECTED);
  let owner = null;
  for (const set of output.slice(0, -2).split('\0\n')) {
    const fields = fieldsOf(set);
    if (fields.p !== undefined) owner = processOf(fields);
    else if (owner && fields.f !== undefined) yield { ...fields, ...owner };
    else throw new Error(UNEXPECTED);
  }
}

// One entry per open descriptor of a socket that accepts localhost.
export function listeningSockets(output, port) {
  return [...files(output)].flatMap(({ pid, command, f, n, d }) => {
    const endpoint = ENDPOINT.exec(n ?? '');
    if (!DESCRIPTOR.test(f) || !endpoint || Number(endpoint[2]) !== port) {
      throw new Error('Unexpected lsof endpoint.');
    }
    const address = loopbackKey(endpoint[1], 'lsof');
    if (address === null) return [];
    // What names the socket: its kernel address on macOS, its number on Linux.
    const device = HEX.test(d ?? '') ? d.toLowerCase() : undefined;
    const inode = SOCKET_NUMBER.test(d ?? '') ? d : undefined;
    return [{ pid, command, fd: f, address, device, inode }];
  });
}

const byNumber = (a, b) => a - b;
const pidsOf = sockets => [...new Set(sockets.map(socket => socket.pid))].sort(byNumber);

export function listenerPids(output, port) {
  return pidsOf(listeningSockets(output, port));
}

// The name as printed, then the same without an NFS mount source, each with
// the escapes of lsof undone.
function readings(name) {
  const bare = name.replace(NFS_SOURCE, '');
  return (bare === name ? [name] : [name, bare]).flatMap(text => [text, ...unescapeCandidates(text)]);
}

// lsof may escape special characters or append " (deleted)". Only trust a
// path if it still leads to the directory identified by the kernel.
function locate(name, dev, ino) {
  for (const path of readings(name)) {
    try {
      const found = statSync(path, { bigint: true });
      if (found.isDirectory() && found.dev === dev && found.ino === ino) return path;
    } catch {
      // Not this reading, inaccessible or gone.
    }
  }
  return null;
}

function workingDirectory({ n, D, i }) {
  if (!n?.startsWith('/') || !HEX.test(D ?? '') || !/^\d+$/.test(i ?? '')) {
    return { path: null, reason: 'cwd-hidden' };
  }
  const [dev, ino] = [BigInt(D), BigInt(i)];
  const path = locate(n, dev, ino);
  return path ? { path, dev, ino } : { path: null, reason: 'cwd-unresolved' };
}

// Maps each process to { path, dev, ino }, or to { path: null, reason } when
// its working directory cannot be confirmed.
export function directories(output) {
  return new Map([...files(output)]
    .filter(file => file.f === 'cwd')
    .map(file => [file.pid, workingDirectory(file)]));
}

function owners(sockets, cwds) {
  return pidsOf(sockets).map(pid => {
    const own = sockets.filter(socket => socket.pid === pid);
    const found = cwds.get(pid) ?? { path: null, reason: 'cwd-hidden' };
    return {
      pid,
      command: own[0].command,
      addresses: [...new Set(own.map(socket => socket.address))].sort(),
      directory: found.path ? found : null,
      reason: found.path ? null : found.reason,
    };
  });
}

const signature = sockets => sockets
  .map(({ pid, fd, address, id }) => `${pid}:${fd}:${address}:${id}`).sort().join(' ');

// Every owner of a listening socket that accepts localhost on the port. An
// entry with pid null stands for sockets whose owner lsof cannot show.
export function inspectPort(port) {
  if (!['darwin', 'linux'].includes(process.platform)) {
    throw new Error('RightTree requires macOS or Linux.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('Invalid TCP port.');
  const snapshot = () =>
    listeningSockets(lsof([`-iTCP:${port}`, '-sTCP:LISTEN', '-F0pcfdn']), port)
      .map(socket => ({ ...socket, id: socketId(socket) }));
  const before = snapshot();
  const cwds = before.length
    ? directories(lsof(['-p', pidsOf(before).join(','), '-d', 'cwd', '-F0pfnDi'], { partial: true }))
    : new Map();
  const kernel = kernelListeners(port);
  if (!before.length && !kernel.length) return [];

  const after = snapshot();
  if (signature(before) !== signature(after)) {
    throw busy('Listener ownership changed during inspection. Try again.');
  }
  const unseen = unattributed(kernel, after);
  const hidden = { pid: null, command: null, addresses: unseen, directory: null, reason: 'hidden' };
  return [...owners(after, cwds), ...(unseen.length ? [hidden] : [])];
}
