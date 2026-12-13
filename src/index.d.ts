export interface Worktree {
  /** Physical path of the top level, with symbolic links resolved. */
  root: string;
  /** Branch name, or null on a detached HEAD. */
  branch: string | null;
}

export type Status = 'match' | 'mismatch' | 'missing' | 'unknown';

/**
 * Why a listener could not be tied to a working tree.
 * - `hidden`: the socket belongs to a process this user cannot inspect.
 * - `cwd-hidden`: the process is visible, its working directory is not.
 * - `cwd-unresolved`: the reported directory could not be confirmed on disk.
 * - `not-git`: the directory is not inside a Git working tree.
 * - `git-failed`: Git could not read the repository there.
 */
export type Reason = 'hidden' | 'cwd-hidden' | 'cwd-unresolved' | 'not-git' | 'git-failed';

export interface Listener {
  /** Process ID, or null for sockets whose owner cannot be inspected. */
  pid: number | null;
  /**
   * Command name as lsof reports it. It may be shortened. On Linux it is the
   * name of the main thread, which a runtime can change: recent Node.js
   * versions show `MainThread`.
   */
  command: string | null;
  /** What the sockets accept: `*` for a wildcard bind, `127.0.0.1` or `::1`. */
  addresses: string[];
  /** Confirmed working directory of the process. */
  cwd: string | null;
  worktree: Worktree | null;
  /** Null exactly when `worktree` is set. */
  reason: Reason | null;
}

export interface Check {
  port: number;
  status: Status;
  expected: Worktree;
  listeners: Listener[];
}

export interface Options {
  /**
   * A directory inside the expected working tree: a path, or a `URL` object
   * with the `file:` scheme. A `file:` URL written as text is rejected.
   * Defaults to `process.cwd()`.
   */
  cwd?: string | URL;
}

/**
 * Compares the working tree of every localhost listener on a port with the
 * tree that contains `options.cwd`. Throws when the comparison cannot run,
 * and a `TypeError` for an option other than `cwd` or for options that are
 * not a plain object, such as a `URL` passed in place of `{ cwd }`. An error
 * with `code: 'RIGHTTREE_BUSY'` is transient: the listeners changed during
 * the check or lsof timed out, and a second attempt may succeed.
 */
export function checkPort(port: number, options?: Options): Check;

/** `checkPort` for several ports. The expected tree is resolved once. */
export function checkPorts(ports: readonly number[], options?: Options): Check[];

/** Like `checkPort`, and throws unless the status is `match`. */
export function assertWorktree(port: number, options?: Options): Check;

/** Text for a terminal. Control and direction characters are replaced with `?`. */
export function describe(result: {
  port: number;
  status: Status;
  expected: Worktree;
  listeners?: ReadonlyArray<Pick<Listener, 'pid' | 'worktree'> & Partial<Listener>>;
}): string;

export function classify(
  expected: Worktree,
  listeners: ReadonlyArray<{ worktree: Worktree | null }>,
): Status;
