/**
 * Text fonts in the DXF writer (Dev Note 951f72fb): each face a drawing's texts
 * use gets a STYLE record naming its TrueType file, and its TEXT entities point
 * at it; a text without a face (or a regular Sans one) keeps Standard.
 */
import { describe, it, expect } from 'vitest';
import DxfParser from 'dxf-parser';
import { writeDxf } from '@core/index';
import type { DxfOutText } from '@core/export/dxf';

const pairs = (dxf: string): [number, string][] => {
  const lines = dxf.split('\n');
  const out: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) out.push([Number(lines[i]), lines[i + 1].trim()]);
  return out;
};

/** Every record of a table: its group pairs, from its 0 to the next 0. */
const tableRecords = (dxf: string, table: string): [number, string][][] => {
  const p = pairs(dxf);
  const start = p.findIndex(([c, v], i) => c === 2 && v === table && p[i - 1][1] === 'TABLE');
  const end = p.findIndex(([c, v], i) => i > start && c === 0 && v === 'ENDTAB');
  const head = p.slice(start, end);
  const out: [number, string][][] = [];
  for (const pr of head) {
    if (pr[0] === 0) out.push([]);
    if (out.length) out[out.length - 1].push(pr);
  }
  return out;
};
const tableCount = (dxf: string, table: string): number => {
  const p = pairs(dxf);
  const start = p.findIndex(([c, v], i) => c === 2 && v === table && p[i - 1][1] === 'TABLE');
  return Number(p.slice(start).find(([c]) => c === 70)![1]);
};
const field = (rec: [number, string][], code: number) => rec.find(([c]) => c === code)?.[1];

/** The style (group 7) of each TEXT entity, in file order. */
const textStyles = (dxf: string): string[] => {
  const p = pairs(dxf);
  const out: string[] = [];
  p.forEach(([c, v], i) => {
    if (c !== 0 || v !== 'TEXT') return;
    const end = p.findIndex(([cc], j) => j > i && cc === 0);
    out.push(field(p.slice(i + 1, end), 7)!);
  });
  return out;
};

const text = (t: string, face?: DxfOutText['face']): DxfOutText => ({
  layer: 'A-ANNO',
  color: '#000000',
  at: [0, 0],
  text: t,
  height: 2.5,
  anchor: 'start',
  ...(face ? { face } : {}),
});

describe('DXF writer: text fonts', () => {
  it('writes a Serif Bold STYLE with timesbd.ttf and points its TEXT at it', () => {
    const dxf = writeDxf({ space: 'model', strokes: [], fills: [], texts: [text('plain'), text('bold note', { font: 'serif', bold: true })] });
    const recs = tableRecords(dxf, 'STYLE');
    expect(recs.map((r) => field(r, 2))).toEqual(['Standard', 'Serif Bold']);
    expect(tableCount(dxf, 'STYLE')).toBe(2);
    const serif = recs[1];
    expect(field(serif, 3)).toBe('timesbd.ttf');
    // Owned by the STYLE table, with a handle of its own.
    const tableHandle = pairs(dxf).find(([c], i, p) => c === 5 && p[i - 1][1] === 'STYLE' && p[i - 2][1] === 'TABLE')![1];
    expect(field(serif, 330)).toBe(tableHandle);
    expect(field(serif, 5)).not.toBe(field(recs[0], 5));
    expect(textStyles(dxf)).toEqual(['Standard', 'Serif Bold']);

    // dxf-parser (which skips the STYLE table) still reads the file and both texts.
    const raw = new DxfParser().parseSync(dxf)!;
    expect(raw.entities.filter((e) => e.type === 'TEXT')).toHaveLength(2);
    // Handles stay unique across the file.
    const handles = pairs(dxf).filter(([c]) => c === 5 || c === 105).map(([, v]) => v).filter((v) => v !== 'FFFF');
    expect(new Set(handles).size).toBe(handles.length);
  });

  it('writes one STYLE per face, however many texts use it', () => {
    const mono = { font: 'mono' as const, italic: true };
    const dxf = writeDxf({ space: 'paper', strokes: [], fills: [], texts: [text('a', mono), text('b', mono), text('c', { font: 'serif', bold: true, italic: true })] });
    const recs = tableRecords(dxf, 'STYLE');
    expect(recs.map((r) => [field(r, 2), field(r, 3)])).toEqual([
      ['Standard', 'arial.ttf'],
      ['Mono Italic', 'couri.ttf'],
      ['Serif Bold Italic', 'timesbi.ttf'],
    ]);
    expect(tableCount(dxf, 'STYLE')).toBe(3);
    expect(textStyles(dxf)).toEqual(['Mono Italic', 'Mono Italic', 'Serif Bold Italic']);
  });

  it('keeps Standard alone for texts without a face or with regular Sans', () => {
    const plain = writeDxf({ space: 'model', strokes: [], fills: [], texts: [text('a')] });
    const sans = writeDxf({ space: 'model', strokes: [], fills: [], texts: [text('a', { font: 'sans' })] });
    expect(sans).toBe(plain);
    expect(tableRecords(plain, 'STYLE').map((r) => field(r, 2))).toEqual(['Standard']);
    expect(tableCount(plain, 'STYLE')).toBe(1);
    expect(textStyles(plain)).toEqual(['Standard']);
  });

  it('gives Sans Bold its own style on arialbd.ttf', () => {
    const dxf = writeDxf({ space: 'model', strokes: [], fills: [], texts: [text('a', { bold: true })] });
    expect(tableRecords(dxf, 'STYLE').map((r) => [field(r, 2), field(r, 3)])).toEqual([
      ['Standard', 'arial.ttf'],
      ['Sans Bold', 'arialbd.ttf'],
    ]);
    expect(textStyles(dxf)).toEqual(['Sans Bold']);
  });
});
