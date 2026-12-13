import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { assertWorktree, checkPort, checkPorts, classify, describe } from 'righttree';
import { sandbox } from '../examples/fixture.mjs';
import { gitEnvironment, toolEnvironment } from '../src/environment.js';

const cli = fileURLToPath(new URL('../bin/righttree.js', import.meta.url));
function run(args, cwd, env = process.env) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd, env, encoding: 'utf8', timeout: 30000,
  });
  assert.ifError(result.error);
  return result;
}

test('tool environment excludes Git overrides, relative, empty and package PATH entries', () => {
  assert.deepEqual(toolEnvironment('.:../tools::/usr/bin:bin:/bin:'), {
    PATH: '/usr/bin:/bin', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C',
  });
  assert.throws(() => toolEnvironment('::.'), /PATH/);
  // npm, pnpm and Yarn 1 add these while they run a script.
  const hoisted = '/work/app/node_modules/.bin:/work/node_modules/.bin/:/NODE_MODULES/.BIN:/usr/bin';
  assert.equal(toolEnvironment(hoisted).PATH, '/usr/bin');
  const lookalike = '/opt/node_modules/.bin/tools:/opt/my_node_modules/.bin:/usr/bin';
  assert.equal(toolEnvironment(lookalike).PATH, lookalike);
  assert.throws(() => toolEnvironment('/a/node_modules/.bin'), /PATH/);
  // The same directory under another spelling.
  for (const spelling of ['/a/node_modules/.bin/.', '/a/node_modules/./.bin', '/a/node_modules//.bin',
    '/a/node_modules/.bin/../.bin', '/a/node_modules/x/../.bin', '/a/node_modules/.bin/./']) {
    assert.equal(toolEnvironment(`${spelling}:/usr/bin`).PATH, '/usr/bin', spelling);
  }
});

test('a symbolic link to a package directory is not a place to look for tools', t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const bin = join(temp.root, 'pkg', 'node_modules', '.bin');
  const plain = join(temp.root, 'plain');
  const link = join(temp.root, 'tools');
  mkdirSync(bin, { recursive: true });
  mkdirSync(plain);
  symlinkSync(bin, link, 'dir');
  const missing = join(temp.root, 'missing');
  assert.equal(toolEnvironment(`${link}:${plain}:${missing}:/usr/bin`).PATH, `${plain}:${missing}:/usr/bin`);
  // macOS also names a directory by its device and inode numbers. That name
  // exists and nothing resolves it, so it could be the package directory.
  const { dev, ino } = statSync(bin);
  const volume = `/.vol/${dev}/${ino}`;
  if (existsSync(volume)) {
    assert.equal(toolEnvironment(`${volume}:${plain}`).PATH, plain);
    assert.throws(() => toolEnvironment(volume), /PATH/);
  }
});

test('a link is followed one step at a time, since a package directory can itself be a link', t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const at = (...parts) => join(temp.root, ...parts);
  // node_modules is a link to a store kept under another name.
  mkdirSync(at('store', 'deps', '.bin', 'sub'), { recursive: true });
  mkdirSync(at('a'));
  symlinkSync(at('store', 'deps'), at('a', 'node_modules'), 'dir');
  symlinkSync(at('a', 'node_modules', '.bin'), at('tools-a'), 'dir');
  // .bin is a link to a directory under another name.
  mkdirSync(at('b', 'node_modules'), { recursive: true });
  mkdirSync(at('b', 'real'));
  symlinkSync(at('b', 'real'), at('b', 'node_modules', '.bin'), 'dir');
  symlinkSync(at('b', 'node_modules', '.bin'), at('tools-b'), 'dir');
  // A link in the middle of the entry, a relative link, a link to a link, and
  // a way back up through a link.
  symlinkSync(at('a', 'node_modules'), at('modules'), 'dir');
  symlinkSync(join('a', 'node_modules', '.bin'), at('tools-relative'), 'dir');
  symlinkSync(at('tools-a'), at('tools-again'), 'dir');
  symlinkSync(at('a', 'node_modules', '.bin', 'sub'), at('deep'), 'dir');
  // Links that only lead to each other name no directory at all.
  symlinkSync(at('loop-b'), at('loop-a'));
  symlinkSync(at('loop-a'), at('loop-b'));
  for (const entry of [at('tools-a'), at('tools-b'), at('modules', '.bin'), at('tools-relative'),
    at('tools-again'), `${at('tools-a')}/`, `${at('deep')}/..`, at('loop-a')]) {
    assert.equal(toolEnvironment(`${entry}:/usr/bin`).PATH, '/usr/bin', entry);
  }
  // The store under its own name is a directory like any other, and so is a link to it.
  symlinkSync(at('store', 'deps'), at('store-link'), 'dir');
  const kept = [at('store', 'deps', '.bin'), at('store-link'), at('store-link', '.bin'), at('b', 'real'),
    at('deep'), at('a')].join(':');
  assert.equal(toolEnvironment(kept).PATH, kept);
});

test('Git gets the home directory from the caller and no Git override', t => {
  const env = gitEnvironment({
    PATH: '/usr/bin', HOME: '/home/dev', XDG_CONFIG_HOME: 'relative', LANG: 'ko_KR.UTF-8',
    GIT_DIR: '/x/.git', GIT_WORK_TREE: '/x', GIT_CONFIG_GLOBAL: '/x/config',
  });
  assert.deepEqual(env, { PATH: '/usr/bin', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', HOME: '/home/dev' });
  assert.deepEqual(gitEnvironment({ PATH: '/usr/bin', XDG_CONFIG_HOME: '/cfg' }),
    { PATH: '/usr/bin', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', XDG_CONFIG_HOME: '/cfg' });
  // Under sudo, Git reads this to accept the repositories of the user who ran sudo.
  assert.equal(gitEnvironment({ PATH: '/usr/bin', SUDO_UID: '501' }).SUDO_UID, '501');
  for (const value of ['', 'root', '-1', '50 1', '1e3', '0x1f5']) {
    assert.equal('SUDO_UID' in gitEnvironment({ PATH: '/usr/bin', SUDO_UID: value }), false, value);
  }
  // lsof and netstat never get it, also when the caller has it set.
  const sudo = process.env.SUDO_UID;
  t.after(() => {
    if (sudo === undefined) delete process.env.SUDO_UID;
    else process.env.SUDO_UID = sudo;
  });
  process.env.SUDO_UID = '501';
  assert.equal(gitEnvironment().SUDO_UID, '501');
  assert.equal('SUDO_UID' in toolEnvironment('/usr/bin'), false);
  assert.equal('SUDO_UID' in toolEnvironment(), false);
});

test('every visible owner must be verifiable and in the same physical tree', () => {
  const a = { root: '/a/shop', branch: 'main' };
  const b = { root: '/b/shop', branch: 'main' };
  const owners = (...trees) => trees.map((worktree, pid) => ({ pid, worktree }));
  assert.equal(classify(a, []), 'missing');
  assert.equal(classify(a, owners(a, a)), 'match');
  assert.equal(classify(a, owners(a, b)), 'mismatch');
  assert.equal(classify(a, owners(a, null)), 'unknown');
  assert.equal(classify(a, owners(null, b)), 'unknown');
  const text = describe({ port: 3000, status: 'mismatch', expected: a, listeners: owners(b) });
  assert.ok(text.includes('/a/shop') && text.includes('/b/shop'));
});

test('a malformed owner is unverified, and a malformed question is an error', () => {
  const a = { root: '/a/shop', branch: 'main' };
  for (const owner of [null, undefined, {}, { pid: 1 }, { worktree: {} }, { worktree: { root: '' } },
    { worktree: { root: 7 } }]) {
    assert.equal(classify(a, [{ pid: 1, worktree: a }, owner]), 'unknown', JSON.stringify(owner));
  }
  // Without this, two missing roots compare equal and pass.
  for (const expected of [undefined, null, {}, { root: '' }, { root: 7 }]) {
    assert.throws(() => classify(expected, [{ pid: 1, worktree: expected }]), TypeError);
  }
  for (const listeners of [undefined, null, 'none', { length: 0 }]) {
    assert.throws(() => classify(a, listeners), TypeError);
  }
});

test('terminal labels remove controls and ambiguous direction marks', () => {
  const expected = { root: '/a/shop\n\x1b[31m', branch: 'feat\u{202e}evil' };
  assert.doesNotMatch(describe({ port: 80, status: 'match', expected }), /[\n\x1b\u{202e}]/u);
});

test('each listener line says who it is and why it could not be verified', () => {
  const expected = { root: '/a/shop', branch: 'main' };
  const listeners = [
    { pid: 7, command: 'node', addresses: ['127.0.0.1'], cwd: '/tmp/x', worktree: null, reason: 'not-git' },
    { pid: 8, command: 'node', addresses: ['::1'], cwd: null, worktree: null, reason: 'cwd-hidden' },
    { pid: null, command: null, addresses: ['*', '::1'], cwd: null, worktree: null, reason: 'hidden' },
    { pid: 9, worktree: null },
  ];
  const text = describe({ port: 3000, status: 'unknown', expected, listeners });
  // The directory name is enough to recognise it. The full path is in the JSON.
  assert.match(text, /pid 7 \(node\)  not in a Git working tree  ·  x$/m);
  assert.ok(!text.includes('/tmp'));
  assert.match(text, /pid 8 \(node\)  working directory not visible/);
  assert.match(text, /hidden listener  \*, ::1  ·/);
  assert.match(text, /pid 9  unverified directory/);
  assert.match(text, /sudo lsof -nP -iTCP:3000 -sTCP:LISTEN/);

  // A place that shares its name with the expected tree is written in full.
  // By name alone the two lines would read as one directory.
  const copy = describe({ port: 3000, status: 'unknown', expected: { root: '/code/shop', branch: 'main' }, listeners: [
    { pid: 7, command: 'node', addresses: ['127.0.0.1'], cwd: '/downloads/shop', worktree: null, reason: 'not-git' },
  ] });
  assert.match(copy, /expected  main  ·  \/code\/shop$/m);
  assert.match(copy, /not in a Git working tree  ·  \/downloads\/shop$/m);
  // The root directory has no name of its own.
  const atRoot = describe({ port: 3000, status: 'unknown', expected, listeners: [
    { pid: 7, command: 'node', addresses: ['127.0.0.1'], cwd: '/', worktree: null, reason: 'not-git' },
  ] });
  assert.match(atRoot, /not in a Git working tree  ·  \/$/m);

  const hostile = describe({ port: 1, status: 'unknown', expected, listeners: [
    { pid: 3, command: 'a\x1b[2Kb', cwd: '/x\nfake line', worktree: null, reason: '__proto__' },
  ] });
  assert.equal(hostile.split('\n').length, 4);
  assert.doesNotMatch(hostile, /\x1b/);
  assert.match(describe({ port: 1, status: 'other', expected }), /unknown status/);
});

test('usage errors never run a check, and help and version work outside Git', () => {
  for (const args of [
    ['check'], ['check', '22', '23'], ['pick'], ['other', '3000'],
    ['check', '--version'], ['check', '-h'], ['pick', '5173', '-v'], ['check', '3000', '--help'],
    ['check', '3000', '-qj'], ['pick', '3000', '--quiet'], ['check', '42', '--cwd'],
    ['check', '42', '--cwd', ''], ['check', '42', '-C', 'file:///tmp'], ['check', '42', '-C', 'FILE:///tmp'],
    ['pick', ...Array.from({length: 9}, (_, i) => String(i + 1))],
    ...['0', '65536', '3000x', '3e3', ' 80', '-1', '--all', '3000;false'].map(p => ['check', p]),
  ]) assert.equal(run(args).status, 64, args.join(' '));
  assert.match(run(['--help'], '/').stdout, /righttree pick/);
  assert.match(run(['--version'], '/').stdout, /^\d+\.\d+\.\d+/);
  assert.throws(() => checkPort('3000'), RangeError);
});

test('the library rejects options it would otherwise ignore', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  // A misspelt cwd would otherwise mean the caller's own directory.
  for (const options of [null, 'dir', 7, [app], { cwd: null }, { cwd: 7 }, { cwd: '' }, { cwd: [app] },
    { cwdd: app }, { Cwd: app }, { cwd: app, extra: true }]) {
    assert.throws(() => checkPort(3000, options), TypeError, JSON.stringify(options));
    assert.throws(() => assertWorktree(3000, options), TypeError, JSON.stringify(options));
  }
  // A URL in place of { cwd }, or any other object without keys of its own,
  // would mean the caller's own directory too.
  class Settings {}
  for (const options of [pathToFileURL(app), new Map([['cwd', app]]), new Date(0), /cwd/, new Settings()]) {
    assert.throws(() => checkPort(3000, options), /plain object/, String(options));
    assert.throws(() => assertWorktree(3000, options), /plain object/, String(options));
    assert.throws(() => checkPorts([3000], options), /plain object/, String(options));
  }
  assert.throws(() => checkPort(3000, { cwd: new URL('https://example.com/') }), TypeError);
  // Text that starts with file: would be read as a relative directory name.
  assert.throws(() => checkPort(3000, { cwd: pathToFileURL(app).href }), /URL object/);
  // A scheme is read without regard to case.
  for (const cwd of ['FILE:///tmp', 'File://localhost/tmp']) {
    assert.throws(() => checkPort(3000, { cwd }), /URL object/, cwd);
  }
  const port = await temp.serve(app);
  assert.equal(checkPort(port, { cwd: pathToFileURL(app) }).status, 'match');
  // An object made without a prototype is as plain as a literal.
  assert.equal(checkPort(port, Object.assign(Object.create(null), { cwd: app })).status, 'match');
  assert.deepEqual(checkPorts([port], { cwd: app }), [checkPort(port, { cwd: app })]);
  assert.throws(() => checkPorts(port, { cwd: app }), TypeError);
  assert.throws(() => checkPorts([port, 0], { cwd: app }), RangeError);
  // An undefined cwd is the documented default, the caller's directory.
  try {
    checkPort(port, { cwd: undefined });
  } catch (error) {
    assert.ok(!(error instanceof TypeError), 'cwd: undefined is not a type error');
  }
});

test('a listener whose repository Git cannot read is unverified, and says why', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const broken = temp.checkout('broken', 'main');
  const port = await temp.serve(broken);
  writeFileSync(join(broken, '.git', 'config'), '[broken\n');
  const result = checkPort(port, { cwd: app });
  assert.equal(result.status, 'unknown');
  assert.equal(result.listeners[0].worktree, null);
  assert.equal(result.listeners[0].reason, 'git-failed');
  const shown = run(['check', port], app);
  assert.equal(shown.status, 2);
  assert.match(shown.stderr, /Git could not read its repository/);
});

test('reports errors without forwarding arbitrary stderr', t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const result = run(['check', '3000', '--json'], temp.root);
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stdout).status, 'error');
  assert.equal(result.stderr, '');
  const missing = run(['check', '3000'], temp.root, { PATH: temp.root });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Git/);
  for (const directory of [cli, join(temp.root, 'none')]) {
    const unreadable = run(['check', '3000', '-C', directory], temp.root);
    assert.equal(unreadable.status, 2);
    assert.match(unreadable.stderr, /Could not read the directory/);
    assert.ok(!unreadable.stderr.includes(directory));
  }
});

test('matches a nested server through a symlink and ignores Git hook overrides', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('my app', 'main');
  const sub = join(app, 'web');
  mkdirSync(sub);
  const alias = join(temp.root, 'link');
  symlinkSync(app, alias, 'dir');
  const port = await temp.serve(sub);
  const result = assertWorktree(port, { cwd: alias });
  assert.equal(result.expected.root, realpathSync(app));
  assert.equal(result.status, 'match');
  const [listener] = result.listeners;
  assert.deepEqual(listener.worktree, result.expected);
  assert.equal(listener.pid, temp.pids()[0]);
  // The name is whatever the system reports: node on macOS, and the name of
  // the main thread on Linux.
  assert.equal(typeof listener.command, 'string');
  assert.ok(listener.command.length > 0);
  assert.deepEqual(listener.addresses, ['127.0.0.1']);
  assert.equal(listener.cwd, realpathSync(sub));
  assert.equal(listener.reason, null);
  const other = temp.checkout('other', 'main');
  const match = run(['check', port, '-C', alias, '--json'], other, {
    ...process.env, GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other,
  });
  assert.equal(match.status, 0, match.stderr || match.stdout);
  assert.deepEqual(JSON.parse(match.stdout), result);
  const mismatch = run(['check', port], other, {
    ...process.env, GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other,
  });
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /wrong worktree/);
  assert.equal(mismatch.stdout, '');
  assert.throws(() => assertWorktree(port, { cwd: other }), /wrong worktree/);
});

test('missing and non-Git listeners never pass', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const free = server.address().port;
  await new Promise(resolve => server.close(resolve));
  assert.deepEqual(checkPort(free, { cwd: app }).listeners, []);
  assert.equal(checkPort(free, { cwd: app }).status, 'missing');
  const port = await temp.serve(temp.root);
  const unknown = checkPort(port, { cwd: app });
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.listeners[0].worktree, null);
  assert.equal(unknown.listeners[0].reason, 'not-git');
  assert.equal(unknown.listeners[0].cwd, realpathSync(temp.root));
  const shown = run(['check', port], app).stderr;
  assert.match(shown, /not in a Git working tree/);
  assert.ok(!shown.includes(realpathSync(temp.root)), 'plain output names directories, not full paths');
  const unverified = run(['check', port, '-q'], app);
  assert.equal(unverified.status, 2);
  assert.equal(unverified.stdout + unverified.stderr, '');
});

test('pick prints only the unique port and never guesses when ambiguous', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('shop', 'feature');
  const other = temp.checkout('shop-2', 'main');
  const a = await temp.serve(app);
  const b = await temp.serve(other);
  const c = await temp.serve(app);
  const d = await temp.serve(temp.root);
  const single = run(['pick', b, a, a], app);
  assert.equal(single.status, 0, single.stderr);
  assert.equal(single.stdout, a + '\n');
  assert.equal(single.stderr, '');
  for (const [candidate, reason] of [[c, 'ambiguous'], [d, 'unknown']]) {
    const result = run(['pick', a, candidate, '--json'], app);
    assert.equal(result.status, 2);
    assert.equal(JSON.parse(result.stdout).status, reason);
    assert.equal(JSON.parse(result.stdout).selected, null);
  }
  assert.equal(run(['pick', b], app).status, 1);
  const none = run(['pick', b, d], app);
  assert.equal(none.status, 2);
  assert.equal(none.stdout, '');
  assert.match(none.stderr, /Cannot rule out an unverified listener/);
  assert.match(run(['pick', a, c], app).stderr, /More than one port matches/);
});
