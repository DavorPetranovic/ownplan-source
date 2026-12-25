import type { TextFont } from '../types';
import { pdfWinAnsi } from '../export/pdfText';
import { BASE14_WIDTHS } from './fontMetrics';

/**
 * The three built-in text fonts (Dev Note 951f72fb, 2026-12-06). Each is a PDF
 * base-14 family, so a print needs no embedded font, and the screen draws with a
 * bundled face of the same advance widths (Arimo, Tinos, Cousine: metric-matched
 * to Helvetica / Arial, Times and Courier), so a note is as long on screen as on
 * paper. A text style without a font is Sans.
 */
export const TEXT_FONTS: readonly { id: TextFont; label: string }[] = [
  { id: 'sans', label: 'Sans' },
  { id: 'serif', label: 'Serif' },
  { id: 'mono', label: 'Mono' },
];

/** A style's font, weight and slant: what every renderer needs to pick a face. */
export interface TextFace {
  font?: TextFont;
  bold?: boolean;
  italic?: boolean;
}

export const fontOf = (f: TextFace | undefined): TextFont => f?.font ?? 'sans';

/** The PDF base-14 font name of a face. */
export const pdfFontName = (f: TextFace): string => {
  const b = !!f.bold;
  const i = !!f.italic;
  switch (fontOf(f)) {
    case 'serif':
      return b && i ? 'Times-BoldItalic' : b ? 'Times-Bold' : i ? 'Times-Italic' : 'Times-Roman';
    case 'mono':
      return `Courier${b || i ? '-' : ''}${b ? 'Bold' : ''}${i ? 'Oblique' : ''}`;
    default:
      return `Helvetica${b || i ? '-' : ''}${b ? 'Bold' : ''}${i ? 'Oblique' : ''}`;
  }
};

/** Every base-14 face the text fonts use, in a fixed order (the PDF registers them all). */
export const PDF_TEXT_FACES: readonly string[] = (['sans', 'serif', 'mono'] as const).flatMap((font) =>
  [false, true].flatMap((bold) => [false, true].map((italic) => pdfFontName({ font, bold, italic }))),
);

/** CSS / SVG font-family of a font, the bundled face first. */
export const cssFontFamily = (f: TextFace | undefined): string => {
  switch (fontOf(f)) {
    case 'serif':
      return "Tinos, 'Times New Roman', Times, serif";
    case 'mono':
      return "Cousine, 'Courier New', Courier, monospace";
    default:
      return 'Arimo, Helvetica, Arial, sans-serif';
  }
};

/** The TrueType file a DXF STYLE names for a face (the Windows fonts of the same metrics). */
export const dxfFontFile = (f: TextFace): string => {
  const suffix = f.bold && f.italic ? 'bi' : f.bold ? 'bd' : f.italic ? 'i' : '';
  switch (fontOf(f)) {
    case 'serif':
      return `times${suffix}.ttf`;
    case 'mono':
      return `cour${suffix}.ttf`;
    default:
      return `arial${suffix}.ttf`;
  }
};

/** The DXF text style name of a face: "Sans", "Serif Bold Italic". */
export const dxfStyleName = (f: TextFace): string =>
  [TEXT_FONTS.find((t) => t.id === fontOf(f))!.label, f.bold ? 'Bold' : '', f.italic ? 'Italic' : '']
    .filter(Boolean)
    .join(' ');

/**
 * The advance width of a line of text at a height (same unit out as in), from the
 * face's AFM widths, measured on the bytes the PDF prints (the screen face matches
 * them). A character outside the WinAnsi page counts as an average letter.
 */
export const textAdvance = (text: string, face: TextFace, height: number): number => {
  const widths = fontOf(face) === 'mono' ? null : BASE14_WIDTHS[pdfFontName(face)];
  let units = 0;
  for (const ch of text) {
    const bytes = pdfWinAnsi(ch);
    if (!bytes.length) {
      units += widths ? 550 : 600;
      continue;
    }
    for (let k = 0; k < bytes.length; k++) {
      const code = bytes.charCodeAt(k);
      units += !widths ? 600 : code >= 32 && code < 256 ? widths[code - 32] || 550 : 0;
    }
  }
  return (units / 1000) * height;
};
