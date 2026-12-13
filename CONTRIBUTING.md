# Contributing to RightTree

A useful bug report tells us which directory owned the socket and which one you expected. Please include your OS, Node, Git and lsof versions, a minimal reproduction and the exit code. `righttree check PORT --json` prints the reason each listener could not be verified. Replace private paths, branch names, PIDs and project names with placeholders. Never post secrets or private logs.

## Local checks

Use Node 20+, Git 2.28+ and lsof on macOS or Linux. Run `npm test` and `npm run demo` from the checkout. No npm install is needed. Tests bind ephemeral loopback ports, use disposable Git directories and check the CLI as a child process. The optional [Playwright example](examples/playwright/) has separate setup instructions.

On macOS, run the suite with the Node from nodejs.org, from a terminal and shell that are not ad-hoc signed. Recent macOS (seen on 27.2) hands `netstat` an empty socket table under a Node with an ad-hoc code signature, such as the one from Homebrew, and every test that starts a server then fails.

`node --test --experimental-test-coverage test/*.test.js` prints a coverage table.

The CI matrix covers Node 20 and 24 on macOS and Ubuntu. Please add regression coverage for platform-specific output using synthetic input: NUL-delimited records for lsof, and text tables for `netstat` and `/proc/net/tcp`. Build those records the way the tool writes them. A process set holds `p` and `c`, a file set holds `f` and the fields that belong to that file, and device numbers are hexadecimal. The `d` field of a socket is a kernel address on macOS (`0x...`) and the socket number on Linux. lsof before 4.99.7 prints a descriptor from 10000 up as `*` and its last three digits, and later versions print the number in full. Both forms are accepted. Verify that an uncertain result cannot silently pass.

The Linux paths have unit tests with synthetic input only. If you change them, run the suite on Linux as well.

## Design constraints

- Inspect only an explicit local TCP port. Never scan for other servers, stop them or start a proxy.
- Compare canonical Git roots and keep branch names informational.
- A listener that cannot be tied to a working tree makes the result unknown. That includes a socket whose owner is not visible.
- Run `git` and `lsof` with the reduced environment from `src/environment.js`. Do not pass the caller's Git variables through.
- A listening socket counts as owned only when something names the socket itself. A descriptor that cannot be tied to a socket accounts for none.
- Text that comes from Git, lsof or the file system goes through `printable` or `jsonLine` in `src/text.js` before it is written.
- Keep successful `pick` output usable in shell substitutions. Preserve CLI exit codes.
- Keep the CLI installable from a local checkout with no runtime npm packages or lifecycle scripts.
- Write invisible and direction-changing characters in source files as `\u{...}` escapes, never as the characters themselves.

Before reporting a potential security issue, check whether private vulnerability reporting is available on the repository’s Security tab. Keep sensitive details out of public issues.
