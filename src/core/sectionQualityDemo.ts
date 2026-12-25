/**
 * The section quality demo (dev, `?demo=sectionhatch`, G23): the slab demo
 * with hatched materials, a brick wall across the section line, a block with
 * a subtracted void and an imported cube, all cut by the "Slab section".
 * Mutates the model; returns the section view to open.
 */
import { LEVEL_0_ID, type Id, type SceneModel } from './types';
import { createPolygonProfile, createSolidOp, createWall, makeId } from './model';
import { insertSlabDemo } from './slabDemo';
import { encodeMesh, importedContentRev } from './mesh/imported';
import type { Vec2 } from './geometry/vec2';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

/** Hatches given to the slab demo's materials, by name. */
const HATCH_BY_NAME: Record<string, string> = {
  Tiles: 'hatch45',
  Screed: 'earth',
  Concrete: 'concrete',
  Timber: 'crosshatch',
};

/** A closed 1000 mm cube, base corner at the origin. */
const cubeMesh = () => {
  const p: number[] = [];
  for (const z of [0, 1000]) for (const y of [0, 1000]) for (const x of [0, 1000]) p.push(x, y, z);
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const idx: number[] = [];
  for (const [a, b, c, d] of quads) idx.push(a, b, c, a, c, d);
  return { positions: new Float32Array(p), indices: new Uint32Array(idx) };
};

export const insertSectionQualityDemo = (m: SceneModel, spaceId?: Id): { viewId: Id } => {
  const { sectionLineId } = insertSlabDemo(m, spaceId);
  for (const mat of Object.values(m.materials)) {
    const h = HATCH_BY_NAME[mat.name];
    if (h) mat.hatchId = h;
  }
  const brick = makeId('mat');
  m.materials[brick] = { id: brick, name: 'Brick', color: '#c98b6b', roughness: 0.9, metalness: 0, hatchId: 'brick' };

  // A brick wall across the section line, at the east end of the slabs.
  const wallId = createWall(m, [[8500, 0], [8500, 6000]], 'Brick wall', { thickness: 300, levelId: LEVEL_0_ID });
  m.walls[wallId].materialId = brick;

  // A block west of the slabs with a void subtracted from its middle.
  const block = (name: string, ring: Vec2[], height: number, baseOffset = 0): Id => {
    const id = makeId('extrusion');
    m.extrusions[id] = {
      id,
      name,
      type: 'extrudeRegion',
      outerProfileId: createPolygonProfile(m, ring, name),
      holeProfileIds: [],
      height,
      levelId: LEVEL_0_ID,
      ...(baseOffset ? { baseOffset } : {}),
    };
    return id;
  };
  const target = block('Block', rect(-900, 900, -100, 2100), 2400);
  const cutter = block('Void', rect(-700, 1200, -300, 1800), 600, 900);
  createSolidOp(m, 'subtract', target, [cutter]);

  // An imported cube standing on the ground slab, crossing the line.
  const parts = [{ mesh: encodeMesh(cubeMesh()) }];
  const defId = makeId('imdef');
  m.importedModelDefs[defId] = { id: defId, fileName: 'cube.stl', format: 'stl', parts, rev: importedContentRev(parts) };
  const imId = makeId('imodel');
  m.importedModels[imId] = { id: imId, name: 'Imported cube', defId, position: [5000, 1000], rotation: 0, levelId: LEVEL_0_ID };

  return { viewId: m.sectionLines[sectionLineId].viewId };
};
