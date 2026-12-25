/**
 * Text the PDF can print (G31). The PDF emitters use the base-14 Helvetica
 * with WinAnsiEncoding, so every character of Windows-1252 prints: Latin-1
 * (², ³, °, ±, Ø, é, ü, ...) plus the en and em dash, curly quotes, bullet,
 * ellipsis and euro sign. Each character is written as ONE byte (`pdfWinAnsi`
 * returns a string whose char codes are all below 256), so the assembler's
 * "char index == byte offset" xref rule keeps holding. A few common marks
 * outside the code page are spelled out (≤ as <=, − as -); anything else is
 * dropped, and the pre-publish check (S9, A12) names what a publish would drop
 * (`unprintableChars`), so a title never loses letters silently.
 *
 * Text strings outside the page (bookmarks, page labels, document info) take
 * `pdfTextString`: plain ASCII stays a literal, anything else is written as a
 * UTF-16BE hex string, which every viewer shows in full.
 */

/** Windows-1252 bytes 0x80..0x9F that differ from Latin-1: Unicode char -> byte. */
const CP1252_HIGH: Record<string, number> = {
  '€': 0x80,
  '‚': 0x82,
  'ƒ': 0x83,
  '„': 0x84,
  '…': 0x85,
  '†': 0x86,
  '‡': 0x87,
  'ˆ': 0x88,
  '‰': 0x89,
  'Š': 0x8a,
  '‹': 0x8b,
  'Œ': 0x8c,
  'Ž': 0x8e,
  '‘': 0x91,
  '’': 0x92,
  '“': 0x93,
  '”': 0x94,
  '•': 0x95,
  '–': 0x96,
  '—': 0x97,
  '˜': 0x98,
  '™': 0x99,
  'š': 0x9a,
  '›': 0x9b,
  'œ': 0x9c,
  'ž': 0x9e,
  'Ÿ': 0x9f,
};

/** Common marks outside Windows-1252, spelled with characters that print. */
const SPELLED: Record<string, string> = {
  '≤': '<=',
  '≥': '>=',
  '≠': '!=',
  '≈': '~',
  '−': '-',
  '∅': 'Ø',
  '⌀': 'Ø',
  '′': "'",
  '″': '"',
  '→': '->',
  '←': '<-',
  '∆': 'D',
  'Δ': 'D',
  ' ': ' ',
};

/** The single-byte WinAnsi code of one character, or null when the code page has none. */
const winAnsiByte = (ch: string): number | null => {
  const c = ch.codePointAt(0) ?? 0;
  if (c >= 0x20 && c <= 0x7e) return c;
  if (c >= 0xa0 && c <= 0xff) return c;
  return CP1252_HIGH[ch] ?? null;
};

/**
 * Text as WinAnsi bytes for a page content stream (one JS char per byte):
 * line breaks become spaces, a few marks outside the code page are spelled
 * out and the rest is dropped.
 */
export const pdfWinAnsi = (s: string): string => {
  let out = '';
  for (const raw of s.replace(/[\r\n\t]/g, ' ')) {
    const spelled = SPELLED[raw];
    for (const ch of spelled ?? raw) {
      const b = winAnsiByte(ch);
      if (b !== null) out += String.fromCharCode(b);
    }
  }
  return out;
};

/** The characters `pdfWinAnsi` would drop from a text (line breaks aside), once each. */
export const unprintableChars = (s: string): string[] => {
  const out: string[] = [];
  for (const ch of s.replace(/[\r\n\t]/g, ' ')) {
    if (SPELLED[ch] !== undefined || winAnsiByte(ch) !== null) continue;
    if (!out.includes(ch)) out.push(ch);
  }
  return out;
};

/** Escape a string for a PDF literal `( ... )`. */
export const escapePdfText = (s: string): string => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

/** Page text ready for a literal string: WinAnsi bytes, escaped. */
export const pdfPageText = (s: string): string => escapePdfText(pdfWinAnsi(s));

/**
 * A PDF text string (bookmark title, page label, document info) with its
 * delimiters: `(literal)` for printable ASCII, else `<FEFF...>` UTF-16BE hex,
 * so a bookmark keeps its ² or its accented name in any viewer.
 */
export const pdfTextString = (s: string): string => {
  if (/^[\x20-\x7e]*$/.test(s)) return `(${escapePdfText(s)})`;
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  return `<${hex}>`;
};
