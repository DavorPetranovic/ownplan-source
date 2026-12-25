/**
 * Turned stairs in the other views (gap G06): a section through an L stair's
 * first flight and landing cuts every part into closed regions; the plan cut
 * gets a break on the first flight; the sheet prints the plan symbol in SVG and
 * PDF with the same five stroke groups as a straight flight.
 */
import { describe, expect, it } from 'vitest';
import {
  createStair,
  createWall,
  emptyModel,
  resolveStair,
  sheetToSvg,
  sheetsToPdf,
  LEVEL_0_ID,
  type SceneModel,
  type SectionLine,
} from '../src/core/index';
import { buildSectionScene } from '../src/core/view/sectionScene';

const RISE = 2_975;

const model = (builder: string, params: Record<string, unknown> = {}): { m: SceneModel; id: string } => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: RISE };
  const id = createStair(m, { position: [10_000, 5_000], rotation: 0, builder, params, levelId: LEVEL_0_ID });
  return { m, id };
};

/** Along the first flight's centre line, through the landing: h = x - 9000. */
const LINE: SectionLine = { id: 's1', name: 'S-01', a: [9_000, 5_000], b: [16_000, 5_000], side: 1, viewId: 'v1' };

const cutsOf = (m: SceneModel, id: string) => buildSectionScene(m, LINE).cuts.filter((c) => c.solidId.split('#')[0] === id);

describe('turned stairs in section', () => {
  for (const [builder, params] of [
    ['quarter', {}],
    ['quarter', { turnType: 'winders' }],
    ['half', {}],
  ] as const) {
    it(`${builder} ${JSON.stringify(params)}: one job per part, closed regions only`, () => {
      const { m, id } = model(builder, params);
      const cuts = cutsOf(m, id);
      expect(cuts.map((c) => c.solidId)).toEqual([`${id}#0`, `${id}#1`, `${id}#2`]);
      for (const c of cuts) {
        expect(c.chains).toEqual([]);
        expect(c.regions.length).toBeGreaterThan(0);
      }
      // The cut reaches the arrival level only past the turn; the plates reach the landing.
      const top = Math.max(...cuts[1].regions.flatMap((r) => r.outer.map((p) => p[1])));
      expect(top).toBeGreaterThan(RISE / 3);
    });
  }

  it("the L landing's tread plate is cut at the landing level, 900 long", () => {
    const { m, id } = model('quarter');
    const treads = cutsOf(m, id)[1].regions.map((r) => r.outer);
    const zL = 9 * 175;
    const landing = treads.find((ring) => ring.some((p) => Math.abs(p[1] - zL) < 0.01) && Math.max(...ring.map((p) => p[0])) - Math.min(...ring.map((p) => p[0])) > 800);
    expect(landing).toBeDefined();
    const xs = landing!.map((p) => p[0]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(900, 2);
  });
});

describe('turned stairs in print', () => {
  const sheet = (builder: string, params: Record<string, unknown> = {}): SceneModel => {
    const { m } = model(builder, params);
    createWall(m, [[0, -2_000], [6_000, -2_000]], 'W0', { thickness: 200, levelId: LEVEL_0_ID });
    m.views.v1 = { id: 'v1', name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
    m.sheets['sheet-1'] = {
      id: 'sheet-1',
      name: 'A-101',
      size: 'A1',
      viewports: { vp1: { id: 'vp1', viewId: 'v1', sheetRect: { x: 20, y: 60, w: 500, h: 350 } } },
      titleBlock: { project: 'Test', drawingNo: 'A-101' },
    };
    return m;
  };
  const GROUP = /<g stroke="([^"]+)" stroke-width="([^"]+)" fill="none"([^>]*)><path d="([^"]*)"\/><\/g>/g;
  const groups = (m: SceneModel): string[] => [...sheetToSvg(m, 'sheet-1').matchAll(GROUP)].map((g) => g[0]);
  const stairGroups = (m: SceneModel): string[] => {
    const base = new Set(groups({ ...m, stairs: {} }));
    return groups(m).filter((g) => !base.has(g));
  };

  for (const [builder, params] of [
    ['quarter', {}],
    ['quarter', { turnType: 'winders', direction: 'right' }],
    ['half', {}],
  ] as const) {
    it(`${builder} ${JSON.stringify(params)}: lower, upper, break, walking line and head in SVG and PDF`, () => {
      const m = sheet(builder, params);
      expect(stairGroups(m)).toHaveLength(5);
      const pdf = (x: SceneModel) => new TextDecoder('latin1').decode(sheetsToPdf(x, ['sheet-1']));
      expect(pdf(m).length).toBeGreaterThan(pdf({ ...m, stairs: {} }).length);
    });
  }

  it('the walking line follows the turn: an L prints more walk segments than a straight flight', () => {
    const { m, id } = model('quarter', { turnType: 'winders' });
    expect(resolveStair(m, m.stairs![id]).plan.walk!.length).toBeGreaterThan(10);
  });
});
