// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * G34 review fixes (PR #94): arc-aware offset corners, two-arc circles,
 * sweeps and lofts as solid-op operators, a running Offset ending on another
 * pick, region combine across storeys, and the 3D front-face test with fat
 * edge lines in the scene.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import {
  emptyModel,
  createFilledRegion,
  createOpenPathProfile,
  createPolygonProfile,
  createSweep,
  applyOffset,
  offsetPath,
  profileEdges,
  filledRegionRings,
  combineRegions,
  combineRefusal,
} from '@core/index';
import { arcFromChord } from '@core/geometry/arc';
import { type Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';
import { isFrontHit } from '../src/render/scene3d/frontFace';
import { addBlock, rect } from './terrainSolid.helpers';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const square = (x: number, y: number, w: number): Vec2[] => [
  [x, y],
  [x + w, y],
  [x + w, y + w],
  [x, y + w],
];

const near = (a: number[], b: number[], digits = 6) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));

describe('offset corners with arcs', () => {
  it('a line meeting an arc at a kink keeps the arc concentric', () => {
    // East along y=0, then a CCW quarter arc about the origin (r = 1000) at a 90 degree kink.
    const out = offsetPath({ points: [[0, 0], [1000, 0], [0, 1000]], sweeps: [0, Math.PI / 2], closed: false }, 200)!;
    expect(out).not.toBeNull();
    near(out.points[0], [0, 200]);
    // The offset line y = 200 meets the r = 800 circle at x = sqrt(800^2 - 200^2).
    near(out.points[1], [Math.sqrt(800 * 800 - 200 * 200), 200], 4);
    const g = arcFromChord(out.points[1], out.points[2], out.sweeps[1])!;
    near(g.center, [0, 0], 4);
    expect(g.radius).toBeCloseTo(800, 4);
  });

  it('a tangent line-to-arc join is unchanged by the corner rule', () => {
    const out = offsetPath({ points: [[0, 0], [1000, 0], [1000, 1000]], sweeps: [0, Math.PI], closed: false }, 100)!;
    expect(out.sweeps[1]).toBeCloseTo(Math.PI, 9);
    near(out.points[1], [1000, 100]);
  });

  it('a closed outline of two arcs (a circle) offsets outward and inward', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[0, 0], [1000, 0]], 'circle', undefined, [Math.PI, Math.PI]);
    const fr = createFilledRegion(m, [[0, 0], [1, 0], [1, 1]], 'F');
    m.filledRegions[fr].outerProfileId = pid;
    const radiusOf = (id: string) => {
      const e = profileEdges(m, m.filledRegions[id].outerProfileId);
      expect(e).toHaveLength(2);
      const g = arcFromChord(e[0].start, e[0].end, e[0].sweep!)!;
      near(g.center, [500, 0], 6);
      return g.radius;
    };
    const outward = applyOffset(m, { kind: 'filledRegion', id: fr }, 100, false);
    expect(outward).toBeTruthy();
    expect(radiusOf(outward!)).toBeCloseTo(600, 6);
    const inward = applyOffset(m, { kind: 'filledRegion', id: fr }, 100, true);
    expect(inward).toBeTruthy();
    expect(radiusOf(inward!)).toBeCloseTo(400, 6);
    expect(filledRegionRings(m, inward!).outer.length).toBeGreaterThan(2);
  });
});

describe('solid-op operator', () => {
  it('a sweep is accepted as the cutter of a subtract', () => {
    const m = emptyModel();
    const section = createFilledRegion(m, square(5000, 5000, 300), 'Section');
    const rail = createOpenPathProfile(m, [[0, 500], [2000, 500]], 'Rail');
    const sweep = createSweep(m, m.filledRegions[section].outerProfileId, rail);
    const block = addBlock(m, rect(2000, 1000), 1000);
    useStore.setState({ model: m });
    s().beginSolidOp('subtract', block);
    useStore.setState({ hover: { candidates: [{ kind: 'sweep', id: sweep }], index: 0, screen: [0, 0], listVisible: false } });
    s().commitPick(false, 10, 10);
    expect(s().solidOpDraft).toBeNull();
    const ops = Object.values(s().model.solidOps);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ operation: 'subtract', targetId: block, operatorIds: [sweep] });
  });
});

describe('a running Offset', () => {
  it('ends when another element is picked, and stays on its own palette', () => {
    const m = emptyModel();
    const line = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'L');
    const fill = createFilledRegion(m, square(3000, 0, 1000), 'F');
    useStore.setState({ model: m });
    s().openPalette({ kind: 'openPath', id: line }, 0, 0);
    s().startOffset({ kind: 'openPath', id: line });
    s().openPalette({ kind: 'openPath', id: line }, 0, 0);
    expect(s().offset?.target.id).toBe(line);
    useStore.setState({ hover: { candidates: [{ kind: 'filledRegion', id: fill }], index: 0, screen: [0, 0], listVisible: false } });
    s().commitPick(false, 10, 10);
    expect(s().palette?.target).toEqual({ kind: 'filledRegion', id: fill });
    expect(s().offset).toBeNull();
  });
});

describe('region combine across storeys', () => {
  it('refuses fills on different levels and leaves both', () => {
    const m = emptyModel();
    const a = createFilledRegion(m, square(0, 0, 1000), 'A');
    const b = createFilledRegion(m, square(500, 500, 1000), 'B');
    m.filledRegions[a].levelId = 'L1';
    m.filledRegions[b].levelId = 'L2';
    expect(combineRegions(m, 'filledRegion', 'union', a, [b])).toEqual({ ok: false, reason: 'level' });
    expect(m.filledRegions[b]).toBeDefined();
    expect(combineRefusal('level', 'union')).toMatch(/storeys/);
  });

  it('refuses slabs of different heights or base offsets', () => {
    const m = emptyModel();
    const a = addBlock(m, rect(1000, 1000), 300);
    const b = addBlock(m, rect(1000, 1000, 500, 500), 400);
    expect(combineRegions(m, 'extrusion', 'union', a, [b])).toEqual({ ok: false, reason: 'level' });
    const c = addBlock(m, rect(1000, 1000, 500, 500), 300, 200);
    expect(combineRegions(m, 'extrusion', 'union', a, [c])).toEqual({ ok: false, reason: 'level' });
    const d = addBlock(m, rect(1000, 1000, 500, 500), 300);
    expect(combineRegions(m, 'extrusion', 'union', a, [d]).ok).toBe(true);
  });

  it('the pick gesture shows the refusal and changes nothing', () => {
    const m = emptyModel();
    const a = createFilledRegion(m, square(0, 0, 1000), 'A');
    const b = createFilledRegion(m, square(500, 500, 1000), 'B');
    m.filledRegions[b].levelId = 'L2';
    useStore.setState({ model: m });
    s().startRegionCombine('union', 'filledRegion', a);
    useStore.setState({ hover: { candidates: [{ kind: 'filledRegion', id: b }], index: 0, screen: [0, 0], listVisible: false } });
    s().commitPick(false, 0, 0);
    expect(s().model.filledRegions[b]).toBeDefined();
    expect(s().notice).toBeTruthy();
  });
});

describe('3D click occlusion (frontFace)', () => {
  const box = (z: number) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(100, 100, 100), new THREE.MeshBasicMaterial());
    mesh.position.set(0, 0, z);
    mesh.updateMatrixWorld();
    return mesh;
  };
  const fatLine = () => {
    const g = new LineSegmentsGeometry();
    g.setPositions([-50, 0, 60, 50, 0, 60, -50, 0, -1000, 50, 0, -1000]);
    const line = new LineSegments2(g, new LineMaterial({ linewidth: 2 }));
    line.updateMatrixWorld();
    return line;
  };
  // Looking down -Z from z = 1000.
  const ray = new THREE.Ray(new THREE.Vector3(0, 0, 1000), new THREE.Vector3(0, 0, -1));

  it('does not throw with fat edge lines in the scene, and a clicked front face passes', () => {
    const scene = new THREE.Scene();
    const target = box(0);
    scene.add(target, fatLine());
    scene.updateMatrixWorld();
    // The raw scene-wide raycast throws on the fat line (no camera): the old code path.
    expect(() => new THREE.Raycaster(ray.origin, ray.direction).intersectObject(scene, true)).toThrow();
    expect(isFrontHit(scene, ray, target, 950)).toBe(true);
  });

  it('a face in front hides the clicked one; a hidden group does not', () => {
    const scene = new THREE.Scene();
    const target = box(0);
    const wall = box(300);
    const group = new THREE.Group();
    group.add(wall);
    scene.add(target, group, fatLine());
    scene.updateMatrixWorld();
    expect(isFrontHit(scene, ray, target, 950)).toBe(false);
    group.visible = false;
    expect(isFrontHit(scene, ray, target, 950)).toBe(true);
  });
});
