/**
 * Incremental scale stage 7 guards: the 3D draw list of walls and extrusions.
 *
 * - **Draw-list golden** (body, matrix, look, visibility): the stage 7 derive
 *   (per-element mesh cache, body store, solidPlan) draws exactly what the
 *   frozen code of a096661e drew, on medium in every face style and with
 *   selection, focus, renovation and layer hides, and on generated large.
 * - **Scoped == full fuzz**: along seeded store edits that move walls, stairs,
 *   groups and solids, ungroup, change levels, trim walls to a roof and back,
 *   edit parameters and variables, undo and redo, the warm derive equals a
 *   cold one (fresh caches and store) and the frozen code, step by step.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { hostedOpenings } from './helpers/hostedOpening';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serializeModel, solidPlacements, type Id, type SceneModel } from '@core/index';
import { generateStressProject } from '@state/stress/catalog';
import { useStore } from '@state/store';
import { withHoleSlabs } from './helpers/holeSlabs';
import { DEFAULT_VIEW, drawListDiff, newDerive, newDrawList, oldDrawList, type DrawView } from './helpers/drawList3d';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'oracle', 'frozen3d');
const textOf = (f: string) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
/** sha256 of each frozen file (LF). Change only with a deliberate oracle change, and say why in the build log. */
const FROZEN_HASHES: Record<string, string> = {
  'wallMesh.ts': '26933f230d283dae1a0f834dfcdfff093459bd33b5f8f3dffb479146db121204',
  'oldDraw3d.ts': 'cf78c3e4678d9679939d04dbda5654dc965d104c80d674d8b55af927caf581aa',
};

const expectSame = (a: ReturnType<typeof oldDrawList>, b: ReturnType<typeof oldDrawList>, label: string) => {
  const diff = drawListDiff(a, b);
  expect(diff, label).toEqual([]);
};

let mediumModel: SceneModel | null = null;
const medium = () => (mediumModel ??= generateStressProject('medium', 1));

describe('stage 7 draw list', () => {
  it('frozen oracle files are pinned', () => {
    for (const f of Object.keys(FROZEN_HASHES)) expect(createHash('sha256').update(textOf(path.join(DIR, f))).digest('hex'), f).toBe(FROZEN_HASHES[f]);
  });

  it('medium: the new derive draws what the frozen code drew, in every face style and view', () => {
    const m = medium();
    const ex = Object.keys(m.extrusions);
    const layer = Object.values(m.walls).find((w) => w.layerId)?.layerId ?? Object.values(m.extrusions).find((e) => e.layerId)?.layerId;
    const views: [string, DrawView][] = [
      ['default', DEFAULT_VIEW],
      ['edges off', { ...DEFAULT_VIEW, style: { ...DEFAULT_VIEW.style, edges: false } }],
      ['white, no shadows', { ...DEFAULT_VIEW, style: { ...DEFAULT_VIEW.style, faceStyle: 'white', shadows: false } }],
      ['transparent', { ...DEFAULT_VIEW, style: { ...DEFAULT_VIEW.style, faceStyle: 'transparent' } }],
      ['wireframe', { ...DEFAULT_VIEW, style: { ...DEFAULT_VIEW.style, faceStyle: 'wireframe', edgeWidth: 2 } }],
      ['smooth 60', { ...DEFAULT_VIEW, smoothAngle: 60 }],
      ['selection', { ...DEFAULT_VIEW, selected: new Set(ex.slice(0, 5)) }],
      ['member focus', { ...DEFAULT_VIEW, focusMemberId: ex[3] }],
      ['hidden layer', { ...DEFAULT_VIEW, hiddenLayerIds: layer ? { [layer]: true } : {} }],
    ];
    const d = newDerive();
    for (const [label, v] of views) {
      const old = oldDrawList(m, v);
      expect(old.length, label).toBeGreaterThan(200);
      expectSame(old, newDrawList(m, d, v), label);
    }
    // Some solids of medium are glass (opacity < 1): since stage 9 they draw
    // through see-through palette buckets, with the material they drew alone.
    expect(newDrawList(m, d).some((e) => e.faces && JSON.parse(e.faces).transparent)).toBe(true);
  });

  it('generated large: the same draw list, then after a wall move, a parameter edit and a width edit (warm)', () => {
    s().loadJson(serializeModel(generateStressProject('large', 1)));
    const d = newDerive();
    const check = (label: string) => expectSame(oldDrawList(s().model), newDrawList(s().model, d), label);
    check('load');
    const m = s().model;
    const wallId = Object.keys(m.walls)[0];
    s().startSelectionMove({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [] } as never);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', 500);
    s().commitMove();
    expect(s().model).not.toBe(m);
    check('wall move');
    const pid = Object.keys(m.parameters).find((id) => !m.parameters[id].expr)!;
    s().setParameterValue(pid, m.parameters[pid].value + 10);
    check('parameter');
    const gid = Object.keys(m.groups).find((id) => Object.values(m.groups[id].variables ?? {}).some((v) => v.name === 'Width' && !v.expr))!;
    const vid = Object.values(m.groups[gid].variables!).find((v) => v.name === 'Width')!.id;
    s().setVariableValue({ kind: 'group', id: gid } as never, vid, m.groups[gid].variables![vid].value + 20);
    check('width');
    s().undo();
    check('undo');
  }, 120_000);

  it('scoped == full: 90 seeded edits on medium (three slabs with holes), warm derive == cold derive == frozen code', () => {
    // Review fix: holes, openings, taper and tilt joined the edit list; medium
    // has no slab with a hole, so three get one.
    const holed = withHoleSlabs(medium());
    expect(holed.holed.length).toBe(3);
    s().loadJson(serializeModel(holed.model));
    let seed = 11;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
    const sel = (patch: Partial<Record<string, Id[]>>) =>
      ({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [], ...patch }) as never;
    const move = (patch: Partial<Record<string, Id[]>>, dx: number, dy: number) => {
      s().startSelectionMove(sel(patch));
      s().setMoveBase([0, 0]);
      s().setMoveDelta('x', dx);
      s().setMoveDelta('y', dy);
      s().commitMove();
    };
    const warm = newDerive();
    const kinds = new Map<string, number>();
    const edits: [string, () => boolean][] = [
      ['wall move', () => (move({ wallIds: [pick(Object.keys(s().model.walls))] }, pick([-300, 250]), pick([0, 120])), true)],
      ['group move', () => (move({ groupIds: [pick(Object.keys(s().model.groups))] }, pick([-400, 300]), 0), true)],
      ['solid move', () => {
        const ids = [...new Set(solidPlacements(s().model).filter((p) => !p.groupId).map((p) => p.extrusionId))];
        if (!ids.length) return false;
        move({ extrusionIds: [pick(ids)] }, pick([-200, 150]), pick([0, 90]));
        return true;
      }],
      ['ungroup', () => {
        const ids = Object.keys(s().model.groups);
        if (!ids.length) return false;
        s().ungroupGroup(pick(ids));
        return true;
      }],
      ['stair move', () => {
        const st = Object.values(s().model.stairs ?? {});
        if (!st.length) return false;
        const x = pick(st);
        s().updateStair(x.id, { position: [x.position[0] + pick([-600, 400]), x.position[1] + pick([0, 300])] });
        return true;
      }],
      ['level elevation', () => {
        const lv = Object.values(s().model.levels).filter((l) => l.elevation > 0);
        if (!lv.length) return false;
        const l = pick(lv);
        s().setLevelElevation(l.id, l.elevation + pick([-150, 200]));
        return true;
      }],
      ['roof trim', () => {
        const roofs = Object.keys(s().model.roofs ?? {});
        if (!roofs.length) return false;
        const r = pick(roofs);
        if (s().trimWallsToRoof(r) === 0) s().releaseWallsFromRoof(r);
        return true;
      }],
      ['roof pitch', () => {
        const roofs = Object.values(s().model.roofs ?? {});
        if (!roofs.length) return false;
        const r = pick(roofs);
        s().updateRoof(r.id, { thickness: r.thickness + pick([-20, 30]) } as never);
        return true;
      }],
      ['parameter', () => {
        const ps = Object.values(s().model.parameters).filter((p) => !p.expr);
        const p = pick(ps);
        s().setParameterValue(p.id, p.value + pick([-15, 25]));
        return true;
      }],
      ['wall height', () => {
        const w = pick(Object.values(s().model.walls));
        s().setWallHeight(w.id, (w.height ?? 2700) + pick([-100, 150]));
        return true;
      }],
      ['hole edge', () => {
        const holes = Object.values(s().model.extrusions).flatMap((e) => e.holeProfileIds ?? []);
        const edgeIds = holes.flatMap((h) => s().model.profiles[h]?.edgeIds ?? []);
        if (!edgeIds.length) return false;
        s().moveEdge(pick(edgeIds), [pick([-40, 30]), pick([0, 25])]);
        return true;
      }],
      ['opening update', () => {
        const ops = hostedOpenings(s().model);
        if (!ops.length) return false;
        const o = pick(ops);
        s().updateOpening(o.id, pick([{ distance: o.distance + pick([-60, 80]) }, { width: o.width + pick([-50, 40]) }, { sillHeight: (o.sillHeight ?? 0) + 30 }]));
        return true;
      }],
      ['opening add', () => {
        const ops = hostedOpenings(s().model);
        if (!ops.length) return false;
        const o = pick(ops);
        for (const distance of [o.distance + o.width + 150, Math.max(50, o.distance - 750), 100]) {
          if (s().addOpening({ wallId: o.wallId, segIndex: o.segIndex, distance, width: 500, kind: o.kind })) return true;
        }
        return false;
      }],
      ['opening delete', () => {
        const ops = Object.keys(s().model.openings ?? {});
        if (!ops.length) return false;
        s().deleteOpening(pick(ops));
        return true;
      }],
      ['taper', () => {
        const ids = Object.keys(s().model.extrusions);
        s().setExtrusionTaper(pick(ids), pick([0, 0.05, 0.12]));
        return true;
      }],
      ['tilt', () => {
        const ids = Object.keys(s().model.extrusions);
        const id = pick(ids);
        s().setExtrusionTilt(id, s().model.extrusions[id].tilt ? null : { pivot: [0, 0], pivotZ: 0, axisDir: [1, 0], angle: pick([0.1, 0.25]) });
        return true;
      }],
      ['undo', () => (s().undo(), true)],
      ['redo', () => (s().redo(), true)],
    ];
    let steps = 0;
    for (let i = 0; i < 90; i++) {
      const [kind, run] = pick(edits);
      const before = s().model;
      if (!run()) continue;
      steps++;
      if (s().model !== before) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
      const m = s().model;
      const w = newDrawList(m, warm);
      expectSame(newDrawList(m, newDerive()), w, `step ${i} ${kind}: warm != cold`);
      expectSame(oldDrawList(m), w, `step ${i} ${kind}: warm != frozen`);
    }
    expect(steps).toBeGreaterThan(75);
    // Every edit kind changed the model at least once.
    for (const [k] of edits) if (k !== 'redo') expect(kinds.get(k) ?? 0, k).toBeGreaterThan(0);
    // The warm derive re-meshed a fraction of what a cold one builds per step.
    expect(warm.meshes.stats.wallHits + warm.meshes.stats.extrusionHits).toBeGreaterThan(5 * (warm.meshes.stats.wallBuilds + warm.meshes.stats.extrusionBuilds));
  }, 240_000);
});
