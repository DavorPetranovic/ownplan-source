/**
 * The ground an area lies on, as triangles, and what it gives way to.
 */
import * as THREE from 'three';
import { SKIN_LIFT, areaGround, plantingSkinMesh, type GroundReader, type PlantingArea, type SceneModel } from '@core/index';

type Vec2 = PlantingArea['boundary'][number];

/** x, y, z of three corners per triangle. */
export type Soup = number[];

export interface Box2 {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const ringBox = (ring: readonly Vec2[], pad = 0): Box2 => {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const [x, y] of ring) {
    b.minX = Math.min(b.minX, x - pad);
    b.minY = Math.min(b.minY, y - pad);
    b.maxX = Math.max(b.maxX, x + pad);
    b.maxY = Math.max(b.maxY, y + pad);
  }
  return b;
};
export const boxesTouch = (a: Box2, b: Box2): boolean => a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;

/**
 * The ground under an area and `pad` mm around its box, every triangle facing
 * up: what the area stands on, terrain or slab, and its storey elsewhere. On a
 * slab it ends at that box: a bed along the edge would reach over it.
 */
export const groundSoup = (model: SceneModel, area: PlantingArea, reader: GroundReader, pad: number): Soup => {
  const ground = areaGround(area, reader);
  const { minX, minY, maxX, maxY } = ringBox(area.boundary, ground.slabs ? 0 : pad);
  const around: PlantingArea = { ...area, ground: 'grass', holes: undefined, boundary: [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]] };
  const mesh = plantingSkinMesh(model, around, ground);
  const out: Soup = [];
  if (!mesh) return out;
  const { positions: p, indices } = mesh;
  for (const v of indices) out.push(p[3 * v], p[3 * v + 1], p[3 * v + 2] - SKIN_LIFT);
  return out;
};

/**
 * Triangles lower than this are left out, mm. Cutting the ground to an outline
 * leaves some a metre long and a thousandth of a millimetre high: they show
 * nothing, and where a pixel hits one its place comes out as NaN.
 */
const THIN = 0.1;

/** Height of a triangle over its longest side; `p` holds x, y, z per corner. */
const heightOf = (p: readonly number[], a: number, b: number, c: number): number => {
  const [ux, uy, uz] = [0, 1, 2].map((k) => p[3 * b + k] - p[3 * a + k]);
  const [vx, vy, vz] = [0, 1, 2].map((k) => p[3 * c + k] - p[3 * a + k]);
  const longest = Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz), Math.hypot(vx - ux, vy - uy, vz - uz));
  return longest > 0 ? Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / longest : 0;
};

/** One smooth surface from loose triangles: corners that meet share their normal, and slivers are left out. */
export const smoothGround = (soup: Soup): THREE.BufferGeometry => {
  const seen = new Map<string, number>();
  const position: number[] = [];
  const index: number[] = [];
  for (let i = 0; i < soup.length; i += 3) {
    const key = `${Math.round(soup[i])},${Math.round(soup[i + 1])},${Math.round(soup[i + 2])}`;
    let v = seen.get(key);
    if (v === undefined) {
      seen.set(key, (v = position.length / 3));
      position.push(soup[i], soup[i + 1], soup[i + 2]);
    }
    index.push(v);
    const at = index.length - 3;
    if (i % 9 === 6 && heightOf(position, index[at], index[at + 1], index[at + 2]) < THIN) index.length = at;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
};

/** What an area gives way to: the outlines of the areas above it, and the open places within those. */
export const coverOf = (above: readonly PlantingArea[]): { holes: PlantingArea['boundary'][]; islands: PlantingArea['boundary'][] } => ({
  holes: above.map((a) => a.boundary),
  islands: above.flatMap((a) => a.holes ?? []),
});

/** Vertex attribute of plain faces: one more than the place of the planting they lie over, 0 where there is none. */
export const OVER = 'aOver';

/** How much nearer to the eye each place in the stack counts, as a share of its distance: the measure of the plant engine, word for word (engine/ground/ground.ts). */
const LAYER_PULL = 0.00015;

/**
 * For the material of plain faces: each counts a share of its distance nearer to
 * the eye, as the surfaces of the plant engine do in their order
 * (engine/ground/ground.ts). A face has the lowest share, and only the strips
 * of it that a frayed rim reaches that of the rim (rimStrip.ts): a larger share
 * all over would cover the feet of what stands on the face, and higher ground
 * beside it.
 */
export const overAreas: Pick<THREE.Material, 'onBeforeCompile' | 'customProgramCacheKey'> = {
  onBeforeCompile: (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float ${OVER};`)
      .replace('#include <project_vertex>', `#include <project_vertex>
{
  float pull = ${LAYER_PULL} * (${OVER} + 2.0) * clamp(length(mvPosition.xyz) / 100000.0, 0.08, 1.0);
  vec4 nearer = projectionMatrix * vec4(mvPosition.xyz * (1.0 - pull), 1.0);
  gl_Position.z = nearer.z * gl_Position.w / nearer.w;
}
`);
  },
  customProgramCacheKey: () => 'plain-area',
};
