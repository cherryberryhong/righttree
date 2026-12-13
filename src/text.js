// Characters that can move the cursor, recolor or reorder text, or break a
// line: controls, format characters such as bidirectional marks, and the
// Unicode line and paragraph separators.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
// JSON.stringify already escapes U+0000 to U+001F. These are the rest.
const UNSAFE_IN_JSON = /[\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]/gu;

const escapeUnit = unit => '\\u' + unit.toString(16).padStart(4, '0');

// Text for a terminal. Not reversible.
export function printable(text) {
  return String(text).replace(UNSAFE, '?');
}

// One line of JSON that is safe to print and parses back to the same value.
export function jsonLine(value) {
  return JSON.stringify(value).replace(UNSAFE_IN_JSON, char =>
    Array.from({ length: char.length }, (_, index) => escapeUnit(char.charCodeAt(index))).join(''));
}
