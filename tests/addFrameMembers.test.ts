// @vitest-environment jsdom
/**
 * Add Frame (v81, doors and windows as object types, stage 5): in a hosted
 * object editor the macro adds jamb, head (and for a window, sill) boxes as
 * ordinary extrusions whose links, heights and offsets follow Width, Height,
 * WallThickness and Frame. Flexing the host variables in the editor moves the
 * frame with them, and the snapshot evaluated for an opening keeps every bar
 * inside the hole as a closed solid.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { snapshotObjectType } from '@state/slices/objectSpace';
import { buildExtrusionMesh, clearOpeningTypeCache, evaluateOpeningType, type Id, type MeshData, type OpeningObjectType } from '@core/index';
import { closedFaults, volume } from './helpers/closedMesh';
import { editorHostSize, hostGhostBoxes } from '../src/render/scene3d/OpeningHostGhost3D';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const MODEL = { kind: 'model' } as const;

beforeEach(() => {
  useStore.setState(INITIAL_STATE, true);
  clearOpeningTypeCache();
});
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  clearOpeningTypeCache();
});

type Box = { min: [number, number, number]; max: [number, number, number] };

const bboxOf = (mesh: MeshData): Box => {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i += 3)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], mesh.positions[i + k]);
      max[k] = Math.max(max[k], mesh.positions[i + k]);
    }
  return { min, max };
};

const r = (b: Box): number[] => [...b.min, ...b.max].map((v) => Math.round(v * 100) / 100);

const memberBox = (id: Id): number[] => {
  const ex = s().model.extrusions[id];
  return r(bboxOf(buildExtrusionMesh(s().model, ex)!));
};

const varId = (name: string): Id => Object.values(s().model.variables ?? {}).find((v) => v.name === name)!.id;

describe('addFrameMembers', () => {
  it('refuses outside a hosted editor', () => {
    expect(s().addFrameMembers()).toBeNull();
    s().addObjectSpace();
    expect(s().addFrameMembers()).toBeNull();
    expect(Object.keys(s().model.extrusions)).toHaveLength(0);
  });

  it('a door gets two jambs and a head that follow Width, Height, WallThickness and Frame', () => {
    s().addOpeningObjectSpace('door'); // 920 x 2040 x 110
    const before = s().history.past.length;
    const ids = s().addFrameMembers()!;
    expect(ids).toHaveLength(3);
    expect(s().history.past.length).toBe(before + 1); // one undo step
    const [jl, jr, head] = ids;
    // [minX, minY, minZ, maxX, maxY, maxZ]
    expect(memberBox(jl)).toEqual([0, -55, 0, 50, 55, 2040]);
    expect(memberBox(jr)).toEqual([870, -55, 0, 920, 55, 2040]);
    expect(memberBox(head)).toEqual([50, -55, 1990, 870, 55, 2040]);
    // The helpers are calculated and hidden; Frame is a plain value.
    const vars = Object.values(s().model.variables!);
    expect(vars.find((v) => v.name === 'Frame')).toMatchObject({ value: 50, unit: 'mm' });
    expect(vars.filter((v) => v.hidden).every((v) => !!v.expr)).toBe(true);

    // Flex the three host variables and the frame size.
    s().setVariableValue(MODEL, varId('Width'), 1200);
    s().setVariableValue(MODEL, varId('Height'), 2400);
    s().setVariableValue(MODEL, varId('WallThickness'), 270);
    s().setVariableValue(MODEL, varId('Frame'), 70);
    expect(memberBox(jl)).toEqual([0, -135, 0, 70, 135, 2400]);
    expect(memberBox(jr)).toEqual([1130, -135, 0, 1200, 135, 2400]);
    expect(memberBox(head)).toEqual([70, -135, 2330, 1130, 135, 2400]);
  });

  it('a window gets a sill too, and its snapshot stays inside the hole as closed solids', () => {
    const sid = s().addOpeningObjectSpace('window'); // 1200 x 1200 x 110
    const ids = s().addFrameMembers()!;
    expect(ids).toHaveLength(4);
    expect(memberBox(ids[3])).toEqual([50, -55, 0, 1150, 55, 50]);

    const snap = snapshotObjectType(s().model, 'Window')!;
    const type: OpeningObjectType = { id: sid, name: 'Window', kind: 'window', rev: snap.rev, def: snap.def };
    for (const [width, height, thickness] of [
      [600, 600, 90],
      [1800, 1500, 270],
    ]) {
      const parts = evaluateOpeningType(type, { width, height, thickness }, undefined, s().model.parameters);
      expect(parts).toHaveLength(4);
      for (const p of parts) {
        const b = bboxOf(p.mesh);
        expect(b.min[0]).toBeGreaterThanOrEqual(-1e-6);
        expect(b.max[0]).toBeLessThanOrEqual(width + 1e-6);
        expect(b.min[1]).toBeCloseTo(-thickness / 2, 6);
        expect(b.max[1]).toBeCloseTo(thickness / 2, 6);
        expect(b.min[2]).toBeGreaterThanOrEqual(-1e-6);
        expect(b.max[2]).toBeLessThanOrEqual(height + 1e-6);
        expect(closedFaults(p.mesh, true)).toEqual([]);
        expect(volume(p.mesh)).toBeGreaterThan(0);
      }
    }
  });

  it('a second Frame reuses the Frame variable and names its helpers apart', () => {
    s().addOpeningObjectSpace('door');
    s().addFrameMembers();
    s().addFrameMembers({ sides: 4 });
    const names = Object.values(s().model.variables!).map((v) => v.name);
    expect(names.filter((n) => n === 'Frame')).toHaveLength(1);
    expect(names).toContain('Frame Y 2');
    expect(Object.keys(s().model.extrusions)).toHaveLength(7);
  });
});

describe('host ghost', () => {
  it('a wall stub around a hole sized by the editor variables, as closed boxes', () => {
    s().addOpeningObjectSpace('window');
    s().setVariableValue(MODEL, varId('Width'), 900);
    const size = editorHostSize(s().model)!;
    expect(size).toEqual({ width: 900, height: 1200, thickness: 110 });
    const boxes = hostGhostBoxes('window', size);
    expect(boxes).toHaveLength(4);
    const bb = boxes.map((b) => r(bboxOf(b)));
    // Jamb stubs each side, a band over the head, a band under the sill: the hole stays clear.
    expect(bb[0][3]).toBe(0);
    expect(bb[1][0]).toBe(900);
    expect(bb[2][2]).toBe(1200);
    expect(bb[3][5]).toBe(0);
    for (const b of boxes) {
      expect(closedFaults(b, true)).toEqual([]);
      expect(volume(b)).toBeGreaterThan(0);
    }
    expect(hostGhostBoxes('door', size)).toHaveLength(3);
    // A skylight sits in a four-sided roof cut, like a window (R6 review).
    expect(hostGhostBoxes('skylight', size)).toHaveLength(4);
  });

  it('no ghost without the host variables', () => {
    s().addObjectSpace();
    expect(editorHostSize(s().model)).toBeNull();
  });
});
