// @vitest-environment jsdom
/** Below ground in sections and elevations: the filled bodies of the drawing's own view, saved sections, and the control. */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  addInteriorElevation,
  assembleSectionDrawing,
  buildSectionScene,
  createPolygonProfile,
  emptyModel,
  noGroundReason,
  sectionBodiesShown,
  type SceneModel,
  type SectionLine,
} from '@core/index';
import { useStore } from '@state/store';
import { sectionLinePanel } from '@ui/panels/kinds/SectionLinePanel';
import { ViewRail } from '@ui/panels/DocRail';
import type { Vec2 } from '../src/core/geometry/vec2';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
/** The land: it falls from 1000 at the back (y 10000) to -1000 at the street, and a little from left to right. */
const landAt = (x: number, y: number): number => y / 10 - x / 50;
const site = (): SceneModel => {
  const m = emptyModel();
  m.terrains.t1 = {
    id: 't1',
    name: 'Ground',
    boundary: rect(-5000, -10000, 15000, 10000).map(([x, y]) => [x, y, landAt(x, y)] as [number, number, number]),
    points: {},
    contours: {},
    regions: {},
  };
  const box = (id: string, r: [number, number, number, number], z0: number, z1: number): void => {
    m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId: createPolygonProfile(m, rect(...r), id), holeProfileIds: [], height: z1 - z0, baseOffset: z0 } as never;
  };
  box('house', [0, 0, 10000, 6000], -2500, 3000); // with its cellar
  box('foot', [4000, 2000, 4400, 2400], -3500, -2600); // all of it in the ground
  box('wall', [-2000, -3000, 8000, -2800], -1800, 300); // a retaining wall before the face
  box('steps', [3000, -5000, 5000, -3500], -1500, -100);
  return m;
};
const south = (more: Partial<SectionLine> = {}): SectionLine =>
  ({ id: 'l', name: 'South', a: [-3000, -9000], b: [13000, -9000], side: 1, viewId: 'v', marker: 'elevation', groundAt: 9000, ...more }) as SectionLine;
/** A section through the middle of the site, looking at the house from before it. */
const cut = (more: Partial<SectionLine> = {}): SectionLine => ({ id: 'l', name: 'A', a: [-3000, -1000], b: [13000, -1000], side: 1, viewId: 'v', ...more }) as SectionLine;

type Body = { positions: Float32Array; indices: Uint32Array };
/** The area of a body's front (seen in the drawing) and its corners, triangle by triangle. */
const triangles = ({ positions: p, indices: ix }: Body): [number, number, number][][] =>
  Array.from({ length: ix.length / 3 }, (_, t) => [0, 1, 2].map((k) => [0, 1, 2].map((c) => p[ix[t * 3 + k] * 3 + c]) as [number, number, number]));
const area = (b: Body): number => triangles(b).reduce((s, [a, c, d]) => s + Math.abs((c[0] - a[0]) * (d[1] - a[1]) - (d[0] - a[0]) * (c[1] - a[1])) / 2, 0);
const shown = (m: SceneModel, line: SectionLine, id: string): Body => sectionBodiesShown(m, line, buildSectionScene(m, line)).find((b) => b.solidId === id)!.body;
const all = (m: SceneModel, line: SectionLine, id: string): Body => buildSectionScene(m, line).bodies.find((b) => b.solidId === id)!.body;

describe('the filled bodies of an elevation that hides what lies below the ground', () => {
  const hidden = south({ belowGround: 'hidden' });
  // The line starts at x -3000 and looks north: x = h - 3000, y = w - 9000.
  const face = (h: number): number => landAt(h - 3000, 0);
  const own = (h: number, w: number): number => landAt(h - 3000, w - 9000);

  it('end at the ground line of the face: the cellar is cut, a footing is gone, the house above stays whole', () => {
    const m = site();
    const body = shown(m, hidden, 'house');
    for (const [h, v] of triangles(body).flat()) expect(v).toBeGreaterThan(face(h) - 1);
    // Front and back, from the sloping line up to 3000.
    expect(area(body)).toBeCloseTo(2 * (10000 * 3000 + (10000 * 10000) / 50 / 2), -4);
    expect(shown(m, hidden, 'foot').indices).toHaveLength(0);
  });

  it('a retaining wall and steps before the face go down to the ground at their own place', () => {
    const m = site();
    for (const id of ['wall', 'steps']) {
      const corners = triangles(shown(m, hidden, id)).flat();
      for (const [h, v, w] of corners) expect(v).toBeGreaterThan(Math.min(face(h), own(h, w)) - 5);
      expect(Math.min(...corners.map(([h, v, w]) => v - own(h, w)))).toBeLessThan(5);
    }
    // The front of the wall, 10000 long, from the land at y -3000 (less 1 mm) to 300; its back the same from y -2800.
    const front = (y: number): number => 10000 * 300 - (10000 * (landAt(-2000, y) + landAt(8000, y))) / 2;
    expect(area(shown(m, hidden, 'wall')) / (front(-3000) + front(-2800))).toBeCloseTo(1, 2);
  });

  it('a strip of the land before the face goes with its lines', () => {
    for (const [h, v] of triangles(shown(site(), hidden, 't1')).flat()) expect(v).toBeGreaterThan(face(h) - 1);
  });

  it('are the very same bodies where the elevation shows all, or stands on no terrain', () => {
    const m = site();
    expect(shown(m, south(), 'house')).toBe(all(m, south(), 'house'));
    m.terrains = {};
    expect(shown(m, hidden, 'house')).toBe(all(m, hidden, 'house'));
  });
});

describe('sections', () => {
  const beyond = new Float32Array([6000, -2500, 6000, 3000]);
  const lowest = (line: SectionLine): number => {
    const m = site();
    return Math.min(...assembleSectionDrawing(buildSectionScene(m, line), m, beyond)!.beyond.flat().map((p) => p[1]));
  };

  it('a saved one shows what stands beyond below the ground, lines and bodies', () => {
    expect(lowest(cut())).toBe(-2500);
    const m = site();
    expect(shown(m, cut(), 'house')).toBe(all(m, cut(), 'house'));
  });

  it('a hidden one ends both at the ground it cuts', () => {
    const line = cut({ belowGround: 'hidden' });
    expect(lowest(line)).toBeCloseTo(landAt(3000, -1000), 3);
    const m = site();
    for (const [h, v] of triangles(shown(m, line, 'house')).flat()) expect(v).toBeGreaterThan(landAt(h - 3000, -1000) - 1);
    expect(shown(m, line, 'foot').indices).toHaveLength(0);
  });

  it('a new section and a new interior elevation hide it', () => {
    const s = () => useStore.getState();
    s().startSectionLine();
    s().placeSectionPoint([0, 0]);
    s().placeSectionPoint([5000, 0]);
    expect(Object.values(s().model.sectionLines).map((l) => l.belowGround)).toEqual(['hidden']);
    const m = emptyModel();
    let n = 0;
    const id = addInteriorElevation(m, [0, 0], [0, 1000], Object.keys(m.levels)[0], { makeId: (p) => `${p}${++n}` });
    expect(m.sectionLines[id!].belowGround).toBe('hidden');
  });
});

describe('the Below ground control', () => {
  const open = (line: SectionLine, change?: (m: SceneModel) => void): void => {
    const m = site();
    change?.(m);
    m.sectionLines.l = line;
    m.views.v = { id: 'v', name: line.name, kind: 'section', scale: 100, sectionLineId: 'l' };
    useStore.setState({ model: m });
  };
  const field = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Below ground' });

  for (const line of [south(), cut(), cut({ marker: 'interior' })])
    it(`stands on the marker and on the view of ${line.marker ?? 'a section'}`, () => {
      open(line);
      const Panel = sectionLinePanel.Panel;
      const marker = render(<Panel id="l" slot="head" ctx={{ isRevolveSpace: false, isEditorSpace: false }} />);
      expect(field().value).toBe('shown');
      marker.unmount();
      render(<ViewRail viewId="v" />);
      fireEvent.change(field(), { target: { value: 'hidden' } });
      expect(useStore.getState().model.sectionLines.l.belowGround).toBe('hidden');
      expect(field().value).toBe('hidden');
      fireEvent.change(field(), { target: { value: 'shown' } });
      expect(useStore.getState().model.sectionLines.l).not.toHaveProperty('belowGround');
    });

  it('is off, with the reason, where there is no ground to hide anything', () => {
    open(south(), (m) => void (m.terrains = {}));
    render(<ViewRail viewId="v" />);
    expect(field().disabled).toBe(true);
    expect(field().selectedOptions[0].textContent).toBe('No terrain');
    expect(field().title).toBe('No terrain where this elevation reads its ground line, so there is nothing to hide');
    const m = site();
    expect(noGroundReason(m, south())).toBeNull();
    expect(noGroundReason(m, south({ groundAt: 30000 }))?.short).toBe('No terrain');
    expect(noGroundReason(m, cut())).toBeNull();
    expect(noGroundReason(m, cut({ a: [0, -20000], b: [5000, -20000] }))?.full).toBe('This section cuts no terrain, so there is nothing to hide');
    m.terrains.t1.sectionDisplay = { poche: 'none' } as never;
    expect(noGroundReason(m, cut())).toEqual({ short: 'Terrain: line', full: 'The terrain is drawn as a line in sections, without a fill, so it hides nothing' });
    expect(noGroundReason(m, south())).toBeNull();
  });
});
