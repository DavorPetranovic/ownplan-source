/**
 * Stairs in the vector export (core/export svg.ts + pdf.ts): a plan view prints
 * each stair's plan symbol from its style, through the same symbol list and
 * stroke resolver the plan uses on screen.
 *
 * The sample is the default stair (900 wide, going 250, 17 risers) on a 3000
 * storey, printed at 1:100 with the storey cut at 1200: the break line runs
 * from (1225, -450) to (1675, 450) in the stair frame, 10.062 mm on paper.
 */
import { describe, expect, it } from 'vitest';
import {
  createStair,
  createWall,
  emptyModel,
  sheetToSvg,
  sheetsToPdf,
  DEFAULT_STAIR_STYLE_ID,
  LEVEL_0_ID,
  type Id,
  type SceneModel,
  type View,
} from '../src/core/index';

const LEVEL_1 = 'level-1';
const SHEET = 'sheet-1';
const MM2PT = 72 / 25.4;

interface Sample {
  m: SceneModel;
  stairId: Id;
}

/**
 * Two storeys 3000 apart, one wall on each (the plan's placement origin comes
 * from the linework, not from stairs), a stair climbing from the lower storey,
 * and one sheet holding a 1:100 plan view of `levelId`.
 */
const sample = (levelId: Id = LEVEL_0_ID, view: Partial<View> = {}): Sample => {
  const m = emptyModel();
  m.levels[LEVEL_1] = { id: LEVEL_1, name: 'Level 1', elevation: 3_000 };
  createWall(m, [[0, -2_000], [6_000, -2_000]], 'W0', { thickness: 200, levelId: LEVEL_0_ID });
  createWall(m, [[0, -2_000], [6_000, -2_000]], 'W1', { thickness: 200, levelId: LEVEL_1 });
  const stairId = createStair(m, { position: [1_000, 0], levelId: LEVEL_0_ID });
  m.views.v1 = { id: 'v1', name: 'Plan', kind: 'plan', levelId, scale: 100, ...view };
  m.sheets[SHEET] = {
    id: SHEET,
    name: 'A-101',
    size: 'A1',
    // Scale bar and north point off (G20): these tests count the stair's own fills.
    viewports: { vp1: { id: 'vp1', viewId: 'v1', sheetRect: { x: 20, y: 60, w: 500, h: 350 }, scaleBar: false, northPoint: false } },
    titleBlock: { project: 'Test', drawingNo: 'A-101' },
  };
  return { m, stairId };
};

/** The same model with its stairs taken out: what the sheet prints without them. */
const withoutStairs = (m: SceneModel): SceneModel => ({ ...m, stairs: {} });

interface Group {
  color: string;
  weight: number;
  dash: string | null;
  /** Paper-mm segments of the group's path. */
  segments: [number, number, number, number][];
}

const GROUP = /<g stroke="([^"]+)" stroke-width="([^"]+)" fill="none"([^>]*)><path d="([^"]*)"\/><\/g>/g;
const SEGMENT = /M([-\d.]+) ([-\d.]+)L([-\d.]+) ([-\d.]+)/g;

const groupStrings = (svg: string): string[] => [...svg.matchAll(GROUP)].map((g) => g[0]);
const parseGroup = (text: string): Group => {
  const g = [...text.matchAll(GROUP)][0];
  const dash = /stroke-dasharray="([^"]+)"/.exec(g[3]);
  return {
    color: g[1],
    weight: Number(g[2]),
    dash: dash ? dash[1] : null,
    segments: [...g[4].matchAll(SEGMENT)].map((s) => [Number(s[1]), Number(s[2]), Number(s[3]), Number(s[4])]),
  };
};

/** The stroke groups the stairs add to the sheet (those absent from the print without stairs). */
const stairGroups = (m: SceneModel): Group[] => {
  const base = new Set(groupStrings(sheetToSvg(withoutStairs(m), SHEET)));
  return groupStrings(sheetToSvg(m, SHEET))
    .filter((g) => !base.has(g))
    .map(parseGroup);
};
const FILL = /<path d="[^"]*Z" fill="[^"]+" stroke="none"\/>/g;
const fillCount = (m: SceneModel): number => (sheetToSvg(m, SHEET).match(FILL) ?? []).length;

const pdfText = (m: SceneModel): string => new TextDecoder('latin1').decode(sheetsToPdf(m, [SHEET]));
/** The dash operator of the seed dashed line type (1.5 / 1 paper mm) in points. */
const DASHED_OP = `[${(1.5 * MM2PT).toFixed(3)} ${(1 * MM2PT).toFixed(3)}] 0 d`;

const segLen = ([x1, y1, x2, y2]: [number, number, number, number]): number => Math.hypot(x2 - x1, y2 - y1);

describe('a stair prints on its home storey (SVG)', () => {
  it('adds lower, upper, break, walking line and head as five stroke groups', () => {
    const { m } = sample();
    const groups = stairGroups(m);
    expect(groups).toHaveLength(5);
    // Default style: below the break and the break line in the medium pen,
    // above the break and the arrow in the fine pen.
    expect(groups.map((g) => g.weight)).toEqual([0.25, 0.13, 0.25, 0.13, 0.13]);
  });

  it('holds the break line as one segment at stroke-width 0.25, 10.062 mm long', () => {
    const { m } = sample();
    const brk = stairGroups(m).filter((g) => g.weight === 0.25 && g.segments.length === 1);
    expect(brk).toHaveLength(1);
    expect(brk[0].dash).toBeNull();
    expect(segLen(brk[0].segments[0])).toBeCloseTo(Math.hypot(450, 900) / 100, 2);
  });

  it('dashes the part above the break 1.5 / 1 in the fine pen, and nothing else', () => {
    const { m } = sample();
    const dashed = stairGroups(m).filter((g) => g.dash !== null);
    expect(dashed).toHaveLength(1);
    expect(dashed[0].dash).toBe('1.5 1');
    expect(dashed[0].weight).toBe(0.13);
    expect(dashed[0].segments.length).toBeGreaterThan(1);
  });

  it('prints one whole solid body when the style has the break line off', () => {
    const { m } = sample();
    m.stairStyles[DEFAULT_STAIR_STYLE_ID].home.breakLine = false;
    const groups = stairGroups(m);
    // whole, walking line, head
    expect(groups).toHaveLength(3);
    expect(groups.every((g) => g.dash === null)).toBe(true);
  });

  it('takes the break height from the view: a higher cut moves the break up the flight', () => {
    const low = stairGroups(sample().m).find((g) => g.weight === 0.25 && g.segments.length === 1)!;
    const high = stairGroups(sample(LEVEL_0_ID, { cutHeight: 2_000 }).m).find(
      (g) => g.weight === 0.25 && g.segments.length === 1,
    )!;
    expect(high.segments[0][0]).toBeGreaterThan(low.segments[0][0] + 5);
  });

  it('a filled arrow head prints as one filled path', () => {
    const { m } = sample();
    const before = fillCount(m);
    m.stairStyles[DEFAULT_STAIR_STYLE_ID].arrow.head = 'filled';
    expect(fillCount(m)).toBe(before + 1);
    // lower, upper, break, walking line: the head is the fill, with no stroke group.
    expect(stairGroups(m)).toHaveLength(4);
  });

  it('prints the stroke colour and weight of the pens the style names', () => {
    const { m } = sample();
    m.pens['pen-red'] = { id: 'pen-red', name: 'Red', color: '#ff0000', weight: 0.5 };
    m.stairStyles[DEFAULT_STAIR_STYLE_ID].breakStroke = { penId: 'pen-red' };
    const red = stairGroups(m).filter((g) => g.color === '#ff0000');
    expect(red).toHaveLength(1);
    expect(red[0].weight).toBe(0.5);
    expect(red[0].segments).toHaveLength(1);
  });
});

describe('the storey a stair arrives at', () => {
  it('does not print the stair by default', () => {
    expect(stairGroups(sample(LEVEL_1).m)).toHaveLength(0);
  });

  it('prints it once the style shows the storey above: upper part, break, walking line, head', () => {
    const { m } = sample(LEVEL_1);
    m.stairStyles[DEFAULT_STAIR_STYLE_ID].showAbove = true;
    const groups = stairGroups(m);
    expect(groups).toHaveLength(4);
    expect(groups.map((g) => g.weight)).toEqual([0.25, 0.25, 0.13, 0.13]);
    expect(groups.every((g) => g.dash === null)).toBe(true);
  });

  it('breaks at the same plan position as on the home storey', () => {
    const home = stairGroups(sample().m).find((g) => g.weight === 0.25 && g.segments.length === 1)!;
    const { m } = sample(LEVEL_1);
    m.stairStyles[DEFAULT_STAIR_STYLE_ID].showAbove = true;
    const above = stairGroups(m).find((g) => g.segments.length === 1 && g.weight === 0.25)!;
    expect(above.segments[0]).toEqual(home.segments[0]);
  });

  it('never prints two storeys up', () => {
    const { m } = sample('level-2');
    m.levels['level-2'] = { id: 'level-2', name: 'Level 2', elevation: 6_000 };
    createWall(m, [[0, -2_000], [6_000, -2_000]], 'W2', { thickness: 200, levelId: 'level-2' });
    m.stairStyles[DEFAULT_STAIR_STYLE_ID].showAbove = true;
    expect(stairGroups(m)).toHaveLength(0);
  });
});

describe('a hidden stair does not print', () => {
  it('on a layer the view hides', () => {
    const { m, stairId } = sample(LEVEL_0_ID, { hiddenLayers: ['L1'] });
    m.layers.L1 = { ...Object.values(m.layers)[0], id: 'L1', name: 'Stairs' };
    expect(stairGroups(m)).toHaveLength(5);
    m.stairs![stairId].layerId = 'L1';
    expect(stairGroups(m)).toHaveLength(0);
    expect(pdfText(m)).toBe(pdfText(withoutStairs(m)));
  });

  it('with a renovation status the view filter hides', () => {
    const { m, stairId } = sample(LEVEL_0_ID, { renovationFilterId: 'rf-new' });
    m.renovationFilters['rf-new'] = {
      id: 'rf-new',
      name: 'New work',
      perStatus: { existing: 'show', demolition: 'hide', proposed: 'show' },
    };
    expect(stairGroups(m)).toHaveLength(5);
    m.stairs![stairId].renovation = 'demolition';
    expect(stairGroups(m)).toHaveLength(0);
    expect(pdfText(m)).toBe(pdfText(withoutStairs(m)));
  });
});

describe('a stair prints in the PDF', () => {
  it('strokes the break at 0.25 mm and dashes the part above it', () => {
    const { m } = sample();
    const base = pdfText(withoutStairs(m));
    const text = pdfText(m);
    expect(base).not.toContain(DASHED_OP);
    expect(text).toContain(DASHED_OP);
    expect(text).toContain(`${(0.13 * MM2PT).toFixed(3)} w`);
    expect(text.length).toBeGreaterThan(base.length);
  });

  it('prints nothing of the stair on the arrival storey until the style shows it there', () => {
    const { m } = sample(LEVEL_1);
    expect(pdfText(m)).toBe(pdfText(withoutStairs(m)));
    m.stairStyles[DEFAULT_STAIR_STYLE_ID].showAbove = true;
    expect(pdfText(m).length).toBeGreaterThan(pdfText(withoutStairs(m)).length);
  });

  it('fills a filled arrow head', () => {
    const { m } = sample();
    expect(pdfText(m)).not.toContain('h f');
    m.stairStyles[DEFAULT_STAIR_STYLE_ID].arrow.head = 'filled';
    expect(pdfText(m)).toContain('h f');
  });

  it('leaves the stroke state solid for what prints after the stair', () => {
    const { m } = sample();
    const text = pdfText(m);
    const after = text.slice(text.lastIndexOf(DASHED_OP) + DASHED_OP.length);
    expect(after).toContain('[] 0 d 0 J');
  });
});
