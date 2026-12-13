import { assertWorktree } from 'righttree';
import { port } from './endpoint.mjs';

export default function check({ rootDir }) {
  assertWorktree(port, { cwd: rootDir });
}
