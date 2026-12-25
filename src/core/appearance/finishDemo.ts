/**
 * The material finish demo (dev, `?demo=finishes`): a polished concrete floor
 * beside a carpet, one column per finish preset standing on it, a row of blocks
 * with a clear coat, a glow, a strong and no reflection and tinted glass, and
 * walls in plaster, glossy tile, glass and steel. Mutates the model; returns the new ids.
 */
import { LEVEL_0_ID, type Id, type SceneModel, type SurfaceMaterial } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { createPolygonProfile, createWall, makeId } from '../model';
import { FINISH_PRESETS, finishPatchOf, finishPreset } from './finish';

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

const circle = (x: number, y: number, r: number, n = 48): Vec2[] =>
  Array.from({ length: n }, (_, i) => [x + r * Math.cos((i / n) * 2 * Math.PI), y + r * Math.sin((i / n) * 2 * Math.PI)]);

const COLUMN_COLORS: Record<string, string> = {
  'painted-metal': '#3f4a54',
  'brushed-metal': '#b9bcc0',
  'polished-metal': '#d8b25a',
  mirror: '#f2f2f2',
  glass: '#bcd6da',
  cloth: '#e6dfcf',
};
const COLUMN_OPACITY: Record<string, number> = { glass: 0.35, cloth: 0.8 };

export const insertFinishDemo = (m: SceneModel): { floorId: Id; carpetId: Id; columnIds: Id[]; blockIds: Id[]; wallIds: Id[] } => {
  const mat = (name: string, color: string, finish: string, over: Partial<SurfaceMaterial> = {}): Id => {
    const id = makeId('mat');
    m.materials[id] = { id, name, color, ...finishPatchOf(finishPreset(finish)!), ...over };
    return id;
  };
  const solid = (name: string, outline: Vec2[], height: number, baseOffset: number, materialId: Id): Id => {
    const id = makeId('extrusion');
    m.extrusions[id] = {
      id,
      name,
      type: 'extrudeRegion',
      outerProfileId: createPolygonProfile(m, outline, name),
      holeProfileIds: [],
      height,
      levelId: LEVEL_0_ID,
      baseOffset,
      materialId,
    };
    return id;
  };
  const floorId = solid('Polished concrete floor', rect(0, 0, 9000, 4000), 200, -200, mat('Polished concrete', '#9a9a96', 'polished'));
  const carpetId = solid('Carpet', rect(0, -2500, 9000, 0), 200, -200, mat('Carpet', '#6d7480', 'matte'));
  const columnIds = FINISH_PRESETS.map((p, i) =>
    solid(
      p.label,
      i % 2 ? rect(350 + i * 900, 1300, 850 + i * 900, 1800) : circle(600 + i * 900, 1550, 280),
      1400,
      0,
      mat(p.label, COLUMN_COLORS[p.id] ?? '#b4543a', p.id, COLUMN_OPACITY[p.id] ? { opacity: COLUMN_OPACITY[p.id] } : {}),
    ),
  );
  const blocks: [string, string, string, Partial<SurfaceMaterial>][] = [
    ['Paint without a coat', '#8f1d1d', 'satin', {}],
    ['Paint under a clear coat', '#8f1d1d', 'satin', { clearCoat: 1 }],
    ['Glow 25%', '#ffd9a0', 'matte', { glow: 0.25 }],
    ['Glow 100%', '#ffd9a0', 'matte', { glow: 1 }],
    ['Gloss, no reflection', '#24425c', 'polished', { reflection: 0 }],
    ['Gloss, double reflection', '#24425c', 'polished', { reflection: 2 }],
    ['Amber glass', '#d98a1f', 'glass', { opacity: 0.2 }],
    ['Amber glass, tinted', '#d98a1f', 'glass', { opacity: 0.2, tint: 1 }],
  ];
  const blockIds = blocks.map(([name, color, finish, over], i) => solid(name, rect(350 + i * 1050, -1200, 950 + i * 1050, -600), 600, 0, mat(name, color, finish, over)));
  const wall = (name: string, a: Vec2, b: Vec2, materialId: Id): Id => {
    const id = createWall(m, [a, b], name, { levelId: LEVEL_0_ID, thickness: 150 });
    m.walls[id].height = 2700;
    m.walls[id].materialId = materialId;
    return id;
  };
  const wallIds = [
    wall('Plaster wall', [0, 4075], [3000, 4075], mat('Plaster', '#e9e6df', 'matte')),
    wall('Tiled wall', [3000, 4075], [6000, 4075], mat('Glazed tile', '#2f5d62', 'polished')),
    wall('Steel wall', [6000, 4075], [9000, 4075], mat('Stainless steel', '#c3c6c9', 'brushed-metal')),
    wall('Glass wall', [9075, 4000], [9075, 0], mat('Glass', '#cfe3e4', 'glass', { opacity: 0.25 })),
  ];
  return { floorId, carpetId, columnIds, blockIds, wallIds };
};
