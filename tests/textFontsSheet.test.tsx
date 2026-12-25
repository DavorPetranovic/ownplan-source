/**
 * Text fonts on sheets (Dev Note 951f72fb): every SVG `<text>` drawn from a text
 * style names its font family (the bundled metric-matched face first) and keeps
 * bold / italic; the master PDF centres each line on the advance of the face it
 * prints with.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { emptyModel, emitMasterSvg, emitMasterPdf, textAdvance, type SceneModel, type TextAnno, type TextFace } from '@core/index';
import { svgFaceAttrs } from '@core/layout/svgText';
import { HostedAnnoSvg } from '../src/ui/HostedAnnoSvg';

/** A master with one note at (100, 50) in a style of the given face. */
const master = (face: TextFace, text = 'MMMM'): SceneModel => {
  const m = emptyModel();
  m.textStyles['ts1'] = { id: 'ts1', name: 'Styled', height: 5, color: '#111111', ...face };
  const anno: TextAnno = { id: 'mt1', kind: 'text', position: [100, 50], text, styleId: 'ts1' };
  m.annotations[anno.id] = anno;
  return m;
};

const masterSvg = (m: SceneModel) => {
  const chunks: string[] = [];
  emitMasterSvg(m, 420, (s) => s, chunks);
  return chunks.join('');
};

describe('svgFaceAttrs', () => {
  it('names the family, weight and slant of a face; nothing for an unstyled text', () => {
    expect(svgFaceAttrs(undefined)).toBe('');
    expect(svgFaceAttrs({})).toBe(` font-family="Arimo, Helvetica, Arial, sans-serif"`);
    const serif = svgFaceAttrs({ font: 'serif', bold: true, italic: true });
    expect(serif).toContain('font-family="Tinos,');
    expect(serif).toContain('font-weight="bold"');
    expect(serif).toContain('font-style="italic"');
    expect(svgFaceAttrs({ font: 'mono' })).not.toContain('font-weight');
  });
});

describe('master content', () => {
  it('draws a styled note in its font with weight and slant', () => {
    const svg = masterSvg(master({ font: 'mono', italic: true }));
    expect(svg).toContain('font-family="Cousine,');
    expect(svg).toContain('font-style="italic"');
    expect(svg).not.toContain('font-weight');
  });

  it('a style without a font draws in Sans, bold kept', () => {
    const svg = masterSvg(master({ bold: true }));
    expect(svg).toContain('font-family="Arimo,');
    expect(svg).toContain('font-weight="bold"');
  });

  it('PDF: the font resource comes from the face and the line centres on its advance', () => {
    const mono: string[] = [];
    emitMasterPdf(master({ font: 'mono' }), (s) => s, mono, (f) => (f.font === 'mono' ? '/F9' : '/F1'));
    expect(mono.join('\n')).toContain('/F9 ');
    const tm = mono.find((op) => op.endsWith(' Tm'))!;
    const x = Number(tm.split(' ')[4]);
    const expected = (100 - textAdvance('MMMM', { font: 'mono' }, 5) / 2) * (72 / 25.4);
    expect(x).toBeCloseTo(expected, 1);
  });

  it('PDF without font resources prints /F1 centred on the Helvetica advance', () => {
    const out: string[] = [];
    emitMasterPdf(master({ font: 'mono' }), (s) => s, out);
    expect(out.join('\n')).toContain('/F1 ');
    const tm = out.find((op) => op.endsWith(' Tm'))!;
    const x = Number(tm.split(' ')[4]);
    expect(x).toBeCloseTo((100 - textAdvance('MMMM', {}, 5) / 2) * (72 / 25.4), 1);
  });
});

describe('hosted annotations on the screen sheet', () => {
  it('a styled text takes its face; an unstyled one stays bare', () => {
    const html = renderToStaticMarkup(
      <svg>
        <HostedAnnoSvg
          annos={{
            fills: [],
            lines: [],
            texts: [
              { at: [0, 0], text: 'A', height: 3, color: '#000', anchor: 'start', face: { font: 'serif', bold: true } },
              { at: [0, 10], text: 'B', height: 3, color: '#000', anchor: 'start' },
            ],
          }}
          place={(p) => p}
        />
      </svg>,
    );
    const [a, b] = html.split('</text>');
    expect(a).toContain('font-family="Tinos,');
    expect(a).toContain('font-weight="bold"');
    expect(b).not.toContain('font-family');
  });
});
