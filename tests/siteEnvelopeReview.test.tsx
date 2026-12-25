// @vitest-environment jsdom
/**
 * Planning envelope review fixes (S3, PR #81):
 *  - the terrain sampler is indexed, so breach detection on a surveyed TIN
 *    stays fast on every elevation rebuild;
 *  - an Add/Subtract reshape of the lot keeps each setback on its edge;
 *  - with every terrain marked finished the height plane still draws;
 *  - the Site card and the "Ground at" field live in the per-kind panels.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, it, expect } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  emptyModel,
  insertEnvelopeDemo,
  envelopeDemoGround,
  buildSectionScene,
  setbackLines,
  applyRegionBoolean,
  terrainElevationSampler,
  naturalGroundSampler,
  serializeModel,
  HEIGHT_PLANE_INK,
  type SceneModel,
  type Terrain,
} from '../src/core/index';
import { useStore } from '../src/state/store';
import { terrainPanel } from '../src/ui/panels/kinds/GroupTerrainPanels';
import { sectionLinePanel } from '../src/ui/panels/kinds/SectionLinePanel';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

/** The envelope demo with a 69 x 69 grid of spot points on the site (about 10k triangles). */
const surveyed = (): { m: SceneModel; siteId: string; elevationIds: string[] } => {
  const m = emptyModel();
  const { siteId, elevationIds } = insertEnvelopeDemo(m);
  const t = m.terrains[siteId];
  // Inside the lot's inner rectangle (x -2900..19900, y -7900..17900).
  for (let i = 0; i < 69; i++)
    for (let j = 0; j < 69; j++) {
      const x = -2800 + (i * 22600) / 68;
      const y = -7800 + (j * 25600) / 68;
      const id = `sp${i}_${j}`;
      t.points[id] = { id, position: [x, y, envelopeDemoGround(y)] };
    }
  return { m, siteId, elevationIds };
};

describe('indexed terrain sampler', () => {
  it('reads the same ground as the surface it indexes', () => {
    const { m } = surveyed();
    const z = terrainElevationSampler(m, (t) => t.ground !== 'finished');
    for (const [x, y] of [
      [0, 0],
      [10000, 5000],
      [-2000, 17000],
      [19000, -7000],
      [12345.6, 9876.5],
    ] as [number, number][])
      expect(z([x, y])).toBeCloseTo(envelopeDemoGround(y), 3);
    expect(z([-50000, 0])).toBeNull();
  });

  it('answers 20k reads on a 10k-triangle terrain fast (one read per body vertex)', { retry: 3 }, () => {
    const { m } = surveyed();
    const z = naturalGroundSampler(m);
    z([0, 0]); // triangulate once
    // The quickest of a few rounds: one round alone also counts the time other processes took.
    let ms = Infinity;
    for (let round = 0; round < 8 && ms >= 100; round++) {
      const t0 = performance.now();
      let n = 0;
      for (let i = 0; i < 20000; i++) if (z([-2800 + (i % 200) * 110, -7800 + Math.floor(i / 200) * 250]) !== null) n++;
      ms = Math.min(ms, performance.now() - t0);
      expect(n).toBe(20000);
    }
    // A linear scan is 20k x 9.5k triangle tests (about 0.9 s here); the grid about 7 ms.
    expect(ms).toBeLessThan(100);
  });

  it('builds an elevation with the height plane on a surveyed terrain quickly', { retry: 3 }, () => {
    const { m } = surveyed();
    const line = Object.values(m.sectionLines).find((l) => l.marker === 'elevation')!;
    // The quickest of a few rounds, as above: it takes about 13 ms, and one round
    // alone failed at 1.4 s when other work held the machine.
    let scene = buildSectionScene(m, line); // warms the terrain cache
    let ms = Infinity;
    for (let round = 0; round < 8 && ms >= 1000; round++) {
      const t0 = performance.now();
      scene = buildSectionScene(m, line);
      ms = Math.min(ms, performance.now() - t0);
    }
    expect(scene.envelope?.lines.some((l) => l.color === HEIGHT_PLANE_INK && l.dash)).toBe(true);
    expect(ms).toBeLessThan(1000);
  });
});

describe('setbacks through a boundary reshape', () => {
  const lot = (): SceneModel => {
    const m = emptyModel();
    const t: Terrain = {
      id: 'lot',
      name: 'Lot',
      boundary: [
        [0, 0, 0],
        [20000, 0, 0],
        [20000, 30000, 0],
        [0, 30000, 0],
      ],
      points: {},
      contours: {},
      regions: {},
      envelope: { edges: [{ role: 'front', distance: 6000 }, null, { role: 'rear', distance: 3000 }] },
    };
    m.terrains.lot = t;
    return m;
  };

  it('keeps the rear line on the rear edge after an Add on the east edge', () => {
    const m = lot();
    const bump: [number, number][] = [
      [19000, 10000],
      [23000, 10000],
      [23000, 12000],
      [19000, 12000],
    ];
    expect(applyRegionBoolean(m, { kind: 'terrain', id: 'lot' }, 'add', bump).ok).toBe(true);
    const t = m.terrains.lot;
    expect(t.boundary.length).toBe(8);
    const lines = setbackLines(t);
    const rear = lines.filter((l) => l.role === 'rear');
    const front = lines.filter((l) => l.role === 'front');
    expect(rear).toHaveLength(1);
    expect(front).toHaveLength(1);
    for (const [a, b] of rear[0].segments) {
      expect(a[1]).toBeCloseTo(27000, 3);
      expect(b[1]).toBeCloseTo(27000, 3);
    }
    for (const [a, b] of front[0].segments) {
      expect(a[1]).toBeCloseTo(6000, 3);
      expect(b[1]).toBeCloseTo(6000, 3);
    }
    // The bump's own edges carry nothing.
    expect(t.envelope!.edges!.filter((e) => e).length).toBe(2);
  });

  it('splits a setback across both halves of a notched edge', () => {
    const m = lot();
    const notch: [number, number][] = [
      [8000, -1000],
      [12000, -1000],
      [12000, 2000],
      [8000, 2000],
    ];
    expect(applyRegionBoolean(m, { kind: 'terrain', id: 'lot' }, 'subtract', notch).ok).toBe(true);
    const fronts = m.terrains.lot.envelope!.edges!.filter((e) => e?.role === 'front');
    expect(fronts).toHaveLength(2);
    expect(m.terrains.lot.envelope!.edges!.filter((e) => e?.role === 'rear')).toHaveLength(1);
  });
});

describe('a site whose only terrain is finished', () => {
  it('still draws the height plane from that terrain', () => {
    const m = emptyModel();
    const { siteId, padId } = insertEnvelopeDemo(m);
    delete m.terrains[padId];
    m.terrains[siteId].ground = 'finished';
    expect(naturalGroundSampler(m)([0, 0])).toBeCloseTo(envelopeDemoGround(0), 6);
    const line = Object.values(m.sectionLines).find((l) => l.marker === 'elevation')!;
    const env = buildSectionScene(m, line).envelope!;
    expect(env.lines.some((l) => l.color === HEIGHT_PLANE_INK && l.dash)).toBe(true);
  });
});

describe('per-kind Properties panels', () => {
  it('shows the Site card for a terrain and Ground at with Face for an elevation', () => {
    const m = emptyModel();
    const { siteId } = insertEnvelopeDemo(m);
    useStore.getState().loadJson(serializeModel(m));
    const model = useStore.getState().model;
    const terrain = terrainPanel;
    expect(terrain.slots(model, siteId, { isRevolveSpace: false, isEditorSpace: false })).toContain('head');
    render(<terrain.Panel id={siteId} slot="head" ctx={{ isRevolveSpace: false, isEditorSpace: false }} />);
    expect(screen.getByLabelText('Max height')).toBeTruthy();
    cleanup();

    const elev = Object.values(model.sectionLines).find((l) => l.marker === 'elevation')!;
    const section = sectionLinePanel;
    render(<section.Panel id={elev.id} slot="head" ctx={{ isRevolveSpace: false, isEditorSpace: false }} />);
    expect(screen.getByLabelText('Ground at')).toBeTruthy();
    fireEvent.click(screen.getByText('Face'));
    const groundAt = useStore.getState().model.sectionLines[elev.id].groundAt;
    expect(typeof groundAt).toBe('number');
  });
});
