import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toolEnvironment } from '../src/environment.js';

const EXIT_GRACE_MS = 2000;
const IDENTITY = ['-c', 'user.name=RightTree', '-c', 'user.email=righttree@example.invalid', '-c', 'commit.gpgSign=false'];

export function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'righttree-'));
  const servers = new Map();
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'init.templateDir=', ...args], {
    cwd, env: toolEnvironment(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    root,
    git,
    checkout(name, branch) {
      const path = join(root, name);
      mkdirSync(path, { recursive: true });
      git(path, 'init', '-q', '-b', branch);
      return path;
    },
    // An empty commit gives the checkout a HEAD. Linked worktrees and a
    // detached HEAD need one.
    commit(path) {
      git(path, ...IDENTITY, 'commit', '-q', '--allow-empty', '-m', 'fixture');
    },
    async serve(cwd, { host = '127.0.0.1', port = 0 } = {}) {
      const child = fork(new URL('./server.mjs', import.meta.url), [host, String(port)], {
        cwd,
        env: toolEnvironment(),
        execArgv: [],
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      });
      const bound = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', () => reject(new Error('Could not start the loopback fixture.')));
        child.once('message', resolve);
      });
      servers.set(child.pid, child);
      return bound;
    },
    // Process IDs of the fixture servers, in start order.
    pids() {
      return [...servers.keys()];
    },
    async close() {
      await Promise.all([...servers.values()].map(async child => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = once(child, 'exit');
        if (child.connected) child.disconnect();
        const timer = setTimeout(() => child.kill('SIGKILL'), EXIT_GRACE_MS);
        await exited;
        clearTimeout(timer);
      }));
      rmSync(root, { recursive: true, force: true });
    },
  };
}
