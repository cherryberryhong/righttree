#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { checkPorts, describe } from '../src/index.js';
import { jsonLine, printable } from '../src/text.js';

const EXIT = { ok: 0, mismatch: 1, unavailable: 2, usage: 64 };
const MAX_PORTS = 8;
const MAX_PORT = 65535;
const MAX_WAIT_SECONDS = 600;
const POLL_MS = 250;
const BUSY = 'RIGHTTREE_BUSY';

const HELP = `RightTree · Verify the Git worktree behind a local dev server

  righttree check PORT [--cwd DIR] [--wait SECONDS] [--json | --quiet]
  righttree pick PORT... [--cwd DIR] [--wait SECONDS] [--json]

  check   Pass only when every localhost listener on PORT belongs here.
  pick    Print the one matching port among up to ${MAX_PORTS} explicit candidates.

  -C, --cwd DIR       Compare against the worktree containing DIR.
  -w, --wait SECONDS  Keep checking for up to SECONDS (0 to ${MAX_WAIT_SECONDS}) while nothing
                      is listening yet, as with a server that is still starting.
                      pick waits while one port is still free and no port
                      matches or has an unverified listener.
  -j, --json          Print one JSON line with absolute paths and process IDs.
  -q, --quiet         Suppress check diagnostics. Use the exit code.
  -v, --version       Print the version.
  -h, --help          Show this help.

  Exit 0 match, 1 different tree, 2 unavailable or ambiguous, 64 bad usage.

  righttree check 3000 --wait 30 && npx playwright test
  righttree pick 3000 3001 5173`;

const OPTIONS = {
  cwd: { type: 'string', short: 'C', multiple: true },
  wait: { type: 'string', short: 'w', multiple: true },
  json: { type: 'boolean', short: 'j' },
  quiet: { type: 'boolean', short: 'q' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
};

const print = (stream, text) => stream.write(`${text}\n`);
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const exitFor = status => {
  if (status === 'match') return EXIT.ok;
  return status === 'mismatch' ? EXIT.mismatch : EXIT.unavailable;
};

// Returns { usage } for a bad command line, { info } for help or version, or
// the request to run. Nothing is checked before the whole line is valid.
function parse(args) {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: OPTIONS });
  } catch {
    return { usage: 'Invalid option or missing value.' };
  }
  const { values: flags, positionals } = parsed;
  const [command, ...candidates] = positionals;
  if (flags.help || flags.version) {
    const alone = positionals.length === 0 && Object.keys(flags).length === 1;
    return alone ? { info: flags.help ? 'help' : 'version' } : { usage: 'Use --help or --version on its own.' };
  }
  if (!['pick', 'check'].includes(command)) return { usage: 'Expected check or pick.', help: !args.length };
  if (flags.quiet && (flags.json || command === 'pick')) return { usage: 'Use --quiet with check only, without --json.' };
  if (flags.cwd?.length > 1 || flags.wait?.length > 1) return { usage: 'Use --cwd and --wait once each.' };
  const [cwd] = flags.cwd ?? [];
  const [wait = '0'] = flags.wait ?? [];
  if (cwd === '' || /^file:\/\//i.test(cwd)) return { usage: 'Use --cwd with a directory path.' };
  if (!/^(0|[1-9]\d{0,2})$/.test(wait) || Number(wait) > MAX_WAIT_SECONDS) {
    return { usage: `Use --wait with whole seconds from 0 to ${MAX_WAIT_SECONDS}.` };
  }
  if (command === 'check' && candidates.length !== 1) return { usage: 'check needs one port.' };
  if (!candidates.length || candidates.length > MAX_PORTS) return { usage: `Supply 1 to ${MAX_PORTS} ports.` };
  if (candidates.some(value => !/^[1-9]\d{0,4}$/.test(value) || Number(value) > MAX_PORT)) {
    return { usage: `Use decimal TCP ports from 1 to ${MAX_PORT}.` };
  }
  const ports = [...new Set(candidates.map(Number))];
  return { command, cwd, ports, waitSeconds: Number(wait), json: Boolean(flags.json), quiet: Boolean(flags.quiet) };
}

function choose(results) {
  const matches = results.filter(result => result.status === 'match');
  const unknown = results.some(result => result.status === 'unknown');
  const selected = matches.length === 1 && !unknown ? matches[0].port : null;
  if (unknown) return { status: 'unknown', selected, matches: matches.length };
  if (matches.length) return { status: selected ? 'match' : 'ambiguous', selected, matches: matches.length };
  const elsewhere = results.every(result => result.status === 'mismatch');
  return { status: elsewhere ? 'mismatch' : 'missing', selected, matches: 0 };
}

// Checks every port. With --wait, checks again while the only answer is that
// nothing is listening yet, or that the listeners changed during a check.
function settle({ ports, cwd, waitSeconds }, isPending, announce) {
  const deadline = performance.now() + waitSeconds * 1000;
  for (let waited = false; ; waited = true) {
    const last = performance.now() >= deadline;
    let results = null;
    try {
      results = checkPorts(ports, { cwd });
    } catch (error) {
      if (last || error?.code !== BUSY) throw error;
    }
    if (last || (results && !isPending(results))) return results;
    if (!waited) announce();
    sleep(Math.max(1, Math.min(POLL_MS, deadline - performance.now())));
  }
}

function printCheck(result) {
  const passed = result.status === 'match';
  const stream = passed ? process.stdout : process.stderr;
  const color = stream.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
  const mark = passed ? '✓' : '✗';
  const prefix = color ? `\x1b[${passed ? 32 : 31}m${mark}\x1b[0m` : mark;
  print(stream, `${prefix} ${describe(result)}`);
}

function reportCheck(result, { json, quiet }) {
  if (json) print(process.stdout, jsonLine(result));
  else if (!quiet) printCheck(result);
  return exitFor(result.status);
}

function reportPick(results, { json }) {
  const { status, selected, matches } = choose(results);
  if (json) {
    print(process.stdout, jsonLine({ status, selected, results }));
  } else if (selected) {
    print(process.stdout, String(selected));
  } else {
    for (const result of results) print(process.stderr, describe(result));
    const unverified = 'Cannot rule out an unverified listener.';
    const none = matches ? 'More than one port matches. Choose one with check.' : 'No matching port.';
    print(process.stderr, status === 'unknown' ? unverified : none);
  }
  return exitFor(status);
}

function run(request) {
  const { command, json, quiet, waitSeconds } = request;
  const isPending = command === 'check'
    ? ([result]) => result.status === 'missing'
    : results => choose(results).status === 'missing';
  const announce = () => {
    if (!json && !quiet) print(process.stderr, `righttree  Waiting up to ${waitSeconds}s for a listener.`);
  };
  let results;
  try {
    results = settle(request, isPending, announce);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected error.';
    if (json) print(process.stdout, jsonLine({ status: 'error', message }));
    else if (!quiet) print(process.stderr, `righttree  ${printable(message)}`);
    return EXIT.unavailable;
  }
  return command === 'check' ? reportCheck(results[0], request) : reportPick(results, request);
}

function main(args) {
  const request = parse(args);
  // The answer of pick and of --json travels on stdout. If it cannot be
  // written, the caller would read nothing next to an exit code of 0.
  process.stdout.on('error', () => {
    if (request.json || request.command === 'pick') process.exitCode = EXIT.unavailable;
  });
  // Diagnostics are best effort. The exit code still carries the answer.
  process.stderr.on('error', () => {});
  if (request.usage) {
    print(process.stderr, request.help ? HELP : `righttree  ${request.usage}\nRun righttree --help for usage.`);
    return EXIT.usage;
  }
  if (request.info === 'help') {
    print(process.stdout, HELP);
    return EXIT.ok;
  }
  if (request.info === 'version') {
    print(process.stdout, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
    return EXIT.ok;
  }
  return run(request);
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch {
  process.stderr.write('righttree  Unexpected internal error.\n');
  process.exitCode = EXIT.unavailable;
}
