# Guard a reused Playwright server

Run from the root of a Git checkout of RightTree. The example uses Playwright’s
[request fixture](https://playwright.dev/docs/api-testing) and needs no browser download.
The package imports itself by name.

```sh
npm install --no-save --package-lock=false @playwright/test
npx playwright test --config examples/playwright/playwright.config.mjs
```

With port 43127 free, Playwright starts the local server and the test passes.
To try a different port, edit `endpoint.mjs`.

## Reproduce a false pass

In a second terminal, start the same server from another Git checkout.
Replace both paths below with absolute paths on your machine.

```sh
cd /path/to/another-checkout
node /path/to/righttree/examples/playwright/server.mjs
```

Run the test command again from the original checkout. Both copies return
`ready`, so the assertion alone would pass. RightTree should stop the run in
global setup. Stop the second server with Ctrl+C.

## Use in your project

Keep [webServer](https://playwright.dev/docs/test-webserver) at the top level.
Copy `check.mjs` and `endpoint.mjs` alongside your config, set the port, and
register `globalSetup: './check.mjs'`. If you already have
[global setup](https://playwright.dev/docs/test-global-setup-teardown), call
`assertWorktree` at the start of that function.

Playwright checks the URL for readiness before global setup. When it reuses
a server it skips the start command, so a check inside that command would
never run. The guard runs before tests, after Playwright’s readiness request.
