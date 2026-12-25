/**
 * The stage 8 store fuzz (tests/derived2d.test.ts), shared with the stage 15
 * guards (tests/stage15.test.ts): the fixture (medium plus the recorder inputs
 * and three holed slabs) and 22 seeded edit kinds.
 */
import { solidPlacements, stairwellRings, type Id, type SceneModel } from '@core/index';
import { generateStressProject } from '@state/stress/catalog';
import { hostedOpenings } from './hostedOpening';
import { useStore } from '@state/store';
import { withHoleSlabs } from './holeSlabs';
import { RECORDER_WALL_TYPE, withRecorderInputs } from './recorderFixture';

const s = () => useStore.getState();

let fixture: SceneModel | null = null;
/** Medium with the recorder inputs and three holed slabs (deterministic). */
export const model2d = (): SceneModel => (fixture ??= withHoleSlabs(withRecorderInputs(generateStressProject('medium', 1))).model);

export const sel = (patch: Partial<Record<string, Id[]>>) =>
  ({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [], ...patch }) as never;
export const move = (patch: Partial<Record<string, Id[]>>, dx: number, dy: number) => {
  s().startSelectionMove(sel(patch));
  s().setMoveBase([0, 0]);
  s().setMoveDelta('x', dx);
  s().setMoveDelta('y', dy);
  s().commitMove();
};

/** Extrusions whose height a plain edit sets (no slab type, no height parameter, not a group member). */
export const untyped = (): Id[] => {
  const free = new Set(solidPlacements(s().model).filter((p) => !p.groupId).map((p) => p.extrusionId));
  return Object.values(s().model.extrusions).filter((ex) => free.has(ex.id) && !ex.slabTypeId && !ex.heightParameterId).map((ex) => ex.id);
};

export const fuzzEdits = (rnd: () => number): [string, () => boolean][] => {
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
  const walls = () => Object.values(s().model.walls);
  return [
    ['wall move', () => (move({ wallIds: [pick(Object.keys(s().model.walls))] }, pick([-300, 250]), pick([0, 120])), true)],
    ['wall delete', () => {
      if (walls().length < 30) return false;
      s().deleteWall(pick(Object.keys(s().model.walls)));
      return true;
    }],
    ['wall type', () => {
      const w = pick(walls());
      s().setWallType(w.id, w.wallTypeId ? null : RECORDER_WALL_TYPE);
      return true;
    }],
    ['wall thickness', () => {
      const w = pick(walls().filter((x) => !x.wallTypeId && !x.thicknessParameterId));
      if (!w) return false;
      s().setWallThickness(w.id, (w.thickness ?? 200) + pick([-40, 60]));
      return true;
    }],
    ['wall height', () => {
      const w = pick(walls());
      s().setWallHeight(w.id, (w.height ?? 2700) + pick([-400, 300]));
      return true;
    }],
    ['parameter', () => {
      const ps = Object.values(s().model.parameters).filter((p) => !p.expr);
      const p = pick(ps);
      s().setParameterValue(p.id, p.value + pick([-15, 25]));
      return true;
    }],
    ['level elevation', () => {
      const lv = Object.values(s().model.levels).filter((l) => l.elevation > 0);
      if (!lv.length) return false;
      const l = pick(lv);
      s().setLevelElevation(l.id, l.elevation + pick([-150, 200]));
      return true;
    }],
    ['stair move', () => {
      const st = Object.values(s().model.stairs ?? {});
      if (!st.length) return false;
      const x = pick(st);
      s().updateStair(x.id, { position: [x.position[0] + pick([-600, 400]), x.position[1] + pick([0, 300])] });
      return true;
    }],
    ['group move', () => (move({ groupIds: [pick(Object.keys(s().model.groups))] }, pick([-400, 300]), 0), true)],
    ['ungroup', () => {
      const ids = Object.keys(s().model.groups);
      if (!ids.length) return false;
      s().ungroupGroup(pick(ids));
      return true;
    }],
    ['solid move', () => {
      const ids = [...new Set(solidPlacements(s().model).filter((p) => !p.groupId).map((p) => p.extrusionId))];
      if (!ids.length) return false;
      move({ extrusionIds: [pick(ids)] }, pick([-200, 150]), pick([0, 90]));
      return true;
    }],
    ['hole edge', () => {
      const holes = Object.values(s().model.extrusions).flatMap((e) => e.holeProfileIds ?? []);
      const edgeIds = holes.flatMap((h) => s().model.profiles[h]?.edgeIds ?? []);
      if (!edgeIds.length) return false;
      s().moveEdge(pick(edgeIds), [pick([-40, 30]), pick([0, 25])]);
      return true;
    }],
    ['split edge', () => {
      const ids = untyped();
      if (!ids.length) return false;
      const ex = s().model.extrusions[pick(ids)];
      const eid = pick(s().model.profiles[ex.outerProfileId]?.edgeIds ?? []);
      const e = eid ? s().model.edges[eid] : undefined;
      if (!e || e.sweep) return false;
      s().startSplit(eid);
      s().setSplitDistance(Math.hypot(e.end[0] - e.start[0], e.end[1] - e.start[1]) / 3);
      s().commitSplit();
      return true;
    }],
    ['group a stair-cut slab', () => {
      // Group membership decides stairwells: group a slab a stair cuts (it loses its well), or ungroup one.
      const m = s().model;
      const cut = untyped().filter((id) => stairwellRings(m, m.extrusions[id], m.extrusions[id].height).length > 0);
      if (cut.length && rnd() < 0.6) {
        useStore.setState({ selectedExtrusionId: pick(cut), selectedEdgeIds: [], selectedRevolveId: null } as never);
        s().createGroupFromSelection();
        return true;
      }
      const g = Object.values(m.groups).find((x) => (m.componentDefs[x.defId]?.memberIds ?? []).some((id) => m.extrusions[id]?.stairwells || m.extrusions[id]?.slabTypeId));
      if (!g) return false;
      s().ungroupGroup(g.id);
      return true;
    }],
    ['slab height', () => {
      const id = pick(untyped());
      s().setExtrusionHeight(id, s().model.extrusions[id].height + pick([-50, 2500]));
      return true;
    }],
    ['taper', () => (s().setExtrusionTaper(pick(Object.keys(s().model.extrusions)), pick([0, 0.05])), true)],
    ['material colour', () => {
      const mats = Object.values(s().model.materials);
      const mt = pick(mats);
      s().updateMaterial(mt.id, { color: mt.color === '#123456' ? '#654321' : '#123456' });
      return true;
    }],
    ['wall type skins', () => {
      const t = s().model.wallTypes?.[RECORDER_WALL_TYPE];
      if (!t) return false;
      s().updateWallType(t.id, { skins: t.skins.map((k, i) => (i === 0 ? { ...k, thickness: k.thickness === 110 ? 90 : 110 } : k)) });
      return true;
    }],
    ['room edit', () => {
      const rs = Object.values(s().model.rooms ?? {});
      if (!rs.length) return false;
      const r = pick(rs);
      if (rnd() < 0.5) s().updateRoom(r.id, { name: `${r.name}x` });
      else s().updateRoom(r.id, { renovation: r.renovation === 'demolition' ? 'existing' : 'demolition' });
      return true;
    }],
    ['opening update', () => {
      const ops = hostedOpenings(s().model);
      if (!ops.length) return false;
      const o = pick(ops);
      s().updateOpening(o.id, { distance: o.distance + pick([-60, 80]) });
      return true;
    }],
    ['undo', () => (s().undo(), true)],
    ['redo', () => (s().redo(), true)],
  ];
};

