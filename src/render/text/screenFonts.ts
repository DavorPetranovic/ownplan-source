/**
 * The bundled faces the canvas draws a text style with (Dev Note 951f72fb):
 * Arimo, Tinos and Cousine, metric-matched to the PDF base-14 Helvetica, Times
 * and Courier the print uses, so a note is as long on screen as on paper. Each
 * weight and slant is its own file, so bold and italic come from the face, not
 * from a faked stroke or skew. troika reads .woff (not .woff2), latin subset.
 *
 * The same files back the @font-face rules in styles/global.css, for the HTML
 * and SVG sheet previews that name `cssFontFamily`.
 */
import { fontOf, type TextFace } from '@core/index';
import arimo400 from '@fontsource/arimo/files/arimo-latin-400-normal.woff?url';
import arimo400i from '@fontsource/arimo/files/arimo-latin-400-italic.woff?url';
import arimo700 from '@fontsource/arimo/files/arimo-latin-700-normal.woff?url';
import arimo700i from '@fontsource/arimo/files/arimo-latin-700-italic.woff?url';
import tinos400 from '@fontsource/tinos/files/tinos-latin-400-normal.woff?url';
import tinos400i from '@fontsource/tinos/files/tinos-latin-400-italic.woff?url';
import tinos700 from '@fontsource/tinos/files/tinos-latin-700-normal.woff?url';
import tinos700i from '@fontsource/tinos/files/tinos-latin-700-italic.woff?url';
import cousine400 from '@fontsource/cousine/files/cousine-latin-400-normal.woff?url';
import cousine400i from '@fontsource/cousine/files/cousine-latin-400-italic.woff?url';
import cousine700 from '@fontsource/cousine/files/cousine-latin-700-normal.woff?url';
import cousine700i from '@fontsource/cousine/files/cousine-latin-700-italic.woff?url';

/** Per font: regular, italic, bold, bold italic. */
const FILES = {
  sans: [arimo400, arimo400i, arimo700, arimo700i],
  serif: [tinos400, tinos400i, tinos700, tinos700i],
  mono: [cousine400, cousine400i, cousine700, cousine700i],
} as const;

/** The URL of the screen face file of a text face (absent = regular Sans). */
export const screenFontUrl = (face: TextFace | undefined): string =>
  FILES[fontOf(face)][(face?.bold ? 2 : 0) + (face?.italic ? 1 : 0)];

/**
 * The face file of a print text: its style's face, else regular Sans (the PDF
 * prints every unstyled label in Helvetica, so the screen draws it in Arimo).
 */
export const printTextFont = (face: TextFace | undefined): string => screenFontUrl(face);

/** Every face file, for the preload. */
export const SCREEN_FONT_URLS: readonly string[] = Object.values(FILES).flat();

/** The regular Sans file: a style with no font, weight or slant set. */
export const SANS_REGULAR_URL: string = arimo400;
