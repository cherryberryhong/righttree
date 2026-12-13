<p align="center">
  <img src="docs/demo.svg" width="100%" alt="RightTree — running righttree pick 3000 3001 from fix/cart prints 3001. Port 3000 belongs to main.">
</p>

<p align="center">
  <a href="README.ko.md"><strong>한국어</strong></a> &nbsp;·&nbsp;
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="#playwright">Playwright</a> &nbsp;·&nbsp;
  <a href="#cli-and-api">CLI &amp; API</a>
</p>

Your cart tests pass on `localhost:3000`. Then you notice your `fix/cart` server started on `3001`. Port `3000` is still serving `main`. Both return `200 OK`.

**RightTree** checks which Git worktree the server is running in. Use `check` to stop the test run if the port belongs to another checkout, or `pick` to find the one that matches.

## Quick start

```sh
git clone https://github.com/cherryberryhong/righttree.git
cd righttree
npm run demo
```

The demo starts two local servers in separate Git checkouts. Both reply `ready`. Watch `check` reject the first and `pick` print the second server’s port. Port numbers may differ from the example. The demo cleans up both servers and directories when it finishes.

**Requirements** · macOS or Linux, Node.js 20+, Git 2.28+ and `lsof`. No install or build step for the demo.

<details>
<summary>Homebrew Node on macOS and BusyBox on Alpine</summary>

On macOS 27.2, Homebrew’s Node can get an empty socket table from `netstat`. If every check exits with code 2 for this reason, try Node from [nodejs.org](https://nodejs.org/).

On Alpine, install the `lsof` package. The BusyBox applet of the same name doesn’t print the fields RightTree needs.

</details>

## Check a port before running tests

In your **app directory**, replace `/path/to/righttree` with the absolute path to the clone above.

```sh
npm install -D /path/to/righttree
./node_modules/.bin/righttree check 3000 && npx playwright test
```

Use `./node_modules/.bin/righttree` to run the local copy. Avoid bare `npx righttree`. It may fetch an unrelated package with the same name.

<details>
<summary>How <code>npx --no-install</code> finds the binary</summary>

`npx --no-install righttree check 3000` won’t download anything new. If the local copy is missing, npx can still run a binary from a parent directory’s `node_modules/.bin`, the global npm directory, or its own cache.

</details>

In an npm script, you can use `"pretest": "righttree check 3000"`. To skip installation entirely, run the file directly from your app directory.

```sh
node /path/to/righttree/bin/righttree.js check 3000
```

If the server is still starting, `--wait` retries while the port is empty. It stops as soon as it gets an answer.

```sh
./node_modules/.bin/righttree check 3000 --wait 30 && npx playwright test
```

### Pick a port

If your dev server switches ports, pass the candidates to `pick`. On success it writes just the port number to stdout.

```sh
port=$(./node_modules/.bin/righttree pick 3000 3001 5173) || exit 1
printf 'http://localhost:%s\n' "$port"
```

`pick` accepts up to eight explicit ports. A missing listener is skipped. Multiple matches or an unverified listener stop selection. RightTree cannot distinguish two different apps in the same checkout.

## Playwright

[Playwright can reuse an existing server](https://playwright.dev/docs/test-webserver). In that case its startup command never runs. Keep `webServer` at the top level and call RightTree from [global setup](https://playwright.dev/docs/test-global-setup-teardown) after the server is ready.

```js
// check-server.mjs
import { assertWorktree } from 'righttree';

export default function setup({ rootDir }) {
  assertWorktree(3000, { cwd: rootDir });
}
```

Set `globalSetup: './check-server.mjs'` in your Playwright config. Use the same port as the direct local server. The [runnable example](examples/playwright/) demonstrates a false pass with an HTTP request test, without installing a browser.

## CLI and API

| Command | Result |
| --- | --- |
| `righttree check 3000` | Compare every owner of this local TCP port with the current tree. |
| `righttree check 3000 -C ./app -q` | Compare against the tree containing `./app` and use only the exit code. |
| `righttree check 3000 --wait 30` | Keep checking for up to 30 seconds (600 at most) while nothing is listening. |
| `righttree pick 3000 3001 --wait 30` | Keep checking while no port matches, none has an unverified listener and at least one has no listener yet. |
| `righttree pick 3000 3001` | Print one unambiguous match, otherwise fail. |
| `righttree check 3000 --json` | Print one line of JSON. Also supported by `pick`. |

| Exit | Meaning |
| --- | --- |
| `0` | The worktree matches. |
| `1` | The server belongs to another worktree. For `pick`, every candidate mismatched. |
| `2` | Missing, unknown or ambiguous result, a tool error, or a failure to write `pick` or `--json` output. |
| `64` | Invalid usage, including `righttree` without a command. |

Run `righttree --help` for the full syntax.

### JavaScript

```js
import { checkPort } from 'righttree';

const result = checkPort(3000);
console.log(result.status); // match | mismatch | missing | unknown
```

These functions are synchronous. Call them at startup, outside your request handlers.

- `checkPort(3000)` returns a result. It throws on invalid arguments or inspection errors.
- `assertWorktree(3000)` also throws on any non-match.
- `checkPorts([3000, 3001])` returns one result per port and asks Git for the expected tree once.

Pass options as a plain object. The only option is `cwd`, a path or a `file:` URL. A misspelled key or a bare URL in place of `{ cwd }` raises a `TypeError`, so RightTree won’t silently check the current directory.

If the error code is `RIGHTTREE_BUSY`, the listeners changed during the check or `lsof` timed out. Retrying may help.

<details>
<summary><strong>JSON output and listener diagnostics</strong></summary>

```json
{
  "port": 3000,
  "status": "unknown",
  "expected": { "root": "/work/shop-cart", "branch": "fix/cart" },
  "listeners": [
    { "pid": 4242, "command": "node", "addresses": ["::1"], "cwd": "/work/shop-cart/web",
      "worktree": { "root": "/work/shop-cart", "branch": "fix/cart" }, "reason": null },
    { "pid": null, "command": null, "addresses": ["127.0.0.1"], "cwd": null,
      "worktree": null, "reason": "hidden" }
  ]
}
```

The output is one line. `addresses` holds `127.0.0.1`, `::1`, or `*` for a wildcard bind. `reason` is `null` for a listener that was tied to a working tree. Otherwise it says why not:

| `reason` | Meaning |
| --- | --- |
| `hidden` | A socket is listening, and its owner is a process you cannot inspect. `pid` is `null`. |
| `cwd-hidden` | The process is visible. Its working directory is not. |
| `cwd-unresolved` | The directory `lsof` reported could not be confirmed on disk. |
| `not-git` | The directory is not inside a Git working tree. |
| `git-failed` | Git could not read the repository there. |

`command` is the name the system reports. It is `node` on macOS. On Linux it is the name of the main thread, which recent Node.js versions set to `MainThread`.

`righttree pick --json` prints `{"status": ..., "selected": ..., "results": [...]}`. `results` holds one object of the shape above per port, `selected` is the chosen port or `null`, and `status` can also be `ambiguous` when more than one port matches.

Control characters and direction marks in paths and names are written as `\u` escapes, so the line is safe to print and still parses to the real values. An error is `{"status":"error","message":"..."}`.

</details>

## What a match means

RightTree compares the Git root of your directory with the Git root of each process listening on the port. Two clones on the same branch count as different worktrees.

<details>
<summary>How RightTree checks a listener</summary>

1. Git resolves the expected checkout to its physical root. Symlinks and nested directories work. A directory counts only when Git says it is inside the working tree, it lies under that root on disk, and Git finds the same repository from there as from the root. A stray directory or a nested repository that points at another tree through `core.worktree` does not count.
2. `lsof` looks up TCP listeners on the supplied port, including IPv4 and IPv6 loopback and wildcard bindings. RightTree compares each process’s current directory with its device and inode, then checks the set of listeners again.
3. The kernel’s socket table (`/usr/sbin/netstat` on macOS, `/proc/net/tcp` on Linux) is compared with what `lsof` showed. A listening socket without a visible owner, such as a server started with `sudo`, by another account or by a container runtime, is reported as a hidden listener. The result is then `unknown`, never `missing` or a pass.
4. Every visible owner must resolve to the expected Git root. Branch names are display labels only.

</details>

A match doesn’t tell you which route you hit, whether the build is fresh or whether the server is ready. Use a direct dev server and a separate health check. Never use RightTree to make authorization decisions.

<details>
<summary>Limits with proxies, containers, submodules and hidden listeners</summary>


- A process can change directories or restart after inspection.
- RightTree looks at the process that holds the listening socket, and at the directory that process is in now. A process manager, a cluster primary, a proxy or a tunnel holds the socket for something else. A server started by path from another directory, as with `node ../other/server.js`, reports the directory it was started from. `npm --prefix DIR run dev` changes into `DIR` first, so `DIR` is what gets compared.
- Roots are compared as paths. The same tree reached through a second mount point, such as a Linux bind mount, counts as a different tree.
- A submodule is its own working tree. A server inside a submodule does not match the project that contains it, and the reverse. The same goes for a clone nested in another clone. If your project is not a repository but sits inside one, the surrounding repository is what gets compared.
- Hidden listeners are found by counting sockets per loopback address, not the processes that hold them. A process you cannot inspect that holds the same listening socket as a visible process adds no socket and goes unnoticed, for example a service manager that keeps the socket it handed to your server. On Linux the count covers the network namespace RightTree runs in.
- Recent macOS (seen on 27.2) hands `netstat` an empty socket table when the program that runs it has an ad-hoc code signature, as Node from Homebrew has, or was started by such a program. A hidden listener cannot be ruled out then, so every check exits 2 and says so. The Node from nodejs.org is not affected.
- An IPv6-only socket can match even when your client requires IPv4.

</details>

### Privacy

The CLI and library run local `git` and `lsof` commands, read the local socket table, and make no HTTP requests. They do not stop processes or change ports.

Output can contain branch names, directory names, command names and PIDs. JSON and ambiguous labels reveal absolute paths. **Redact diagnostics before sharing.**

<details>
<summary>How RightTree finds Git and lsof</summary>

`git` and `lsof` are looked up in the absolute directories of `PATH`, skipping any `node_modules/.bin` however the entry is spelled or linked, and get a reduced environment. That is where npm, pnpm and Yarn 1 put the commands of your dependencies. Yarn 2 and later put them in a temporary folder under another name, which is searched like any other directory. There, a direct dependency that declares a command named `git` or `lsof` runs in its place. On macOS, `/usr/sbin/lsof` is used when `PATH` has no `lsof` that can be started. Git also receives `HOME` and `XDG_CONFIG_HOME` so that your own Git settings such as `safe.directory` apply, and `SUDO_UID` when you run under `sudo`.

</details>

## Development

```sh
npm test
npm run demo
```

There are no npm runtime dependencies or install scripts. Only the optional Playwright example requires a separate dependency. See [contributing](CONTRIBUTING.md) for the test matrix and [MIT](LICENSE) for the license.
