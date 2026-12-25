import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { TEXT_FONTS, type TextFace } from '@core/index';
import { printTextFont, SANS_REGULAR_URL, screenFontUrl } from '../src/render/text/screenFonts';
import { textFontKey } from '../src/render/scene2d/SdfText';

const require = createRequire(import.meta.url);
const fileOf = (url: string): string => basename(url.split('?')[0]);
const FAMILY = { sans: 'arimo', serif: 'tinos', mono: 'cousine' } as const;

describe('screen font files (Dev Note 951f72fb)', () => {
  it('maps every font, weight and slant to its own bundled .woff', () => {
    const seen = new Set<string>();
    for (const { id } of TEXT_FONTS)
      for (const bold of [false, true])
        for (const italic of [false, true]) {
          const name = fileOf(screenFontUrl({ font: id, bold, italic }));
          expect(name).toBe(`${FAMILY[id]}-latin-${bold ? 700 : 400}-${italic ? 'italic' : 'normal'}.woff`);
          seen.add(name);
        }
    expect(seen.size).toBe(12);
  });

  it('draws a face with nothing set, or no face at all, in regular Sans', () => {
    expect(screenFontUrl(undefined)).toBe(SANS_REGULAR_URL);
    expect(screenFontUrl({})).toBe(SANS_REGULAR_URL);
    expect(fileOf(SANS_REGULAR_URL)).toBe('arimo-latin-400-normal.woff');
  });

  it('draws an unstyled print text in regular Sans (Helvetica in print) and a styled one in its face', () => {
    expect(printTextFont(undefined)).toBe(screenFontUrl({}));
    const face: TextFace = { font: 'serif', italic: true };
    expect(printTextFont(face)).toBe(screenFontUrl(face));
  });

  it('every face file is installed', () => {
    for (const fam of Object.values(FAMILY)) {
      const dir = join(dirname(require.resolve(`@fontsource/${fam}/package.json`)), 'files');
      for (const w of [400, 700]) for (const s of ['normal', 'italic']) expect(existsSync(join(dir, `${fam}-latin-${w}-${s}.woff`))).toBe(true);
    }
  });

  it("preloads a face under the key drei's Text suspends on", () => {
    const drei = dirname(require.resolve('@react-three/drei/package.json'));
    expect(readFileSync(join(drei, 'core', 'Text.js'), 'utf8')).toContain("['troika-text', font, characters]");
    expect(textFontKey(SANS_REGULAR_URL)).toEqual(['troika-text', SANS_REGULAR_URL, undefined]);
  });

  it('the global stylesheet declares the three families for the sheet previews', () => {
    const css = readFileSync(join(__dirname, '..', 'src', 'styles', 'global.css'), 'utf8');
    for (const fam of Object.values(FAMILY))
      for (const v of ['400', '400-italic', '700', '700-italic']) {
        expect(css).toContain(`@import '@fontsource/${fam}/latin-${v}.css';`);
        expect(existsSync(require.resolve(`@fontsource/${fam}/latin-${v}.css`))).toBe(true);
      }
  });
});
