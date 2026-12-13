import { spawnSync } from 'node:child_process';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { gitEnvironment } from './environment.js';

// safe.bareRepository=explicit: a directory that only looks like a bare
// repository (HEAD, objects, refs) does not count as one.
const GIT = ['--no-optional-locks', '-c', 'safe.bareRepository=explicit'];
const GIT_TIMEOUT_MS = 3000;
const GIT_MAX_OUTPUT = 64 * 1024;
const INSIDE = 'true\n';
const NOT_A_TREE = /not a git repository|must be run in a work tree|cannot use bare repository/;

// A Git hook can export GIT_DIR, GIT_WORK_TREE and index/config overrides
// pointing at the caller. Resolve each directory independently.
function git(cwd, args) {
  const result = spawnSync('git', [...GIT, ...args], {
    cwd,
    env: gitEnvironment(),
    encoding: 'utf8',
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_OUTPUT,
  });
  if (result.error || result.signal) {
    throw new Error('Could not run Git. Check your directory, Git installation and PATH.');
  }
  return result;
}

// The system's own error text names the path, which repository settings can
// fill with terminal control sequences. Report a fixed message instead.
function physical(path, message) {
  try {
    const real = realpathSync.native(path);
    if (statSync(real).isDirectory()) return real;
  } catch {
    // Reported below.
  }
  throw new Error(message);
}

function sameEntry(a, b) {
  const [one, other] = [a, b].map(path => lstatSync(path, { bigint: true }));
  return one.ino !== 0n && one.dev === other.dev && one.ino === other.ino;
}

// Whether a directory is the root or lies below it. A directory can have a
// second name that resolving links does not remove, such as the data volume
// of macOS. Then the text does not show it and what is on disk decides: an
// ancestor that is the root itself and holds the same .git entry.
function contains(root, here) {
  if (here === root || here.startsWith(root.endsWith(sep) ? root : root + sep)) return true;
  try {
    for (let at = here; ; at = dirname(at)) {
      if (sameEntry(at, root)) return sameEntry(join(at, '.git'), join(root, '.git'));
      if (dirname(at) === at) return false;
    }
  } catch {
    return false;
  }
}

// The directory Git keeps the repository in, or null when Git names none.
// Git before 2.31 prints a .git that is a symbolic link unresolved from a
// subdirectory and resolved from the top level, so links are resolved here.
function gitDirectory(cwd) {
  const { status, stdout } = git(cwd, ['rev-parse', '--absolute-git-dir']);
  if (status !== 0 || !stdout.endsWith('\n')) return null;
  try {
    return realpathSync.native(stdout.slice(0, -1));
  } catch {
    return null;
  }
}

// A repository nested in a tree can name the outer tree as its own in its
// settings. The directory is part of the tree only when Git finds the same
// repository from there as from the root.
function sameRepository(here, root) {
  const inner = gitDirectory(here);
  return inner !== null && inner === gitDirectory(root);
}

// Git prints core.worktree as the top level even from a directory outside it,
// and every submodule sets core.worktree. So ask Git whether this directory
// is inside the tree, then confirm on disk that it is under the root.
function topLevel(here) {
  const { status, stdout, stderr } = git(here, ['rev-parse', '--is-inside-work-tree', '--show-toplevel']);
  if (status !== 0) {
    if (NOT_A_TREE.test(stderr)) return null;
    if (/dubious ownership/.test(stderr)) {
      throw new Error('Git does not trust this repository because another user owns it. ' +
        'See safe.directory in git help config.');
    }
    throw new Error('Git could not read this repository. Run git status there for details.');
  }
  if (!stdout.startsWith(INSIDE) || !stdout.endsWith('\n')) return null;
  const root = physical(stdout.slice(INSIDE.length, -1), 'Git named a working tree that cannot be read.');
  if (!contains(root, here)) return null;
  return here === root || sameRepository(here, root) ? root : null;
}

// The working tree that contains a directory, or null when there is none.
export function worktreeAt(cwd) {
  const here = physical(cwd, 'Could not read the directory. Check that it exists and that you can open it.');
  const root = topLevel(here);
  if (!root) return null;
  const head = git(here, ['symbolic-ref', '--quiet', 'HEAD']);
  const branch = head.status === 0 ? head.stdout.replace(/\n$/, '').replace(/^refs\/heads\//, '') : '';
  return { root, branch: branch || null };
}
