import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, rmdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { directories, inspectPort, listenerPids, listeningSockets } from '../src/listeners.js';
import { socketId, unattributed } from '../src/sockets.js';

const record = (...fields) => fields.join('\0') + '\0\n';
const processRecord = pid => record('p' + pid);
const socket = address => record('f12', 'n' + address + ':3000');
// lsof writes the device number of a file as 0x and hexadecimal digits.
const device = dev => 'D0x' + dev.toString(16);
const UNRESOLVED = { path: null, reason: 'cwd-unresolved' };
const HIDDEN = { path: null, reason: 'cwd-hidden' };

test('keeps loopback and wildcard sockets, excluding unrelated interfaces', () => {
  const local = ['*', '127.0.0.1', '0.0.0.0', '[::1]', '[::]', '::1',
    '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::ffff:0:0]', '[0:0:0:0:0:0:0:1]'];
  const other = ['192.0.2.1', '127.0.0.2', '[2001:db8::1]', '[::ffff:192.0.2.1]', '[fe80::1%en0]'];
  const output = [...local, ...other].map((host, i) => processRecord(i + 1) + socket(host)).join('');
  assert.deepEqual(listenerPids(output, 3000), local.map((_, i) => i + 1));
});

test('returns each process once, in numeric order, including shared listeners', () => {
  const output = processRecord(20) + socket('*') + record('f13', 'n[::1]:3000') +
    processRecord(3) + record('f6', 'n127.0.0.1:3000 (LISTEN)');
  assert.deepEqual(listenerPids(output, 3000), [3, 20]);
  assert.deepEqual(listenerPids('', 3000), []);
});

test('reads the records lsof writes for the fields it is asked for', () => {
  const output = record('p4242', 'cnode') +
    record('f23', 'd0xa1b2c3d4e5f60718', 'n127.0.0.1:3000') +
    record('f24', 'd0xa1b2c3d4e5f60999', 'n[::1]:3000') +
    record('p77', 'cpython3.12') + record('f5', 'd0xa1b2c3d4e5f60718', 'n*:3000') +
    record('p90', 'cnginx', 'u0', 'Lroot') + record('f6', 'au', 'tIPv4', 'n192.0.2.9:3000');
  assert.deepEqual(listenerPids(output, 3000), [77, 4242]);
});

test('unexpected or malformed records fail closed', () => {
  for (const output of [socket('*'), processRecord(0) + socket('*'), processRecord('foo'),
    processRecord(5) + record('f5'), processRecord(5) + socket('localhost'),
    processRecord(5) + record('f4', 'n*:3001')]) {
    assert.throws(() => listenerPids(output, 3000), /lsof/);
  }
});

test('output that lsof cannot produce is rejected, not skipped', () => {
  const good = processRecord(5) + socket('127.0.0.1');
  assert.deepEqual(listenerPids(good, 3000), [5]);
  const bad = {
    'no final newline': good.slice(0, -1),
    'no final terminator': good.slice(0, -2),
    'empty set': good + '\0\n',
    'empty field': processRecord(5) + 'f12\0\0n*:3000\0\n',
    'repeated field': processRecord(5) + record('f12', 'n*:3000', 'n*:3000'),
    'process and file in one set': record('p5', 'f12', 'n*:3000'),
    'named descriptor on a socket': processRecord(5) + record('fcwd', 'n*:3000'),
    'padded process ID': processRecord('5 ') + socket('*'),
    'leading zero': processRecord('05') + socket('*'),
    'oversized process ID': processRecord('99999999999') + socket('*'),
    'endpoint without a port': processRecord(5) + record('f12', 'n*'),
  };
  for (const [name, output] of Object.entries(bad)) {
    assert.throws(() => listenerPids(output, 3000), /lsof/, name);
  }
});

test('only accepts a directory matching the device and inode reported by lsof', () => {
  const cwd = process.cwd();
  const { dev, ino } = statSync(cwd, { bigint: true });
  const entry = (pid, path, inode = ino) => processRecord(pid) +
    record('fcwd', device(dev), 'i' + inode, 'n' + path);
  const output = entry(31, cwd) + entry(42, cwd, ino + 1n) +
    entry(43, 'Permission denied') + entry(44, cwd + ' (deleted)') +
    processRecord(45) + record('fcwd', 'n' + cwd) +
    processRecord(46) + record('fcwd', 'D' + dev, 'i' + ino, 'n' + cwd) +
    processRecord(47) + record('ftxt', device(dev), 'i' + ino, 'n' + cwd) +
    // The right inode on another device is another directory.
    processRecord(48) + record('fcwd', device(dev + 1n), 'i' + ino, 'n' + cwd);
  assert.deepEqual([...directories(output)], [
    [31, { path: cwd, dev, ino }], [42, UNRESOLVED], [43, HIDDEN], [44, UNRESOLVED],
    [45, HIDDEN], [46, HIDDEN], [48, UNRESOLVED],
  ]);
});

test('finds a directory on NFS, where Linux lsof appends the mount source to the name', () => {
  const cwd = process.cwd();
  const { dev, ino } = statSync(cwd, { bigint: true });
  const entry = (pid, name, inode = ino) => processRecord(pid) +
    record('fcwd', device(dev), 'i' + inode, 'n' + name);
  const output = entry(1, `${cwd} (filer:/export/home)`) + entry(2, `${cwd} (10.0.0.5:/)`) +
    entry(3, `${cwd} (filer:/export/home)`, ino + 1n) + entry(4, `${cwd} (note)`) +
    entry(5, `${cwd} (a:/b) (c:/d)`);
  assert.deepEqual([...directories(output)], [
    [1, { path: cwd, dev, ino }], [2, { path: cwd, dev, ino }], [3, UNRESOLVED], [4, UNRESOLVED],
    [5, UNRESOLVED],
  ]);
});

test('accepts the descriptor numbers that lsof shortens from 10000 up', () => {
  // lsof 4.99.7 and later print such a number in full.
  const output = processRecord(7) + record('f*062', 'd0xabc', 'n127.0.0.1:3000') +
    record('f*063', 'n[::1]:3000') + processRecord(8) + record('f10', 'd12345', 'n*:3000') +
    processRecord(9) + record('f10062', 'd0xabd', 'n127.0.0.1:3000');
  assert.deepEqual(listenerPids(output, 3000), [7, 8, 9]);
  for (const descriptor of ['f*62', 'f*0620', 'f**062', 'f12u', 'f-1', 'f1 2']) {
    const odd = processRecord(7) + record(descriptor, 'n*:3000');
    assert.throws(() => listenerPids(odd, 3000), /lsof/, descriptor);
  }
});

test('the d field names the socket: a kernel address on macOS, a socket number on Linux', () => {
  const output = processRecord(7) + record('f12', 'd0xA1B2C3', 'n127.0.0.1:3000') +
    record('f*062', 'd0xa1b2c3', 'n127.0.0.1:3000') + record('f13', 'n[::1]:3000') +
    processRecord(8) + record('f10', 'd12345', 'n*:3000') + record('f11', 'd0', 'n*:3000') +
    record('f14', 'dunknown', 'n*:3000') + record('f15', 'd0x', 'n*:3000');
  const named = listeningSockets(output, 3000)
    .map(({ pid, fd, device, inode }) => ({ pid, fd, device, inode }));
  assert.deepEqual(named, [
    // One socket open twice, in either letter case, has one name.
    { pid: 7, fd: '12', device: '0xa1b2c3', inode: undefined },
    { pid: 7, fd: '*062', device: '0xa1b2c3', inode: undefined },
    { pid: 7, fd: '13', device: undefined, inode: undefined },
    { pid: 8, fd: '10', device: undefined, inode: '12345' },
    // Anything else names nothing.
    { pid: 8, fd: '11', device: undefined, inode: undefined },
    { pid: 8, fd: '14', device: undefined, inode: undefined },
    { pid: 8, fd: '15', device: undefined, inode: undefined },
  ]);
});

test('two descriptors of one socket do not cover a second socket on the address', () => {
  const gone = () => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  };
  // A parent and its child hold the same socket. From lsof text to the count.
  for (const [platform, d] of [['darwin', 'd0xa1b2'], ['linux', 'd4711']]) {
    const output = processRecord(7) + record('f20', d, 'n127.0.0.1:3000') +
      processRecord(8) + record('f20', d, 'n127.0.0.1:3000');
    const visible = listeningSockets(output, 3000)
      .map(found => ({ ...found, id: socketId(found, platform, gone) }));
    assert.deepEqual(unattributed(['127.0.0.1', '127.0.0.1'], visible), ['127.0.0.1'], platform);
    assert.deepEqual(unattributed(['127.0.0.1'], visible), [], platform);
  }
});

test('says so when the program named lsof does not print lsof fields', () => {
  // BusyBox, the lsof of Alpine images, ignores its arguments and prints this.
  const busybox = '1\t/bin/busybox\t0\t/dev/null\n1\t/bin/busybox\t1\t/dev/null\n';
  assert.throws(() => listenerPids(busybox, 3000), /does not print field output/);
  assert.throws(() => directories(busybox), /does not print field output/);
  assert.throws(() => listenerPids('p5\0\nf12\0n*:3000', 3000), /Unexpected lsof record/);
});

test('NUL fields preserve spaces, newlines and non-ASCII paths without record injection', t => {
  const path = mkdtempSync(join(tmpdir(), 'righttree 공백\np902\nf3\nn3000 '));
  t.after(() => rmdirSync(path));
  const { dev, ino } = statSync(path, { bigint: true });
  const output = processRecord(2) + record('fcwd', device(dev), 'i' + ino, 'n' + path);
  assert.deepEqual([...directories(output)], [[2, { path, dev, ino }]]);
});

test('finds the directory behind a name that lsof escaped', t => {
  const root = mkdtempSync(join(tmpdir(), 'righttree-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // Real name, and that name as lsof prints it in the C locale.
  const printed = new Map([
    ['한글 폴더', '\\xed\\x95\\x9c\\xea\\xb8\\x80 \\xed\\x8f\\xb4\\xeb\\x8d\\x94'],
    ['back\\slash', 'back\\\\slash'],
    ['tab\there', 'tab\\there'],
    ['esc\x1b[0m', 'esc^[[0m'],
    ['caret^A', 'caret^A'],
    ['café', 'caf\\xc3\\xa9'],
  ]);
  // A directory whose real name is the escaped text is another directory.
  mkdirSync(join(root, 'caf\\xc3\\xa9'));
  let pid = 100;
  for (const [name, text] of printed) {
    const path = join(root, name);
    mkdirSync(path);
    const { dev, ino } = statSync(path, { bigint: true });
    const output = processRecord(++pid) + record('fcwd', device(dev), 'i' + ino, 'n' + join(root, text));
    assert.deepEqual(directories(output).get(pid), { path, dev, ino }, JSON.stringify(name));
  }
  const decoy = statSync(join(root, 'caf\\xc3\\xa9'), { bigint: true });
  const literal = processRecord(1) +
    record('fcwd', device(decoy.dev), 'i' + decoy.ino, 'n' + join(root, 'caf\\xc3\\xa9'));
  assert.equal(directories(literal).get(1).path, join(root, 'caf\\xc3\\xa9'));
});

test('does not pass invalid ports to lsof', () => {
  for (const port of [0, -1, 65536, 1.5, '3000', NaN]) {
    assert.throws(() => inspectPort(port), RangeError);
  }
});
