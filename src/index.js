import { statSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectPort } from './listeners.js';
import { printable } from './text.js';
import { worktreeAt } from './worktree.js';

const MAX_PORT = 65535;
const TITLES = new Map([
  ['match', 'same worktree'],
  ['mismatch', 'wrong worktree'],
  ['missing', 'no visible localhost listener'],
  ['unknown', 'cannot verify every listener'],
]);
const REASONS = new Map([
  ['hidden', 'owned by a process you cannot inspect, such as one started with sudo or in a container'],
  ['cwd-hidden', 'working directory not visible'],
  ['cwd-unresolved', 'working directory could not be confirmed'],
  ['not-git', 'not in a Git working tree'],
  ['git-failed', 'Git could not read its repository'],
]);

const rootOf = owner => (typeof owner?.worktree?.root === 'string' && owner.worktree.root) || null;

export function classify(expected, listeners) {
  if (typeof expected?.root !== 'string' || expected.root === '') {
    throw new TypeError('Expected a worktree with a root path.');
  }
  if (!Array.isArray(listeners)) throw new TypeError('Expected an array of listeners.');
  if (listeners.length === 0) return 'missing';
  if (listeners.some(owner => !rootOf(owner))) return 'unknown';
  return listeners.every(owner => rootOf(owner) === expected.root) ? 'match' : 'mismatch';
}

// An object literal, or an object made without a prototype. A URL, a Map or a
// Date has no key of its own either, and would otherwise pass for {}.
function isPlain(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

function startDirectory(options) {
  if (!isPlain(options)) {
    throw new TypeError('Expected options to be a plain object such as { cwd }.');
  }
  // A misspelt cwd would otherwise mean the caller's own directory.
  if (Object.keys(options).some(key => key !== 'cwd')) {
    throw new TypeError('Unknown option. The only option is cwd.');
  }
  const { cwd = process.cwd() } = options;
  if (cwd instanceof URL) return fileURLToPath(cwd);
  if (typeof cwd !== 'string' || cwd === '') {
    throw new TypeError('Expected cwd to be a directory path or a file URL object.');
  }
  // As text it would be read as a directory named "file:".
  if (/^file:\/\//i.test(cwd)) {
    throw new TypeError('Expected cwd to be a directory path. Pass a file URL as a URL object.');
  }
  return cwd;
}

// The directory was matched to the kernel's record before Git ran. Look
// again afterwards, so that a path swapped in between is not accepted.
function unchanged({ path, dev, ino }) {
  try {
    const now = statSync(path, { bigint: true });
    return now.dev === dev && now.ino === ino;
  } catch {
    return false;
  }
}

function resolve({ pid, command, addresses, directory, reason }) {
  const owner = { pid, command, addresses, cwd: directory?.path ?? null };
  if (!directory) return { ...owner, worktree: null, reason };
  let worktree;
  try {
    worktree = worktreeAt(directory.path);
  } catch {
    // The process may have exited, or Git cannot read the repository there.
    return { ...owner, worktree: null, reason: 'git-failed' };
  }
  if (!worktree) return { ...owner, worktree: null, reason: 'not-git' };
  if (!unchanged(directory)) return { ...owner, worktree: null, reason: 'cwd-unresolved' };
  return { ...owner, worktree, reason: null };
}

function assertPort(port) {
  if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) {
    throw new RangeError('Expected a TCP port from 1 to 65535.');
  }
}

function expectedTree(options) {
  const expected = worktreeAt(startDirectory(options));
  if (!expected) throw new Error('Run inside a Git working tree or pass a valid cwd.');
  return expected;
}

function inspect(port, expected) {
  const listeners = inspectPort(port).map(resolve);
  return { port, status: classify(expected, listeners), expected, listeners };
}

export function checkPort(port, options = {}) {
  assertPort(port);
  return inspect(port, expectedTree(options));
}

// One result per port. The expected tree is the same for all of them, so
// Git is asked for it once.
export function checkPorts(ports, options = {}) {
  if (!Array.isArray(ports)) throw new TypeError('Expected an array of ports.');
  ports.forEach(assertPort);
  const expected = expectedTree(options);
  return ports.map(port => inspect(port, expected));
}

// The directory name is enough to recognise a place. The full path appears
// only where two names are the same, and in the JSON output.
const place = (path, showPath) => (showPath ? path : basename(path) || path);

function label(tree, showPath) {
  const name = tree.branch ?? 'detached or unnamed';
  return `${name}  ·  ${place(tree.root, showPath)}`;
}

function ownerLine(owner, showPath) {
  if (owner.reason === 'hidden') {
    return `  hidden listener  ${(owner.addresses ?? []).join(', ')}  ·  ${REASONS.get('hidden')}`;
  }
  const who = owner.command ? `pid ${owner.pid} (${owner.command})` : `pid ${owner.pid}`;
  if (owner.worktree) return `  ${who}  ${label(owner.worktree, showPath)}`;
  const why = REASONS.get(owner.reason) ?? 'unverified directory';
  const where = typeof owner.cwd === 'string' && owner.cwd ? `  ·  ${place(owner.cwd, showPath)}` : '';
  return `  ${who}  ${why}${where}`;
}

function advice(port, status, listeners) {
  if (status === 'mismatch') return '  Check the port or start a server in this worktree.';
  if (listeners.some(owner => owner.reason === 'hidden')) {
    return `  To see who owns it: sudo lsof -nP -iTCP:${port} -sTCP:LISTEN`;
  }
  return '  Use a direct server started inside a visible Git working tree.';
}

// Text for a terminal. Paths, branch and command names are stripped of
// control and direction characters, since repositories and processes choose them.
export function describe({ port, status, expected, listeners = [] }) {
  const heading = `:${port}  ${TITLES.get(status) ?? 'unknown status'}`;
  if (status === 'match') return printable(`${heading}  ·  ${label(expected, false)}`);
  if (status === 'missing') return `${printable(heading)}\n  Start the server here or check the port.`;
  // Another place that would print under the same name as the expected tree.
  const showPath = listeners.some(({ worktree, cwd }) => (worktree
    ? worktree.root !== expected.root && label(expected, false) === label(worktree, false)
    : typeof cwd === 'string' && cwd !== expected.root && place(cwd, false) === place(expected.root, false)));
  return [
    heading,
    `  expected  ${label(expected, showPath)}`,
    ...listeners.map(owner => ownerLine(owner, showPath)),
    advice(port, status, listeners),
  ].map(printable).join('\n');
}

export function assertWorktree(port, options) {
  const result = checkPort(port, options);
  if (result.status !== 'match') throw new Error(`RightTree ${describe(result)}`);
  return result;
}
