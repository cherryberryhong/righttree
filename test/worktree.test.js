import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { checkPort } from 'righttree';
import { sandbox } from '../examples/fixture.mjs';
import { worktreeAt } from '../src/worktree.js';

// A stand-in for Git that calls every directory part of the tree at root and
// answers the question about the repository as the script says. Returns the
// directory to put on PATH.
function gitStandIn(directory, root, repository) {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, 'git');
  writeFileSync(path, `#!/bin/sh
case "$*" in
  *--is-inside-work-tree*) printf 'true\\n%s\\n' '${root}' ;;
  *--absolute-git-dir*) ${repository} ;;
  *) printf 'refs/heads/main\\n' ;;
esac
`);
  chmodSync(path, 0o755);
  return directory;
}

test('a directory outside the root Git names is not part of that tree', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  // Git prints core.worktree as the top level even from a directory outside
  // it. Every submodule carries that setting, so a stale or copied submodule
  // directory names the tree of another directory.
  const stray = temp.checkout('stray', 'main');
  temp.git(stray, 'config', 'core.worktree', app);
  assert.equal(worktreeAt(stray), null);

  temp.git(app, 'config', 'core.worktree', app);
  const pointer = join(temp.root, 'pointer');
  mkdirSync(pointer);
  writeFileSync(join(pointer, '.git'), `gitdir: ${join(app, '.git')}\n`);
  assert.equal(worktreeAt(pointer), null);
  assert.deepEqual(worktreeAt(app), { root: realpathSync(app), branch: 'main' });

  const port = await temp.serve(stray);
  const result = checkPort(port, { cwd: app });
  assert.equal(result.status, 'unknown');
  assert.equal(result.listeners[0].worktree, null);
});

test('a top level that Git prints must hold the directory on disk', t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = realpathSync(temp.checkout('app', 'main'));
  // Next to the tree, under a name that begins with the name of the tree.
  const outside = `${app}-2`;
  mkdirSync(outside);
  const path = process.env.PATH;
  t.after(() => {
    process.env.PATH = path;
  });
  // Whatever Git says, what is on disk has the last word.
  process.env.PATH = gitStandIn(join(temp.root, 'bin'), app, `printf '%s/.git\\n' '${app}'`);
  assert.deepEqual(worktreeAt(app), { root: app, branch: 'main' });
  assert.equal(worktreeAt(outside), null);
});

test('a subdirectory counts only when Git names its repository, from there and from the root', t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = realpathSync(temp.checkout('app', 'main'));
  const web = join(app, 'web');
  mkdirSync(web);
  const path = process.env.PATH;
  t.after(() => {
    process.env.PATH = path;
  });
  const same = `printf '%s/.git\\n' '${app}'`;
  process.env.PATH = gitStandIn(join(temp.root, 'same'), app, same);
  assert.deepEqual(worktreeAt(web), { root: app, branch: 'main' });
  const answers = {
    'prints nothing': 'exit 0',
    'fails': 'exit 128',
    'fails after printing': `${same}; exit 1`,
    'fails in the directory only': `${same}; [ "$(pwd -P)" != '${web}' ]`,
    'fails at the root only': `${same}; [ "$(pwd -P)" != '${app}' ]`,
  };
  for (const [name, answer] of Object.entries(answers)) {
    process.env.PATH = gitStandIn(join(temp.root, name), app, answer);
    assert.deepEqual(worktreeAt(app), { root: app, branch: 'main' }, name);
    assert.equal(worktreeAt(web), null, name);
  }
});

test('linked worktrees are separate trees and a detached HEAD has no branch label', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const main = temp.checkout('main checkout', 'main');
  temp.commit(main);
  const linked = join(temp.root, 'linked');
  temp.git(main, 'worktree', 'add', '-q', '-b', 'feature', linked);
  assert.deepEqual(worktreeAt(linked), { root: realpathSync(linked), branch: 'feature' });
  assert.deepEqual(worktreeAt(main), { root: realpathSync(main), branch: 'main' });
  mkdirSync(join(linked, 'packages', 'web'), { recursive: true });
  assert.deepEqual(worktreeAt(join(linked, 'packages', 'web')), { root: realpathSync(linked), branch: 'feature' });

  const port = await temp.serve(linked);
  assert.equal(checkPort(port, { cwd: linked }).status, 'match');
  assert.equal(checkPort(port, { cwd: main }).status, 'mismatch');

  temp.git(linked, 'checkout', '-q', '--detach');
  assert.deepEqual(worktreeAt(linked), { root: realpathSync(linked), branch: null });
  assert.equal(checkPort(port, { cwd: linked }).status, 'match');
});

test('a repository nested in a tree cannot claim the outer tree as its own', async t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const root = realpathSync(app);
  mkdirSync(join(app, 'web', 'src'), { recursive: true });
  assert.deepEqual(worktreeAt(join(app, 'web', 'src')), { root, branch: 'main' });

  // A clone inside the tree is its own tree.
  const vendor = temp.checkout(join('app', 'vendor'), 'nested');
  assert.deepEqual(worktreeAt(vendor), { root: realpathSync(vendor), branch: 'nested' });
  const port = await temp.serve(vendor);
  assert.equal(checkPort(port, { cwd: app }).status, 'mismatch');

  // Naming the outer tree in its settings does not make it part of that repository.
  temp.git(vendor, 'config', 'core.worktree', root);
  assert.equal(worktreeAt(vendor), null);
  const pointer = join(app, 'inner');
  mkdirSync(pointer);
  writeFileSync(join(pointer, '.git'), `gitdir: ${join(vendor, '.git')}\n`);
  assert.equal(worktreeAt(pointer), null);
  const result = checkPort(port, { cwd: app });
  assert.equal(result.status, 'unknown');
  assert.equal(result.listeners[0].reason, 'not-git');
  assert.deepEqual(worktreeAt(app), { root, branch: 'main' });
});

test('a second name for the same directory is still inside the tree', { skip: process.platform !== 'darwin' }, t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const root = realpathSync(app);
  mkdirSync(join(app, 'web'));
  // macOS shows the data volume under this name too. It is not a symbolic
  // link, so resolving the path keeps it.
  const alias = join('/System/Volumes/Data', root);
  if (!existsSync(alias) || realpathSync.native(alias) === root) {
    t.skip('This system has no second name for the temporary directory.');
    return;
  }
  assert.deepEqual(worktreeAt(alias), { root, branch: 'main' });
  assert.deepEqual(worktreeAt(join(alias, 'web')), { root, branch: 'main' });
  // Another directory reached through that name is still not part of the tree.
  const stray = temp.checkout('stray', 'main');
  temp.git(stray, 'config', 'core.worktree', root);
  assert.equal(worktreeAt(join('/System/Volumes/Data', realpathSync(stray))), null);
});

test('a tree whose root holds no .git entry is not accepted through a second name',
  { skip: process.platform !== 'darwin' }, t => {
    const temp = sandbox();
    t.after(() => temp.close());
    // The repository lies one level up and names a subdirectory as its tree.
    const base = realpathSync(temp.root);
    temp.git(base, 'init', '-q', '-b', 'main');
    const tree = join(base, 'tree');
    mkdirSync(join(tree, 'web'), { recursive: true });
    temp.git(base, 'config', 'core.worktree', tree);
    assert.equal(existsSync(join(tree, '.git')), false);
    assert.deepEqual(worktreeAt(join(tree, 'web')), { root: tree, branch: 'main' });
    const alias = join('/System/Volumes/Data', tree);
    if (!existsSync(alias) || realpathSync.native(alias) === tree) {
      t.skip('This system has no second name for the temporary directory.');
      return;
    }
    // Under the second name the text does not show that the directory is in
    // the tree, and there is no .git entry to confirm it on disk.
    assert.equal(worktreeAt(join(alias, 'web')), null);
  });

test('Git internals, bare repositories and plain directories are not worktrees', t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  const bare = join(temp.root, 'bare.git');
  mkdirSync(bare);
  temp.git(bare, 'init', '-q', '--bare');
  for (const directory of [join(app, '.git'), join(app, '.git', 'refs'), bare, temp.root]) {
    assert.equal(worktreeAt(directory), null, directory);
  }
  assert.throws(() => worktreeAt(join(temp.root, 'missing')), /directory/);
});

test('a repository config that names the home directory still resolves', t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  temp.git(app, 'config', 'include.path', '~/righttree-missing.inc');
  const home = process.env.HOME;
  t.after(() => {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
  });
  process.env.HOME = temp.root;
  assert.deepEqual(worktreeAt(app), { root: realpathSync(app), branch: 'main' });
});

test('a repository Git cannot read is an error, not a missing tree', t => {
  const temp = sandbox();
  t.after(() => temp.close());
  const app = temp.checkout('app', 'main');
  writeFileSync(join(app, '.git', 'config'), '[broken\n');
  assert.throws(() => worktreeAt(app), /Git could not read/);
});
