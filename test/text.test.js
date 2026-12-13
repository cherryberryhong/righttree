import assert from 'node:assert/strict';
import test from 'node:test';
import { jsonLine, printable } from '../src/text.js';

test('printable text has no control, format or line-separator characters', () => {
  assert.equal(printable('a\x1b[31m\u{202e}\u{2028}\u009b\u{e0001}b\n'), 'a?[31m????b?');
  assert.equal(printable('main  ·  한글 폴더'), 'main  ·  한글 폴더');
});

test('a JSON line is safe to print and parses back unchanged', () => {
  const value = {
    root: '/a/\u009b31m\u{202e}\u{2028}\u{2029}\u007f\u{e0001}\u{feff}/b"\\',
    text: 'line\nbreak',
    list: [1, null, true],
  };
  const line = jsonLine(value);
  assert.doesNotMatch(line, /[\x00-\x1f\x7f-\x9f\u{202e}\u{2028}\u{2029}\u{feff}\u{e0001}]/u);
  assert.deepEqual(JSON.parse(line), value);
  assert.equal(jsonLine({ a: '한글 é' }), '{"a":"한글 é"}');
});
