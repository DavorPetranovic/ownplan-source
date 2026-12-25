/**
 * SVG attributes of a text face (Dev Note 951f72fb): the font family (the
 * bundled metric-matched face first, fonts.ts) plus weight and slant. Every
 * sheet `<text>` drawn from a text style takes these, so the screen sheet, the
 * SVG export and the PDF agree on face and line length. A text without a face
 * (an unstyled built-in label) gets none and keeps the viewer's default.
 */
import { cssFontFamily, type TextFace } from '../text/fonts';

export const svgFaceAttrs = (face: TextFace | undefined): string => {
  if (!face) return '';
  const weight = face.bold ? ` font-weight="bold"` : '';
  const style = face.italic ? ` font-style="italic"` : '';
  return ` font-family="${cssFontFamily(face)}"${weight}${style}`;
};
