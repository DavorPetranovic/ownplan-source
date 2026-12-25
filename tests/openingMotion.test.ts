// @vitest-environment jsdom
/**
 * Doors and windows as object types (v81): the motion analysis
 * (openingObjects/motion.ts). Every catalog type is evaluated closed, at
 * OpenAngle 90 and slid by OpenSlide, and its moving parts grouped into
 * operable panels: side-hung leaves and casements turn about a vertical line,
 * awning sashes about a horizontal line at their top, sliders translate along
 * X, double-hung sashes along Z. Types with nothing that moves give no panels.
 */
import { catalogOpeningModel } from './helpers/catalogFlex'; // first: loads the indexedDB stub
import { describe, expect, it } from 'vitest';
import {
  deriveOpeningMotion,
  openingHostFrame,
  openingTypeMotion,
  partMotion,
  rigidFit,
  slideProbe,
  type MeshData,
  type OperablePanel,
} from '@core/index';
import type { OpeningTypeDefinition } from '@state/slices/openingCatalog/kit';
import { catalogDefinitions } from '@state/slices/openingCatalog';

const DEFS = catalogDefinitions().filter((d) => d.kind !== 'skylight');

/** The panels of a catalog type placed at its nominal size (or with `values`). */
const panelsOf = (def: OpeningTypeDefinition, values?: Record<string, number>): OperablePanel[] => {
  const { m, o, type } = catalogOpeningModel(def, values ? { values } : {});
  const f = openingHostFrame(m, o)!;
  return openingTypeMotion(type, { width: f.width, height: f.height, thickness: f.thickness }, o.values, m.parameters).panels;
};

const byId = (id: string): OpeningTypeDefinition => {
  const d = DEFS.find((x) => x.id === id);
  if (!d) throw new Error(`no catalog type ${id}`);
  return d;
};

/** What every catalog type must derive: the panel kinds in order along the opening, then up. */
const EXPECTED: Record<string, string[]> = {
  'door-dutch-stable': ['turn-v', 'turn-v'], // bottom and top leaf: one hinge, two panels
  'door-entry-sidelights-transom': ['turn-v', 'turn-v'],
  'door-flush-grooved': ['turn-v'],
  'door-french-pair': ['turn-v', 'turn-v'],
  'door-half-glazed-9-lite': ['turn-v'],
  'door-ledged-braced': ['turn-v'],
  'door-louvre': ['turn-v'],
  'door-modern-strips-sidelights': ['turn-v'],
  'door-six-panel': ['turn-v'],
  'door-sliding-patio': ['slide-x'],
  'window-awning-over-fixed': ['turn-h', 'turn-h'],
  'window-casement-pair-open': ['turn-v', 'turn-v'],
  'window-four-bay-transom': [],
  'window-louvre-glass': [],
  'window-sash-six-over-six': ['slide-z'],
  'window-sash-with-shutters': ['slide-z'],
  'window-sliding-two-panel': ['slide-x'],
  'window-storefront-grid': [],
  'window-curtain-wall-grid': [],
  'window-timber-two-light-bars': ['turn-v', 'turn-v'],
  'window-twin-double-hung': ['slide-z', 'slide-z'],
};

describe('every catalog type derives its operable panels from its 3D', () => {
  for (const def of DEFS) {
    it(`${def.id}`, () => {
      const panels = panelsOf(def);
      const got = panels.map((p) => p.kind);
      console.log(`${def.id}: ${panels.map((p) => `${p.kind}${p.hung ? ` ${p.hung}` : ''}${p.travel ? ` travel ${p.travel}` : ''} side ${p.openSide} x ${p.face.x.map(Math.round).join('..')} z ${p.face.z.map(Math.round).join('..')}`).join(' | ') || 'none'}`);
      expect(EXPECTED[def.id], `${def.id} is missing from the expected table`).toBeDefined();
      expect(got).toEqual(EXPECTED[def.id]);
      for (const p of panels) {
        expect(p.partKeys.length).toBeGreaterThan(0);
        expect(p.face.x[1]).toBeGreaterThan(p.face.x[0]);
        expect(p.face.z[1]).toBeGreaterThan(p.face.z[0]);
        // Leaves, casements and sashes open toward the swing side (+Y); slides have none.
        expect(p.openSide).toBe(p.kind.startsWith('slide') ? 0 : 1);
      }
    });
  }
});

describe('panel details', () => {
  it('a single door hangs its leaf on the hinge edge at the start side', () => {
    const [leaf] = panelsOf(byId('door-six-panel'));
    expect(leaf.hingeEdge).toBe(leaf.face.x[0]);
    expect(Math.abs(leaf.hinge![0] - leaf.face.x[0])).toBeLessThan(1);
    expect(Math.abs(leaf.angle! - Math.PI / 2)).toBeLessThan(1e-3);
  });

  it('a French pair hangs one leaf on each jamb, turning opposite ways', () => {
    const [a, b] = panelsOf(byId('door-french-pair'));
    expect(a.hingeEdge).toBe(a.face.x[0]);
    expect(b.hingeEdge).toBe(b.face.x[1]);
    expect(Math.sign(a.angle!)).toBe(-Math.sign(b.angle!));
  });

  it('the awning sashes hang from their tops, one per bay, turned up to the OpenAngle limit', () => {
    const panels = panelsOf(byId('window-awning-over-fixed'));
    expect(panels).toHaveLength(2);
    for (const p of panels) {
      expect(p.hung).toBe('awning');
      expect(p.hingeEdge).toBe(p.face.z[1]);
      expect(Math.abs(p.hinge![1] - p.face.z[1])).toBeLessThan(1);
      // OpenAngle is capped at 45: the probe of 90 turns it 45.
      expect(Math.abs(Math.abs(p.angle!) - Math.PI / 4)).toBeLessThan(1e-3);
    }
    expect(panels[0].face.x[1]).toBeLessThan(panels[1].face.x[0]);
  });

  it('the patio door slides its panel toward x = 0 on the interior track; the sliding window to +X', () => {
    const [patio] = panelsOf(byId('door-sliding-patio'));
    expect(patio.travel).toBe(-1);
    expect(patio.face.y[1]).toBeLessThan(0);
    const [win] = panelsOf(byId('window-sliding-two-panel'));
    expect(win.travel).toBe(1);
    expect(win.face.x[0]).toBeLessThan(400);
  });

  it('double-hung sashes slide up, the twin one per bay', () => {
    for (const id of ['window-sash-six-over-six', 'window-sash-with-shutters', 'window-twin-double-hung']) {
      const panels = panelsOf(byId(id));
      for (const p of panels) expect(p.travel, id).toBe(1);
    }
    const [l, r] = panelsOf(byId('window-twin-double-hung'));
    expect(l.face.x[1]).toBeLessThan(r.face.x[0]);
  });

  it('the patio panel carries its handle', () => {
    const def = byId('door-sliding-patio');
    const { type } = catalogOpeningModel(def);
    const [p] = panelsOf(def);
    const names = p.partKeys.map((k) => type.def.extrusions[k.split('#')[0].split(':')[0]]?.name);
    expect(names).toEqual(expect.arrayContaining(['Handle', 'Sliding Glass', 'Sliding Stile Outer']));
    expect(names).not.toContain('Fixed Glass Upper');
  });

  it('the probe slides by min(300, Width / 4)', () => {
    expect(slideProbe(1830)).toBe(300);
    expect(slideProbe(800)).toBe(200);
  });
});

describe('part motion primitives', () => {
  const box = (dx = 0, dy = 0, dz = 0): MeshData => {
    const pts: number[] = [];
    for (const x of [0, 800]) for (const y of [0, 40]) for (const z of [0, 2000]) pts.push(x + dx, y + dy, z + dz);
    return { positions: new Float32Array(pts), indices: new Uint32Array(0) };
  };
  const turned = (m: MeshData, f: (p: [number, number, number]) => [number, number, number]): MeshData => {
    const out = new Float32Array(m.positions.length);
    for (let i = 0; i < out.length; i += 3) out.set(f([m.positions[i], m.positions[i + 1], m.positions[i + 2]]), i);
    return { positions: out, indices: m.indices };
  };
  it('classifies still, slides, vertical turns, horizontal turns and other motions', () => {
    const b = box();
    expect(partMotion(b, b).kind).toBe('static');
    const s = partMotion(b, box(-250));
    expect(s.kind).toBe('slide');
    const v = partMotion(b, turned(b, ([x, y, z]) => [-y, x, z]));
    expect(v).toMatchObject({ kind: 'turn' });
    expect(Math.abs((v as { angle: number }).angle - Math.PI / 2)).toBeLessThan(1e-6);
    const h = partMotion(b, turned(b, ([x, y, z]) => [x, y * Math.cos(0.3) - (z - 2000) * Math.sin(0.3), 2000 + y * Math.sin(0.3) + (z - 2000) * Math.cos(0.3)]));
    expect(h).toMatchObject({ kind: 'tilt' });
    expect((h as { axis: [number, number] }).axis[1]).toBeCloseTo(2000, 3);
    expect(partMotion(b, turned(b, ([x, y, z]) => [x * 1.1, y, z])).kind).toBe('other');
  });

  it('a slide on a slant is no panel', () => {
    const part = { key: 'a', mesh: box(), color: '#000', metalness: 0, roughness: 0.9, opacity: 1 };
    const moved = { ...part, mesh: box(100, 0, 100) };
    expect(deriveOpeningMotion([part], null, [moved]).panels).toEqual([]);
  });

  it('rigidFit carries any point of a part with it', () => {
    const b = box();
    const t = turned(b, ([x, y, z]) => [10 - y, 20 + x, z + 5]);
    const fit = rigidFit(b, t)!;
    const p = fit([400, 20, 1000]);
    expect(p[0]).toBeCloseTo(-10, 4);
    expect(p[1]).toBeCloseTo(420, 4);
    expect(p[2]).toBeCloseTo(1005, 4);
  });
});
