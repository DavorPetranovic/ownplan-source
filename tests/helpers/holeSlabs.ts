/**
 * Stage 7 review fix: the stress models carry no extrusion with a hole, so the
 * hole half of the extrusion signature was never exercised. This adds a
 * square hole (the middle third of the outline's bounding box) to the first
 * `count` rectangular, ungrouped, untapered and untilted extrusions, on a copy,
 * with deterministic ids (`hole_<n>` and `hole_<n>_e<k>`).
 */
import { solidPlacements, type Id, type SceneModel } from '@core/index';

export const withHoleSlabs = (base: SceneModel, count = 3): { model: SceneModel; holed: Id[] } => {
  const m = structuredClone(base);
  const grouped = new Set<Id>();
  for (const p of solidPlacements(m)) if (p.groupId) grouped.add(p.extrusionId);
  const holed: Id[] = [];
  for (const ex of Object.values(m.extrusions)) {
    if (holed.length >= count) break;
    if (grouped.has(ex.id) || ex.taperAngle || ex.tilt || (ex.holeProfileIds ?? []).length) continue;
    const p = m.profiles[ex.outerProfileId];
    if (!p || p.edgeIds.length !== 4) continue;
    const edges = p.edgeIds.map((e) => m.edges[e]);
    if (edges.some((e) => !e || e.sweep)) continue;
    const xs = edges.map((e) => e.start[0]);
    const ys = edges.map((e) => e.start[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    // Rectangles only (axis aligned), so the middle third is inside.
    if (!edges.every((e) => (e.start[0] === x0 || e.start[0] === x1) && (e.start[1] === y0 || e.start[1] === y1))) continue;
    if (x1 - x0 < 300 || y1 - y0 < 300) continue;
    const ax = x0 + (x1 - x0) / 3;
    const bx = x0 + (2 * (x1 - x0)) / 3;
    const ay = y0 + (y1 - y0) / 3;
    const by = y0 + (2 * (y1 - y0)) / 3;
    const pts: [number, number][] = [
      [ax, ay],
      [bx, ay],
      [bx, by],
      [ax, by],
    ];
    const pid = `hole_${holed.length}`;
    const ids = pts.map((_, k) => `${pid}_e${k}`);
    pts.forEach((s, k) => {
      const e = pts[(k + 1) % 4];
      m.edges[ids[k]] = { id: ids[k], start: [s[0], s[1]], end: [e[0], e[1]], profileId: pid } as SceneModel['edges'][Id];
    });
    m.profiles[pid] = { id: pid, name: `Hole ${holed.length + 1}`, type: 'closedProfile', edgeIds: ids } as SceneModel['profiles'][Id];
    ex.holeProfileIds = [...(ex.holeProfileIds ?? []), pid];
    holed.push(ex.id);
  }
  return { model: m, holed };
};
