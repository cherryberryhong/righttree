// lsof prints a file name for a C locale terminal: a backslash as \\, the
// bytes 0x08 0x09 0x0a 0x0c 0x0d as \b \t \n \f \r, any other byte below 0x20
// as ^ and a letter, 0x7f to 0xfe as \x and two lowercase hex digits, and
// 0xff as ^?. A caret itself is not escaped, so the two characters "^A" in a
// name and the single byte 0x01 print the same. This lists what a printed
// name can stand for. The caller keeps a reading only if it leads to the
// directory the kernel identified.

const NAMED = { b: 0x08, t: 0x09, n: 0x0a, f: 0x0c, r: 0x0d };
const NAMED_BYTES = Object.values(NAMED);
const BACKSLASH = 0x5c;
const CARET = 0x5e;
// Caret pairs read both ways. Later pairs are read as two characters.
const MAX_BRANCHES = 4;
const MAX_READINGS = 16;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// The byte that "^" and this character stand for, or null when lsof would
// have written that byte another way.
function controlByte(code) {
  if (code === 0x3f) return 0xff;
  if (!(code >= 0x41 && code <= 0x5f)) return null;
  const byte = code - 0x40;
  return NAMED_BYTES.includes(byte) ? null : byte;
}

// Reads the escape that starts with the backslash at index. Returns null for
// a spelling lsof never writes.
function escapeAt(text, index) {
  const next = text[index + 1] ?? '';
  if (next === '\\') return { byte: BACKSLASH, length: 2 };
  if (Object.hasOwn(NAMED, next)) return { byte: NAMED[next], length: 2 };
  const hex = /^x([0-9a-f]{2})$/.exec(text.slice(index + 1, index + 4));
  const byte = hex ? parseInt(hex[1], 16) : -1;
  return byte >= 0x7f && byte <= 0xfe ? { byte, length: 4 } : null;
}

// One reading of the printed text. isControl decides each caret pair, counted
// from zero. Returns null when the text is not something lsof prints, or when
// the bytes are not UTF-8.
function decode(text, isControl) {
  const bytes = [];
  let pairs = 0;
  for (let index = 0; index < text.length;) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code > 0x7e) return null;
    if (code === BACKSLASH) {
      const escape = escapeAt(text, index);
      if (!escape) return null;
      bytes.push(escape.byte);
      index += escape.length;
      continue;
    }
    const control = code === CARET ? controlByte(text.charCodeAt(index + 1)) : null;
    const asControl = control !== null && isControl(pairs++);
    bytes.push(asControl ? control : code);
    index += asControl ? 2 : 1;
  }
  try {
    return utf8.decode(Uint8Array.from(bytes));
  } catch {
    return null;
  }
}

// The names, other than the text itself, that lsof would print as this text.
export function unescapeCandidates(text) {
  const mixed = Array.from({ length: 2 ** MAX_BRANCHES }, (_, mask) =>
    pair => pair < MAX_BRANCHES && Boolean((mask >> pair) & 1));
  const names = [() => true, ...mixed]
    .map(choice => decode(text, choice))
    .filter(name => name !== null && name !== text && !name.includes('\0'));
  return [...new Set(names)].slice(0, MAX_READINGS);
}
