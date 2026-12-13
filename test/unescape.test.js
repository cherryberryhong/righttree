import assert from 'node:assert/strict';
import test from 'node:test';
import { unescapeCandidates } from '../src/unescape.js';

const sorted = list => [...list].sort();

// The name printer of lsof in the C locale, as measured with lsof 4.91.
function lsofName(path) {
  const named = { 8: '\\b', 9: '\\t', 10: '\\n', 12: '\\f', 13: '\\r' };
  return [...Buffer.from(path)].map(byte => {
    if (byte === 0x5c) return '\\\\';
    if (named[byte]) return named[byte];
    if (byte < 0x20) return '^' + String.fromCharCode(byte + 0x40);
    if (byte === 0xff) return '^?';
    if (byte >= 0x7f) return '\\x' + byte.toString(16).padStart(2, '0');
    return String.fromCharCode(byte);
  }).join('');
}

test('names lsof prints unchanged have no other reading', () => {
  for (const name of ['/tmp/app', '/tmp/my app (copy)', '/tmp/caret^Hat', '/tmp/a^', '/tmp/^@']) {
    assert.deepEqual(unescapeCandidates(name), [], name);
  }
  // Raw bytes that the C locale printer would have escaped: not lsof output.
  for (const name of ['/tmp/한글', '/tmp/tab\there\\\\']) assert.deepEqual(unescapeCandidates(name), [], name);
});

test('decodes the escapes lsof writes in the C locale', () => {
  const written = {
    '/tmp/\\xed\\x95\\x9c\\xea\\xb8\\x80 \\xed\\x8f\\xb4\\xeb\\x8d\\x94': '/tmp/한글 폴더',
    '/tmp/caf\\xc3\\xa9': '/tmp/café',
    '/tmp/back\\\\slash': '/tmp/back\\slash',
    '/tmp/a\\tb\\nc\\rd\\be\\ff': '/tmp/a\tb\nc\rd\be\ff',
    '/tmp/del\\x7f': '/tmp/del\x7f',
    '/tmp/\\xc2\\x9b': '/tmp/\u009b',
  };
  for (const [name, path] of Object.entries(written)) {
    assert.deepEqual(unescapeCandidates(name), [path], name);
  }
});

test('every reading of a real name includes the name itself', () => {
  for (const path of ['/tmp/한글 폴더', '/tmp/back\\slash', '/tmp/tab\there', '/tmp/line\nbreak',
    '/tmp/esc\x1b[0m', '/tmp/ctrl\x01A', '/tmp/😀', '/tmp/cafe\u{301}', '/tmp/c1\u009b', '/tmp/^\\', '/tmp/\x1c\\']) {
    const name = lsofName(path);
    assert.ok(name === path || unescapeCandidates(name).includes(path), JSON.stringify(path));
  }
});

test('a caret pair is read both as two characters and as one control byte', () => {
  assert.deepEqual(unescapeCandidates('/tmp/a^Ab'), ['/tmp/a\x01b']);
  assert.deepEqual(sorted(unescapeCandidates('/tmp/^[x^[')),
    sorted(['/tmp/^[x\x1b', '/tmp/\x1bx^[', '/tmp/\x1bx\x1b']));
  // The byte 0xff alone is not UTF-8, so only the two-character reading remains.
  assert.deepEqual(unescapeCandidates('/tmp/all^?'), []);
  // Backspace is always written as \b, so ^H can only be two characters.
  assert.deepEqual(unescapeCandidates('/tmp/^H^A'), ['/tmp/^H\x01']);
});

test('spellings lsof never writes and names that are not UTF-8 give no reading', () => {
  for (const name of ['/tmp/\\q', '/tmp/\\x41', '/tmp/\\xff', '/tmp/\\xC3\\xA9', '/tmp/\\xc3',
    '/tmp/end\\', '/tmp/\\x7', '/tmp/\\0']) {
    assert.deepEqual(unescapeCandidates(name), [], name);
  }
});

test('the number of readings stays bounded', () => {
  const readings = unescapeCandidates('/tmp/' + '^A'.repeat(12));
  assert.ok(readings.length > 0 && readings.length <= 16, String(readings.length));
});
