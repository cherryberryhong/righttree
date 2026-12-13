import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sandbox } from './fixture.mjs';

const cli = fileURLToPath(new URL('../bin/righttree.js', import.meta.url));
const temp = sandbox();
try {
  const main = temp.checkout('shop', 'main');
  const cart = temp.checkout('shop-cart', 'fix/cart');
  const oldPort = await temp.serve(main);
  const newPort = await temp.serve(cart);
  console.log('Two temporary Git directories. Same response. Working in fix/cart.');
  for (const port of [oldPort, newPort]) {
    const response = await fetch(`http://127.0.0.1:${port}/`, { redirect: 'error' });
    console.log(`  :${port}  HTTP ${response.status}  ${await response.text()}`);
  }
  for (const [expected, ...args] of [
    [1, 'check', oldPort],
    [0, 'check', newPort],
    [0, 'pick', oldPort, newPort],
  ]) {
    console.log(`\n$ righttree ${args.join(' ')}`);
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: cart, stdio: 'inherit' });
    assert.equal(result.status, expected, 'Unexpected RightTree exit code');
  }
} finally {
  await temp.close();
}
