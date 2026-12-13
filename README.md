# RightTree

**Your tests passed. Which worktree did they hit?**

RightTree checks the Git working directory behind a localhost port before you run tests. It can also pick the right server from a short list of ports you give it.

[한국어](README.ko.md) · [Playwright example](examples/playwright/) · [How to contribute](CONTRIBUTING.md)

![Both servers reply 200. RightTree rejects main and selects the server in fix/cart.](docs/demo.svg)

## Try it in 15 seconds

From this repository on macOS or Linux, with Node.js 20+, Git 2.28+ and `lsof` on PATH. Alpine images need the `lsof` package, since the BusyBox applet of that name does not print what RightTree reads.

```sh
npm run demo
```

No install or build step. The demo creates two temporary Git directories, starts two loopback HTTP servers and checks them with the real CLI. Both return the same body. Only one runs in the expected checkout. The demo shuts the servers down and removes the directories when it finishes.

## Guard an existing server

From your **app** directory, install a local copy of the package as a dev dependency. Replace the path with the absolute path to this checkout.

```sh
npm install -D /path/to/righttree
./node_modules/.bin/righttree check 3000 && npx playwright test
```

Inside an npm script the name alone is enough, for example `"pretest": "righttree check 3000"`.

Do not run it as a bare `npx righttree`. If the local install is missing, npx offers to download whatever package holds that name on the public registry, which need not be this project. `npx --no-install righttree check 3000` downloads nothing new, but it is not limited to this project either: without a local install, npx runs a `righttree` it finds in a parent directory's `node_modules/.bin`, in the global npm directory, or in its own cache from an earlier download. Only the path `./node_modules/.bin/righttree` always means the local copy.

Or run the file directly from your app without installing it:

```sh
node /path/to/righttree/bin/righttree.js check 3000
```

If the server is still starting, let RightTree wait for it. `--wait` keeps checking while nothing is listening yet, and stops as soon as there is an answer.

```sh
./node_modules/.bin/righttree check 3000 --wait 30 && npx playwright test
```

If a dev server falls back to another port, supply the possible ports yourself. A successful `pick` writes only the matching number to stdout.

```sh
port=$(./node_modules/.bin/righttree pick 3000 3001 5173) || exit 1
printf 'http://localhost:%s\n' "$port"
```

`pick` accepts up to eight explicit ports. A missing listener is skipped. Multiple matches or an unverified listener stop selection. RightTree cannot distinguish two different apps in the same checkout.

## When Playwright starts the server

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

Exit codes are **0** for a match, **1** for a different tree (all candidates for `pick`), **2** for missing, ambiguous, unknown or tool errors, and **64** for invalid usage, which includes running `righttree` with no command. If the answer of `pick` or `--json` cannot be written to stdout, the exit code is 2. Run `righttree --help` for the full syntax.

```js
import { checkPort } from 'righttree';

const result = checkPort(3000);
console.log(result.status); // match | mismatch | missing | unknown
```

Both functions are synchronous. `checkPort` throws on invalid arguments or inspection errors. `assertWorktree` also throws for every non-match. `cwd` takes a path or a `URL` object with the `file:` scheme, and it is the only option: any other name is a `TypeError`, so a misspelt `cwd` cannot fall back to the current directory unnoticed. The options must be a plain object for the same reason: a `URL` passed in place of `{ cwd }` is a `TypeError` too. `checkPorts([3000, 3001])` returns one result per port and asks Git for the expected tree once. An error with `code: 'RIGHTTREE_BUSY'` is transient. The listeners changed during the check or `lsof` timed out, so a second attempt may succeed. Use the functions at startup rather than inside a request handler.

### JSON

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

## What a match means

1. Git resolves the expected checkout to its physical root. Symlinks and nested directories work. Two clones on the same branch have different roots. A directory counts only when Git says it is inside the working tree, it lies under that root on disk, and Git finds the same repository from there as from the root. A stray directory or a nested repository that points at another tree through `core.worktree` does not count.
2. `lsof` looks up TCP listeners on the supplied port, including IPv4 and IPv6 loopback and wildcard bindings. RightTree compares each process’s current directory with its device and inode, then checks the set of listeners again.
3. The kernel’s socket table (`/usr/sbin/netstat` on macOS, `/proc/net/tcp` on Linux) is compared with what `lsof` showed. A listening socket without a visible owner, such as a server started with `sudo`, by another account or by a container runtime, is reported as a hidden listener. The result is then `unknown`, never `missing` or a pass.
4. Every visible owner must resolve to the expected Git root. Branch names are display labels only.

**Limits.**

- A process can change directories or restart after inspection.
- RightTree looks at the process that holds the listening socket, and at the directory that process is in now. A process manager, a cluster primary, a proxy or a tunnel holds the socket for something else. A server started by path from another directory, as with `node ../other/server.js`, reports the directory it was started from. `npm --prefix DIR run dev` changes into `DIR` first, so `DIR` is what gets compared.
- Roots are compared as paths. The same tree reached through a second mount point, such as a Linux bind mount, counts as a different tree.
- A submodule is its own working tree. A server inside a submodule does not match the project that contains it, and the reverse. The same goes for a clone nested in another clone. If your project is not a repository but sits inside one, the surrounding repository is what gets compared.
- Hidden listeners are found by counting sockets per loopback address, not the processes that hold them. A process you cannot inspect that holds the same listening socket as a visible process adds no socket and goes unnoticed, for example a service manager that keeps the socket it handed to your server. On Linux the count covers the network namespace RightTree runs in.
- Recent macOS (seen on 27.2) hands `netstat` an empty socket table when the program that runs it has an ad-hoc code signature, as Node from Homebrew has, or was started by such a program. A hidden listener cannot be ruled out then, so every check exits 2 and says so. The Node from nodejs.org is not affected.
- An IPv6-only socket can match even when your client requires IPv4.
- A match says nothing about the route, build freshness or HTTP readiness. Use a direct dev server and a separate health check.

This is a developer convenience, never an authorization check.

**Privacy.** The CLI and library run local `git` and `lsof` commands, read the local socket table, and make no HTTP requests. They do not stop processes or change ports. `git` and `lsof` are looked up in the absolute directories of `PATH`, skipping any `node_modules/.bin` however the entry is spelled or linked, and get a reduced environment. That is where npm, pnpm and Yarn 1 put the commands of your dependencies. Yarn 2 and later put them in a temporary folder under another name, which is searched like any other directory. There, a direct dependency that declares a command named `git` or `lsof` runs in its place. On macOS, `/usr/sbin/lsof` is used when `PATH` has no `lsof` that can be started. Git also receives `HOME` and `XDG_CONFIG_HOME` so that your own Git settings such as `safe.directory` apply, and `SUDO_UID` when you run under `sudo`. Output can contain branch names, directory names, command names and PIDs. JSON and ambiguous labels reveal absolute paths. Redact diagnostics before sharing.

## Development

```sh
npm test
npm run demo
```

There are no npm runtime dependencies or install scripts. Only the optional Playwright example requires a separate dependency. See [contributing](CONTRIBUTING.md) for the test matrix and [MIT](LICENSE) for the license.
