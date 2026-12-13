import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { sandbox } from '../examples/fixture.mjs';

const cli = fileURLToPath(new URL('../bin/righttree.js', import.meta.url));
const CONTROLS = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u{202a}-\u{202e}\u{2028}\u{2029}]/u;

function run(args, cwd, env = process.env) {
  const result = spawnSync(process.execPath, [cli, ...args.map(String)], {
    cwd, env, encoding: 'utf8', timeout: 60000,
  });
  assert.ifError(result.error);
  return result;
}

function start(args, cwd, env = process.env) {
  const child = spawn(process.execPath, [cli, ...args.map(String)], {
    cwd, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const chunks = { stdout: [], stderr: [] };
  for (const name of ['stdout', 'stderr']) {
    child[name].setEncoding('utf8').on('data', chunk => chunks[name].push(chunk));
  }
  const done = once(child, 'close').then(([status]) => ({
    status, stdout: chunks.stdout.join(''), stderr: chunks.stderr.join(''),
  }));
  return { child, done };
}

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

const UNAVAILABLE = new Set(['EADDRNOTAVAIL', 'EAFNOSUPPORT']);

// Whether this machine has the address at all. Any other failure is a failure.
function canBind(host) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', error => (UNAVAILABLE.has(error.code) ? resolve(false) : reject(error)));
    server.listen(0, host, () => server.close(() => resolve(true)));
  });
}

function findTool(name) {
  for (const directory of process.env.PATH.split(delimiter).filter(isAbsolute)) {
    const candidate = join(directory, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Keep looking.
    }
  }
  throw new Error(`${name} is not on PATH.`);
}

// Puts a stand-in for a tool ahead of the real one on PATH.
function shim(directory, name, script) {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
  return { ...process.env, PATH: `${directory}${delimiter}${process.env.PATH}` };
}

// An lsof that cannot see one process, as with a listener owned by root.
function hidingLsof(directory, pid) {
  mkdirSync(directory, { recursive: true });
  const filter = join(directory, 'filter.cjs');
  writeFileSync(filter, `
const { spawnSync } = require('node:child_process');
const real = spawnSync(${JSON.stringify(findTool('lsof'))}, process.argv.slice(2), { encoding: 'utf8' });
let keep = true;
const sets = real.stdout.split('\\0\\n').filter(Boolean).filter(set => {
  if (set.startsWith('p')) keep = set.split('\\0')[0] !== 'p${pid}';
  return keep;
});
process.stdout.write(sets.map(set => set + '\\0\\n').join(''));
process.stderr.write(real.stderr);
process.exitCode = sets.length ? real.status : 1;
`);
  return shim(directory, 'lsof', `exec '${process.execPath}' '${filter}' "$@"`);
}

// An lsof that misses every listener the first time it is asked, as when a
// server starts while a check runs.
function lateLsof(directory) {
  const asked = join(directory, 'asked');
  return shim(directory, 'lsof', `if [ ! -e '${asked}' ]; then
  : > '${asked}'
  exit 1
fi
exec '${findTool('lsof')}' "$@"`);
}

test('running without a command, or mixing help with other input, is a usage error', () => {
  const bare = run([]);
  assert.equal(bare.status, 64);
  assert.equal(bare.stdout, '');
  assert.match(bare.stderr, /righttree check PORT/);
  for (const args of [
    ['-hq'], ['-vj'], ['-v', '-C', 'x'], ['-h', '--wait', '1'], ['check', '3000', '--wait'],
    ...['x', '-1', '601', '1.5', '', '007', '1e2'].map(seconds => ['check', '3000', '--wait', seconds]),
    ['check', '3000', '-C', 'a', '-C', 'b'], ['check', '3000', '-w', '1', '-w', '2'],
  ]) assert.equal(run(args).status, 64, args.join(' '));
  const help = run(['--help']).stdout;
  assert.match(help, /--wait SECONDS/);
  // What ends the wait of pick early is part of the description.
  assert.match(help, /unverified listener/);
  // Every option description starts in the same column.
  const columns = help.split('\n').flatMap(line => {
    const option = /^  -\w, --\w+(?: [A-Z]+)? {2,}/.exec(line);
    return option ? [option[0].length] : [];
  });
  assert.equal(columns.length, 6, help);
  assert.equal(new Set(columns).size, 1, help);
  assert.ok(help.split('\n').every(line => line.length <= 80), help);
  assert.equal(run(['-h']).status, 0);
  assert.equal(run(['-v']).status, 0);
});

test('a server in a directory with non-ASCII or escaped characters still matches', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  for (const name of ['한글 폴더', 'back\\slash', 'tab\there', 'café', 'esc\x1b[0m']) {
    const app = temp.checkout(name, 'main');
    const port = await temp.serve(app);
    const result = run(['check', port], app);
    assert.equal(result.status, 0, JSON.stringify(name) + result.stderr);
    assert.doesNotMatch(result.stdout, CONTROLS);
  }
});

test('JSON output hides terminal controls and still parses to the real paths', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app \u009b\u{202e}\u{2028}', 'main');
  const port = await temp.serve(app);
  const result = run(['check', port, '--json'], app);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.doesNotMatch(result.stdout, CONTROLS);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.expected.root, realpathSync(app));
  assert.equal(parsed.listeners[0].cwd, realpathSync(app));
  const picked = run(['pick', port, '--json'], app);
  assert.doesNotMatch(picked.stdout, CONTROLS);
  assert.equal(JSON.parse(picked.stdout).selected, port);
});

test('tools that a package manager put on PATH cannot stand in for Git', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  // A plain directory. Only a stand-in for Git would call it a working tree,
  // and then the server running in it would pass.
  const plain = join(temp.root, 'plain');
  mkdirSync(plain);
  const root = realpathSync(plain);
  const port = await temp.serve(plain);
  const bin = join(temp.root, 'pkg', 'node_modules', '.bin');
  const ran = join(temp.root, 'ran');
  const pretend = `: > '${ran}'
case "$*" in
  *--is-inside-work-tree*) printf 'true\\n%s\\n' '${root}' ;;
  *--absolute-git-dir*) printf '%s/.git\\n' '${root}' ;;
  *) printf 'refs/heads/main\\n' ;;
esac`;
  shim(bin, 'git', pretend);
  const link = join(temp.root, 'tools');
  symlinkSync(bin, link, 'dir');
  // A package directory whose node_modules is a link to a store under another
  // name, reached through a link of its own.
  const store = join(temp.root, 'store', 'deps');
  shim(join(store, '.bin'), 'git', pretend);
  mkdirSync(join(temp.root, 'shared'));
  symlinkSync(store, join(temp.root, 'shared', 'node_modules'), 'dir');
  const alias = join(temp.root, 'shared-tools');
  symlinkSync(join(temp.root, 'shared', 'node_modules', '.bin'), alias, 'dir');
  // macOS also names a directory by its device and inode numbers. Nothing
  // turns that name back into a path, so it cannot be told from a package directory.
  const { dev, ino } = statSync(bin);
  const volume = `/.vol/${dev}/${ino}`;
  const numbered = existsSync(join(volume, 'git')) ? [volume] : [];
  // The directory itself, other spellings of it, links to it, and its numbered name.
  const entries = [bin, `${bin}/.`, bin.replace('/.bin', '//.bin'), `${bin}/../.bin`, link, alias, ...numbered];
  for (const entry of entries) {
    const env = { ...process.env, PATH: `${entry}${delimiter}${process.env.PATH}` };
    const result = run(['check', port], plain, env);
    assert.equal(result.status, 2, entry + result.stdout + result.stderr);
    assert.match(result.stderr, /Run inside a Git working tree/, entry);
    assert.equal(existsSync(ran), false, entry);
  }
});

test('tools that a package manager put on PATH cannot stand in for lsof', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const port = await temp.serve(app);
  const bin = join(temp.root, 'pkg', 'node_modules', '.bin');
  const ran = join(temp.root, 'ran');
  // A stand-in that sees no listener at all.
  shim(bin, 'lsof', `: > '${ran}'\nexit 1`);
  const link = join(temp.root, 'tools');
  symlinkSync(bin, link, 'dir');
  for (const entry of [bin, `${bin}/.`, link]) {
    const env = { ...process.env, PATH: `${entry}${delimiter}${process.env.PATH}` };
    const result = run(['check', port], app, env);
    assert.equal(result.status, 0, entry + result.stderr);
    assert.equal(existsSync(ran), false, entry);
  }
});

test('lsof is found in its system directory on macOS when PATH leaves it out',
  { skip: process.platform !== 'darwin' }, async t => {
    const git = dirname(findTool('git'));
    if (!existsSync('/usr/sbin/lsof') || existsSync(join(git, 'lsof'))) {
      t.skip('This machine keeps lsof next to Git.');
      return;
    }
    const temp = sandbox();
    t.after(() => temp.close());
    const app = temp.checkout('app', 'main');
    const port = await temp.serve(app);
    const result = run(['check', port], app, { ...process.env, PATH: git });
    assert.equal(result.status, 0, result.stderr);
    // A file named lsof that may not be run is a failing lsof, not a missing one.
    const denied = join(temp.root, 'denied');
    mkdirSync(denied);
    writeFileSync(join(denied, 'lsof'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(denied, 'lsof'), 0o644);
    const refused = run(['check', port], app, { ...process.env, PATH: `${denied}${delimiter}${git}` });
    assert.equal(refused.status, 2, refused.stdout);
    assert.match(refused.stderr, /Could not inspect listeners/);
  });

test('an lsof warning about an unreadable mount does not block a check', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const port = await temp.serve(app);
  // Stands in for lsof on a host with a mount it cannot stat: it warns unless
  // warnings are switched off with -w, and leaves a mark when it does.
  const warned = join(temp.root, 'warned');
  const env = shim(join(temp.root, 'warn'), 'lsof', `case " $* " in
  *" -w "*) ;;
  *) : > '${warned}'
     echo "lsof: WARNING: can't stat() fuse file system /mnt/demo" >&2 ;;
esac
exec '${findTool('lsof')}' "$@"`);
  const result = run(['check', port], app, env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(warned), false, 'lsof was asked without -w');
  assert.equal(run(['check', await freePort(), '--json'], app, env).status, 2);
  // A warning is not a failure, whether or not lsof honours -w.
  const real = findTool('lsof');
  const noisy = shim(join(temp.root, 'noisy'), 'lsof',
    `echo "lsof: WARNING: can't stat() fuse file system /mnt/demo" >&2\nexec '${real}' "$@"`);
  assert.equal(run(['check', port], app, noisy).status, 0);
});

test('an lsof that fails has not shown every listener', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const port = await temp.serve(app);
  // The records of the right server are all there, and lsof still reports a failure.
  const partial = shim(join(temp.root, 'partial'), 'lsof', `'${findTool('lsof')}' "$@"\nexit 1`);
  const failed = run(['check', port], app, partial);
  assert.equal(failed.status, 2, failed.stdout);
  assert.match(failed.stderr, /Could not inspect listeners/);
  const broken = shim(join(temp.root, 'broken'), 'lsof', 'echo "lsof: status error" >&2\nexit 2');
  const refused = run(['check', port, '--json'], app, broken);
  assert.equal(refused.status, 2);
  assert.equal(JSON.parse(refused.stdout).status, 'error');
  assert.equal(refused.stderr, '');
  // Only the question about working directories may end that way: lsof exits
  // with 1 when one of the processes it was asked about has gone.
  const real = findTool('lsof');
  const gone = shim(join(temp.root, 'gone'), 'lsof', `case " $* " in
  *" -d cwd "*) '${real}' "$@"; exit 1 ;;
esac
exec '${real}' "$@"`);
  assert.equal(run(['check', port], app, gone).status, 0);
});

test('an lsof that hangs is given up on, and --wait tries again', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const port = await temp.serve(app);
  // Hangs the first time it is asked. exec, so that the time limit ends sleep itself.
  const directory = join(temp.root, 'hangs');
  const asked = join(directory, 'asked');
  const env = shim(directory, 'lsof', `if [ ! -e '${asked}' ]; then
  : > '${asked}'
  exec sleep 30
fi
exec '${findTool('lsof')}' "$@"`);
  const result = run(['check', port, '--wait', '30'], app, env);
  assert.equal(result.status, 0, result.stderr);
  // The check was repeated with the lsof that PATH names, not answered by another.
  assert.match(result.stderr, /Waiting up to 30s/);
});

test('listeners that change during a check are an error, and --wait tries again', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const port = await temp.serve(app);
  const changed = run(['check', port], app, lateLsof(join(temp.root, 'late-1')));
  assert.equal(changed.status, 2, changed.stdout);
  assert.match(changed.stderr, /changed during inspection/);
  const picked = run(['pick', port, '--json'], app, lateLsof(join(temp.root, 'late-2')));
  assert.equal(picked.status, 2);
  assert.equal(JSON.parse(picked.stdout).status, 'error');
  const retried = run(['check', port, '--wait', '20'], app, lateLsof(join(temp.root, 'late-3')));
  assert.equal(retried.status, 0, retried.stderr);
  assert.match(retried.stdout, /same worktree/);
});

test('a repository whose .git is a symbolic link holds its subdirectories, with older Git too', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const store = join(temp.root, 'store.git');
  renameSync(join(app, '.git'), store);
  symlinkSync(store, join(app, '.git'), 'dir');
  const web = join(app, 'web');
  mkdirSync(web);
  const port = await temp.serve(web);
  const git = findTool('git');
  // Git before 2.31 names the repository through the link when asked from a
  // subdirectory, and by where the link leads when asked from the top level.
  const older = shim(join(temp.root, 'older'), 'git', `case " $* " in
  *" --absolute-git-dir "*)
    if [ -n "$('${git}' rev-parse --show-prefix)" ]; then
      printf '%s/.git\\n' "$('${git}' rev-parse --show-toplevel)"
      exit 0
    fi ;;
esac
exec '${git}' "$@"`);
  for (const env of [process.env, older]) {
    for (const cwd of [app, web]) {
      const result = run(['check', port], cwd, env);
      assert.equal(result.status, 0, result.stderr);
    }
  }
  // Two answers that fail, or that are empty, are not two answers that agree.
  const answers = [['refusing', 'exit 128'], ['silent', 'exit 0'], ['blank', 'echo; exit 0'],
    ['failing', `'${git}' "$@"; exit 1`]];
  for (const [name, answer] of answers) {
    const env = shim(join(temp.root, name), 'git', `case " $* " in
  *" --absolute-git-dir "*) ${answer} ;;
esac
exec '${git}' "$@"`);
    const result = run(['check', port, '--json'], app, env);
    assert.equal(result.status, 2, name + result.stdout);
    assert.equal(JSON.parse(result.stdout).listeners[0].reason, 'not-git', name);
  }
});

test('pick asks Git about the expected tree once, however many ports it checks', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const web = join(temp.checkout('app', 'main'), 'web');
  mkdirSync(web);
  const log = join(temp.root, 'git.log');
  const env = shim(join(temp.root, 'count'), 'git', `echo run >> '${log}'\nexec '${findTool('git')}' "$@"`);
  // Nothing listens on these ports, so every Git process is about the expected tree.
  const count = ports => {
    writeFileSync(log, '');
    assert.equal(run(['pick', ...ports], web, env).status, 2);
    return readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
  };
  const free = new Set();
  while (free.size < 3) free.add(await freePort());
  const [first] = free;
  const forOne = count([first]);
  assert.ok(forOne > 0);
  assert.equal(count([...free]), forOne);
});

test('a directory swapped while Git runs is not accepted', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  // The server runs in a separate repository nested in the tree: a real mismatch.
  const nested = realpathSync(temp.checkout(join('app', 'vendor'), 'other'));
  const port = await temp.serve(nested);
  assert.equal(run(['check', port], app).status, 1);
  // While Git answers for that directory, a plain directory of the outer tree
  // takes its place under the same name.
  const plain = join(temp.root, 'plain');
  mkdirSync(plain);
  const env = shim(join(temp.root, 'swap'), 'git', `if [ "$(pwd -P)" = '${nested}' ] && [ -d '${plain}' ]; then
  mv '${nested}' '${join(temp.root, 'moved')}' && mv '${plain}' '${nested}' && cd '${nested}' || exit 9
fi
exec '${findTool('git')}' "$@"`);
  const result = run(['check', port, '--json'], app, env);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  const { status, listeners } = JSON.parse(result.stdout);
  assert.equal(status, 'unknown');
  assert.equal(listeners[0].worktree, null);
  assert.equal(listeners[0].reason, 'cwd-unresolved');
});

test('a directory that is gone once Git has answered is not accepted', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const web = join(realpathSync(app), 'web');
  mkdirSync(web);
  const port = await temp.serve(web);
  assert.equal(run(['check', port], app).status, 0);
  // Git answers for the directory of the server, and then the directory is moved away.
  const env = shim(join(temp.root, 'move'), 'git', `'${findTool('git')}' "$@"
status=$?
case "$*" in
  *symbolic-ref*) if [ "$(pwd -P)" = '${web}' ]; then mv '${web}' '${join(temp.root, 'moved')}'; fi ;;
esac
exit $status`);
  const result = run(['check', port, '--json'], app, env);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  const { status, listeners } = JSON.parse(result.stdout);
  assert.equal(status, 'unknown');
  assert.equal(listeners[0].worktree, null);
  assert.equal(listeners[0].reason, 'cwd-unresolved');
});

test('a listener that lsof cannot see is unverifiable, never a free port or a pass', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const other = temp.checkout('other', 'main');
  const port = await temp.serve(other);
  const [hidden] = temp.pids();
  const env = hidingLsof(join(temp.root, 'hide'), hidden);

  const alone = run(['check', port, '--json'], app, env);
  assert.equal(alone.status, 2, alone.stdout + alone.stderr);
  assert.equal(JSON.parse(alone.stdout).status, 'unknown');
  assert.deepEqual(JSON.parse(alone.stdout).listeners, [
    { pid: null, command: null, addresses: ['127.0.0.1'], cwd: null, worktree: null, reason: 'hidden' },
  ]);
  assert.match(run(['check', port], app, env).stderr, /hidden listener/);
});

// The reproduced false pass: a visible server in the right tree on one
// loopback family, and a process lsof cannot see on the other.
test('a visible server on one loopback family does not cover an unseen one on the other', async t => {
  if (!await canBind('::1')) {
    t.skip('This machine has no IPv6 loopback address.');
    return;
  }
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const other = temp.checkout('other', 'main');
  const port = await temp.serve(other);
  const [hidden] = temp.pids();
  const env = hidingLsof(join(temp.root, 'hide'), hidden);
  await temp.serve(app, { host: '::1', port });
  const both = run(['check', port, '--json'], app, env);
  assert.equal(both.status, 2, both.stdout + both.stderr);
  const { status, listeners } = JSON.parse(both.stdout);
  assert.equal(status, 'unknown');
  assert.equal(listeners.length, 2);
  assert.equal(listeners[0].worktree.root, realpathSync(app));
  assert.deepEqual(listeners[0].addresses, ['::1']);
  assert.equal(listeners[1].reason, 'hidden');
  assert.equal(run(['pick', port], app, env).status, 2);
  // With the real lsof both servers are visible and the wrong one is named.
  assert.equal(run(['check', port], app).status, 1);
});

test('--wait holds until a listener appears and gives up at the limit', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const port = await freePort();

  const began = Date.now();
  const none = run(['check', port, '--wait', '1'], app);
  assert.equal(none.status, 2);
  assert.ok(Date.now() - began >= 1000);
  assert.match(none.stderr, /Waiting up to 1s/);
  assert.equal(none.stderr.match(/Waiting/g).length, 1);
  assert.match(none.stderr, /no visible localhost listener/);
  const silent = run(['check', port, '--wait', '1', '--json'], app);
  assert.equal(silent.stderr, '');
  assert.equal(JSON.parse(silent.stdout).status, 'missing');

  const pending = start(['check', port, '--wait', '30'], app);
  // The announcement is the sign that the first check found nothing.
  await Promise.race([once(pending.child.stderr, 'data'), pending.done]);
  await temp.serve(app, { port });
  const late = await pending.done;
  assert.equal(late.status, 0, late.stderr);
  assert.match(late.stdout, /same worktree/);
  assert.match(late.stderr, /Waiting up to 30s/);

  const picked = run(['pick', await freePort(), port, '-w', '5'], app);
  assert.equal(picked.status, 0, picked.stderr);
  assert.equal(picked.stdout, `${port}\n`);
  // One port matches, so the free one is not waited for.
  assert.equal(picked.stderr, '');

  // A server in another tree is a final answer. Waiting cannot change it.
  const elsewhere = temp.checkout('elsewhere', 'main');
  const asked = Date.now();
  assert.equal(run(['check', port, '--wait', '60'], elsewhere).status, 1);
  assert.ok(Date.now() - asked < 20000);

  // So is a listener that cannot be verified. pick does not wait for the
  // candidate that is still free, since it could not select that one either.
  const plain = join(temp.root, 'plain');
  mkdirSync(plain);
  const unverified = await temp.serve(plain);
  const blocked = run(['pick', unverified, await freePort(), '--wait', '60'], app);
  assert.equal(blocked.status, 2, blocked.stdout);
  assert.doesNotMatch(blocked.stderr, /Waiting/);
  assert.match(blocked.stderr, /Cannot rule out an unverified listener/);
});

test('--wait ends at the first answer that waiting cannot change', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const port = await temp.serve(app);
  // A check that fails is not repeated: lsof runs once.
  const calls = join(temp.root, 'calls');
  const failing = shim(join(temp.root, 'fails'), 'lsof', `echo x >> '${calls}'\nexit 2`);
  const failed = run(['check', port, '--wait', '5'], app, failing);
  assert.equal(failed.status, 2);
  assert.match(failed.stderr, /Could not inspect listeners/);
  assert.doesNotMatch(failed.stderr, /Waiting/);
  assert.equal(readFileSync(calls, 'utf8'), 'x\n');
  const outside = run(['check', port, '--wait', '5'], temp.root);
  assert.equal(outside.status, 2);
  assert.match(outside.stderr, /Run inside a Git working tree/);
  assert.doesNotMatch(outside.stderr, /Waiting/);
  // A listener that is there and cannot be verified is an answer too.
  const plain = await temp.serve(temp.root);
  const unverified = run(['check', plain, '--wait', '5'], app);
  assert.equal(unverified.status, 2);
  assert.match(unverified.stderr, /cannot verify every listener/);
  assert.doesNotMatch(unverified.stderr, /Waiting/);
});

test('a result that cannot be delivered is not reported as success', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const port = await temp.serve(app);
  for (const args of [['pick', port], ['pick', port, '--json'], ['check', port, '--json']]) {
    const { child, done } = start(args, app);
    child.stdout.destroy();
    assert.equal((await done).status, 2, args.join(' '));
  }
  // The text of check is a diagnostic. Losing it must not look like exit 1,
  // which means a different tree.
  const matching = start(['check', port], app);
  matching.child.stdout.destroy();
  assert.equal((await matching.done).status, 0);
  const missing = start(['check', await freePort()], app);
  missing.child.stderr.destroy();
  assert.equal((await missing.done).status, 2);
});

test('error text never carries terminal control sequences from repository settings', t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  temp.git(app, 'config', 'core.worktree', join(temp.root, 'gone\x1b[2K\x1b[1G fake pass'));
  const result = run(['check', '3999'], app);
  assert.equal(result.status, 2);
  assert.doesNotMatch(result.stderr, CONTROLS);
  assert.doesNotMatch(run(['check', '3999', '--json'], app).stdout, CONTROLS);
});
