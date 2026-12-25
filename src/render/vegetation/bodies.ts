/**
 * Planting areas as plain geometry: the ground they cover, and the trees and
 * shrubs scattered in them as simple bodies. What a view without pictures
 * draws, and what a click on an area hits.
 */
import * as THREE from 'three';
import {
  TRUNK_COLOR,
  areaGround,
  areaPlants,
  drawsGround,
  plantBodyParts,
  plantLevelZ,
  plantingAreaM2,
  plantingSkinMesh,
  speciesOr,
  stackAreas,
  type GroundReader,
  type Id,
  type MeshData,
  type PlantingArea,
  type SceneModel,
} from '@core/index';
import { cutAway, meshOf, trianglesOf, type Point } from './cutMesh';
import { OVER } from './groundMesh';
import { rimStrip } from './rimStrip';
import type { ShownArea, ShownPlant } from './usePlanting';

/** One geometry for many elements: triangle `i` belongs to `owner(i)`. */
export interface Merged {
  geometry: THREE.BufferGeometry;
  owner: (face: number) => Id;
}

interface Piece {
  id: Id;
  mesh: MeshData;
  color: string;
  /** For a face of ground: how far it lies over the surfaces of the plant engine (`OVER`). */
  over?: number;
}

/** A triangle less high than this is no surface, mm. */
const FLAT = 0.1;

/**
 * Where the corners of a mesh are read from, without the triangles whose corners
 * lie on one line. Such a one has no normal: a single pixel of it counts as no
 * number, and the effects carry that over the whole picture, which turns black.
 */
const solid = ({ positions: p, indices }: MeshData): ArrayLike<number> => {
  const flat = (i: number): boolean => {
    const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
    const [ux, uy, uz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const [vx, vy, vz] = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const [wx, wy, wz] = [vx - ux, vy - uy, vz - uz];
    const longest = Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz, wx * wx + wy * wy + wz * wz);
    return !(nx * nx + ny * ny + nz * nz > FLAT * FLAT * longest);
  };
  const out: number[] = [];
  let any = false;
  for (let i = 0; i < indices.length; i += 3) {
    if (flat(i)) any = true;
    else out.push(indices[i], indices[i + 1], indices[i + 2]);
  }
  return any ? out : indices;
};

export const mergeBodies = (all: readonly Piece[]): Merged => {
  const pieces = all.map((p) => ({ ...p, mesh: { positions: p.mesh.positions, indices: solid(p.mesh) } }));
  const corners = pieces.reduce((n, p) => n + p.mesh.indices.length, 0);
  const position = new Float32Array(corners * 3);
  const colour = new Float32Array(corners * 3);
  const over = pieces.some((p) => p.over !== undefined) ? new Float32Array(corners) : null;
  const ends: number[] = [];
  const c = new THREE.Color();
  let n = 0;
  for (const { mesh, color, over: place = 0 } of pieces) {
    c.set(color);
    over?.fill(place, n, n + mesh.indices.length);
    for (let i = 0; i < mesh.indices.length; i++) {
      const v = mesh.indices[i];
      for (let k = 0; k < 3; k++) position[n * 3 + k] = mesh.positions[v * 3 + k];
      c.toArray(colour, n * 3);
      n++;
    }
    ends.push(n / 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colour, 3));
  if (over) geometry.setAttribute(OVER, new THREE.BufferAttribute(over, 1));
  geometry.computeVertexNormals();
  return {
    geometry,
    owner: (face) => {
      let lo = 0;
      let hi = ends.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (face < ends[mid]) hi = mid;
        else lo = mid + 1;
      }
      return pieces[lo]?.id ?? '';
    },
  };
};

export const plantPieces = (plants: readonly ShownPlant[]): Piece[] =>
  plants.flatMap(({ plant, z, tint }) =>
    plantBodyParts(plant, z).map(({ part, mesh }) => ({
      id: plant.id,
      mesh,
      color: tint ?? (part === 'trunk' ? TRUNK_COLOR : speciesOr(plant.speciesId, plant.form).crownColor),
    })),
  );

const AREA_COLOR: Record<PlantingArea['kind'], string> = { lawn: '#86a560', meadow: '#a3a869', plants: '#8b7a5e' };

interface Cut {
  holes: PlantingArea['holes'];
  /** The outlines above it: what else changes in those areas cuts nothing. */
  above: readonly unknown[];
  z: number;
  parts: readonly object[];
  mesh: MeshData;
}
const same = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/** Cuts kept of one area: layers above it are switched off and on. */
const CUTS = 4;
const kept = new WeakMap<PlantingArea['boundary'], Cut[]>();
/**
 * The piece of ground an area covers, cut to its outline and holes and to the
 * areas that lie on it; kept while these and the ground stay.
 */
export const areaBody = (model: SceneModel, area: PlantingArea, reader: GroundReader, above: readonly PlantingArea[] = []): MeshData => {
  const z = plantLevelZ(model, area.levelId);
  const ground = areaGround(area, reader);
  const { parts } = ground;
  const outlines = above.flatMap((a) => [a.boundary, a.holes]);
  const was = kept.get(area.boundary) ?? [];
  const hit = was.find((c) => c.holes === area.holes && c.z === z && same(c.above, outlines) && same(c.parts, parts));
  const cut = hit ?? { holes: area.holes, above: outlines, z, parts, mesh: bodyOf(model, area, reader, above) };
  // The last one asked for stays longest.
  kept.set(area.boundary, [cut, ...(kept.get(area.boundary) ?? []).filter((c) => c !== cut)].slice(0, CUTS));
  return cut.mesh;
};

const NOTHING: MeshData = { positions: new Float32Array(0), indices: new Uint32Array(0) };

const bodyOf = (model: SceneModel, area: PlantingArea, reader: GroundReader, above: readonly PlantingArea[]): MeshData =>
  above.length
    ? meshOf(cutAway(trianglesOf(areaBody(model, area, reader)), above))
    : // An area of plants alone draws no ground; its body is there to be clicked.
      (plantingSkinMesh(model, { ...area, ground: 'bed' }, areaGround(area, reader)) ?? NOTHING);

/**
 * Areas as pieces of ground, the smaller cut out of the larger one below it:
 * those of `drawn` that draw ground. The plant engine draws the others, and
 * where the frayed rim of one of those runs over a piece, a strip of the piece
 * lies over the rim.
 */
export const areaPieces = (model: SceneModel, areas: readonly ShownArea[], reader: GroundReader, drawn: (a: ShownArea) => boolean = () => true): Piece[] => {
  const shown = new Map(areas.map((a) => [a.area.id, a]));
  return stackAreas(areas.map((a) => a.area), (a) => shown.get(a.id)!.z, reader)
    .filter(({ area }) => drawsGround(area) && drawn(shown.get(area.id)!))
    .flatMap(({ area, above, rims }) => {
      const face: Piece = { id: area.id, mesh: areaBody(model, area, reader, above), color: shown.get(area.id)!.tint ?? AREA_COLOR[area.kind], over: 0 };
      const strips = rims.filter((r) => !drawn(shown.get(r.area.id)!)).map((r): Piece => ({ ...face, mesh: rimStrip(areaBody(model, area, reader), r.area, r.width, above), over: r.layer + 1 }));
      return [face, ...strips.filter((s) => s.mesh.indices.length > 0)];
    });
};

/** What a click on an area hits: every area whole, the smallest first. */
export const areaClicks = (model: SceneModel, areas: readonly ShownArea[], reader: GroundReader): Piece[] =>
  areas
    .map(({ area }) => ({ area, m2: plantingAreaM2(area) }))
    .sort((a, b) => a.m2 - b.m2 || (a.area.id < b.area.id ? 1 : -1))
    .map(({ area }) => ({ id: area.id, mesh: areaBody(model, area, reader), color: AREA_COLOR[area.kind] }));

/** Works out, an area at a time, what the plants and grounds of `areas` are made of; each is kept, so what asks next has it at once. */
export function* prepareAreas(model: SceneModel, areas: readonly ShownArea[], reader: GroundReader): Generator<void, void> {
  const z = new Map(areas.map((a) => [a.area, a.z]));
  for (const { area } of areas) {
    areaPlants(model, area, reader);
    yield;
  }
  for (const { area, above } of stackAreas(areas.map((a) => a.area), (a) => z.get(a)!, reader)) {
    if (drawsGround(area)) areaBody(model, area, reader, above);
    yield;
  }
  for (const { area } of areas) {
    areaBody(model, area, reader);
    yield;
  }
}

/** Faces this close are one surface, mm. */
const ONE_SURFACE = 2;

/** Raycast of a mesh of `areaClicks`, one hit at most: where areas lie over one another, the smallest takes it. */
export function raycastAreas(this: THREE.Mesh, ray: THREE.Raycaster, hits: THREE.Intersection[]): void {
  const own: THREE.Intersection[] = [];
  THREE.Mesh.prototype.raycast.call(this, ray, own);
  if (!own.length) return;
  const first = own.reduce((a, b) => (b.distance < a.distance ? b : a));
  const across = Math.abs(ray.ray.direction.dot(first.face!.normal));
  const top = own.filter((h) => (h.distance - first.distance) * across < ONE_SURFACE).reduce((a, b) => (b.faceIndex! < a.faceIndex! ? b : a));
  hits.push({ ...top, distance: first.distance });
}

/** The outlines of areas laid on the ground, as line segments. */
export const areaLines = (areas: readonly ShownArea[], reader: GroundReader): number[] => {
  const out: number[] = [];
  for (const { area, z } of areas) {
    const ground = areaGround(area, reader);
    for (const ring of [area.boundary, ...(area.holes ?? [])]) {
      let last: Point | null = null;
      for (let i = 0; i <= ring.length; i++) {
        const a = ring[i % ring.length];
        const b = ring[(i + 1) % ring.length];
        const steps = i === ring.length ? 1 : Math.min(200, Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 1000)));
        for (let k = 0; k < steps; k++) {
          const x = a[0] + ((b[0] - a[0]) * k) / steps;
          const y = a[1] + ((b[1] - a[1]) * k) / steps;
          const p: Point = [x, y, (ground(x, y) ?? z) + 40];
          if (last) out.push(...last, ...p);
          last = p;
        }
      }
    }
  }
  return out;
};
