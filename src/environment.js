import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { delimiter, isAbsolute, join, normalize, sep } from 'node:path';

const DEFAULT_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
// npm, pnpm and Yarn 1 put these directories first on PATH while they run a
// script. A dependency can ship a file named git or lsof there. Yarn 2 and
// later use a temporary folder under another name, which is not recognised.
const PACKAGE_BIN = /(^|\/)node_modules\/\.bin\/*$/i;
// Git finds the per-user configuration through these. Without them a
// repository that relies on safe.directory, or includes a file under ~, fails.
const GIT_HOME = ['HOME', 'XDG_CONFIG_HOME'];
const USER_ID = /^\d+$/;
// No path may hold more links than this: 32 on macOS, 40 on Linux.
const MAX_LINKS = 40;

// The directory an entry leads to. One that does not exist leads nowhere and
// stays as written. One that exists under a name nothing resolves, such as
// /.vol/<device>/<inode> on macOS, could be any directory: null.
function target(entry) {
  try {
    return realpathSync.native(entry);
  } catch {
    return existsSync(entry) ? null : entry;
  }
}

// What a symbolic link holds. null: not a link, not there or not ours to read.
function linkAt(path) {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null;
  } catch {
    return null;
  }
}

// Where an entry ends up does not show every name on the way there. A link to
// app/node_modules/.bin ends up under another name when node_modules or .bin
// is a link as well. So follow the entry one link at a time and look at how
// it reads after each.
function passesPackageBin(entry) {
  let [done, rest] = [sep, entry.split(sep)];
  for (let links = 0; rest.length;) {
    const [name, ...after] = rest;
    const at = join(done, name);
    const held = linkAt(at);
    if (held === null) {
      [done, rest] = [at, after];
      continue;
    }
    // Links that only lead to each other name no directory to look in.
    if (++links > MAX_LINKS) return true;
    if (isAbsolute(held)) done = sep;
    rest = [...held.split(sep), ...after];
    if (PACKAGE_BIN.test(join(done, ...rest))) return true;
  }
  return false;
}

// The same directory can be written as a/./b, a//b or a/x/../b, or be
// reached through one symbolic link or several.
function isPackageBin(entry) {
  const real = target(entry);
  return real === null || PACKAGE_BIN.test(normalize(entry)) || PACKAGE_BIN.test(real) ||
    passesPackageBin(entry);
}

// Resolve tools using absolute PATH entries only. A relative lookup would
// change meaning when we inspect the listener's working directory.
export function toolEnvironment(path = process.env.PATH) {
  const paths = (path ?? DEFAULT_PATH).split(delimiter)
    .filter(entry => isAbsolute(entry) && !isPackageBin(entry));
  if (!paths.length) throw new Error('Add an absolute directory to PATH for Git and lsof.');
  // The C locale keeps tool messages and the name escapes of lsof in one known form.
  return { PATH: paths.join(delimiter), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
}

// Every GIT_* variable stays out. A Git hook exports GIT_DIR and others
// pointing at the caller, which would answer for the wrong directory.
export function gitEnvironment(env = process.env) {
  const home = GIT_HOME
    .filter(name => typeof env[name] === 'string' && isAbsolute(env[name]))
    .map(name => [name, env[name]]);
  // Under sudo, Git reads this to accept a repository that belongs to the
  // user who ran sudo. Git ignores it unless it runs as root.
  const sudo = typeof env.SUDO_UID === 'string' && USER_ID.test(env.SUDO_UID)
    ? [['SUDO_UID', env.SUDO_UID]]
    : [];
  return { ...toolEnvironment(env.PATH), ...Object.fromEntries([...home, ...sudo]) };
}
