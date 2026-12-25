/**
 * Plants from placed landscape objects (the trees and shrubs of the object
 * catalog, which files made before v124 hold): the plant stands where the
 * object stood and at its height, as wide and as high as its members, with the
 * status its own symbol or its renovation field says. The plant names its
 * storey as what it stands on only where it would change height without it.
 */
import type { Group, Id, Plant, SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { applyTransform } from '../geometry/transform';
import { groupExtrusionIds } from '../group';
import { buildExtrusionMesh } from '../mesh/extrude';
import { groundReader, plantLevelZ, plantZ, type GroundReader } from './ground';
import { plantSeed } from './vary';

/** A placed object a plant can stand in for: one of the landscape category. */
export const isLandscapeObject = (g: Pick<Group, 'category' | 'source'> | undefined): boolean => !!g && g.category === 'landscape' && !!g.source;

/** Names the catalog gave its trees and shrubs; a name of the user's own is kept. */
const CATALOG_NAME = /^(Tree - |Shrub)/;

/** A change of height this small is not seen (mm). */
const UNSEEN = 50;

/** What the plant of an object stands on whose foot is `foot` above its storey: nothing is said where it stays at that height by itself. */
const standOf = (m: SceneModel, g: Group, at: Vec2, foot: number, reader: GroundReader): Pick<Plant, 'ground' | 'baseOffset'> => {
  const own = plantZ(m, { position: at, levelId: g.levelId }, reader);
  if (Math.abs(own - plantLevelZ(m, g.levelId) - foot) <= UNSEEN) return {};
  return { ground: 'level', ...(Math.abs(foot) > UNSEEN ? { baseOffset: Math.round(foot) } : {}) };
};

/** The plant `g` becomes under the id `id`, or null when it holds no body. */
export const plantFromObject = (m: SceneModel, g: Group, id: Id, reader: GroundReader = groundReader(m)): Plant | null => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const members = groupExtrusionIds(m, g);
  const bodies = members.map((mid) => buildExtrusionMesh(m, m.extrusions[mid])?.positions ?? []);
  bodies.forEach((p, k) => {
    // A placed object stands on its own storey, whatever storey its members were drawn on (solidPlacements).
    const floor = plantLevelZ(m, m.extrusions[members[k]].levelId);
    for (let i = 0; i < p.length; i += 3) {
      minX = Math.min(minX, p[i]);
      maxX = Math.max(maxX, p[i]);
      minY = Math.min(minY, p[i + 1]);
      maxY = Math.max(maxY, p[i + 1]);
      minZ = Math.min(minZ, p[i + 2] - floor);
      maxZ = Math.max(maxZ, p[i + 2] - floor);
    }
  });
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  // The crown is an octagon: its corners reach the full spread, its sides fall short of it.
  let reach = 0;
  for (const p of bodies) for (let i = 0; i < p.length; i += 3) reach = Math.max(reach, Math.hypot(p[i] - cx, p[i + 1] - cy));
  const spread = Math.round(2 * reach);
  const height = Math.round(maxZ - minZ);
  if (!(spread > 0) || !(height > 0)) return null;
  const form = members.length > 1 ? 'tree' : 'shrub';
  const items = g.planSymbol?.items ?? [];
  const drawn = items.some((i) => i.dashed) ? 'demolition' : form === 'tree' && items.some((i) => i.kind === 'arc') ? 'proposed' : undefined;
  const renovation = g.renovation && g.renovation !== 'existing' ? g.renovation : drawn;
  const position = applyTransform(g.transform, [cx, cy]);
  return {
    id,
    speciesId: `generic-${form}`,
    form,
    position,
    ...standOf(m, g, position, minZ, reader),
    height,
    spread,
    seed: plantSeed(id),
    ...(g.transform.rotation ? { rotation: g.transform.rotation } : {}),
    ...(g.name && !CATALOG_NAME.test(g.name) ? { name: g.name } : {}),
    ...(renovation ? { renovation } : {}),
    ...(g.levelId ? { levelId: g.levelId } : {}),
    ...(g.layerId ? { layerId: g.layerId } : {}),
  };
};
