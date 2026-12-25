/**
 * Plants as the drawings and the pick read them: the crown outline in plan,
 * the hit test under the cursor, and the bodies standing on their ground.
 */
import type { Plant, PlantingArea, SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { MeshData } from '../mesh/extrude';
import { TRUNK_COLOR } from './crown';
import { groundReader, plantZ, type GroundReader } from './ground';
import { plantBodyParts, plantTrunk } from './plantBody';
import { speciesOr } from './species';

const RING_STEPS = 48;
const rings = new WeakMap<Plant, Vec2[]>();

/** The crown circle of a plant in plan (world mm), as a ring. */
export const plantCrownRing = (p: Plant): Vec2[] => {
  const hit = rings.get(p);
  if (hit) return hit;
  const r = p.spread / 2;
  const out = Array.from({ length: RING_STEPS }, (_, i): Vec2 => {
    const t = (2 * Math.PI * i) / RING_STEPS;
    return [p.position[0] + r * Math.cos(t), p.position[1] + r * Math.sin(t)];
  });
  rings.set(p, out);
  return out;
};

/** A plant this wide or less picks anywhere on it as firmly as on its outline (mm). */
export const SMALL_PLANT = 1500;

/**
 * How the cursor meets a plant in plan: a distance on the trunk or the crown
 * outline (0 anywhere on a small plant), 'crown' inside the crown of a larger
 * one, null clear of it.
 */
export const plantHit = (p: Plant, point: Vec2, radius: number): number | 'crown' | null => {
  const d = Math.hypot(point[0] - p.position[0], point[1] - p.position[1]);
  const r = p.spread / 2;
  if (d > r + radius) return null;
  if (d <= Math.max(radius, plantTrunk(p) / 2) || (d <= r && p.spread <= SMALL_PLANT)) return 0;
  const edge = Math.abs(d - r);
  return edge <= radius ? edge : 'crown';
};

/** A crown coming down draws in a dry tone. */
const REMOVED_CROWN = '#a3a07a';

/** The crown's colour in the model views: the species' own, or a dry tone for a plant to remove. */
export const plantCrownColor = (p: Pick<Plant, 'speciesId' | 'form' | 'renovation'>): string =>
  p.renovation === 'demolition' ? REMOVED_CROWN : speciesOr(p.speciesId, p.form).crownColor;

export interface StandingPlant {
  plant: Plant;
  /** The height it stands at. */
  z: number;
  parts: { part: 'trunk' | 'crown'; mesh: MeshData; color: string }[];
}

/** Every plant `skip` lets through as its simple body, standing on its ground. */
export const plantBodies = (model: SceneModel, skip: (p: Plant) => boolean = () => false, reader?: GroundReader): StandingPlant[] => {
  const plants = Object.values(model.plants ?? {}).filter((p) => !skip(p));
  if (plants.length === 0) return [];
  const ground = reader ?? groundReader(model);
  return plants.map((plant) => {
    const z = plantZ(model, plant, ground);
    const crown = plantCrownColor(plant);
    return { plant, z, parts: plantBodyParts(plant, z).map((b) => ({ ...b, color: b.part === 'trunk' ? TRUNK_COLOR : crown })) };
  });
};

/** Every record of the planting tables: plants and planting areas. */
export const plantingRecords = (m: SceneModel): (Plant | PlantingArea)[] => [...Object.values(m.plants ?? {}), ...Object.values(m.plantingAreas ?? {})];

/** What a plant is called: its own name, else its species' common name. */
export const plantName = (p: Pick<Plant, 'name' | 'speciesId' | 'form'>): string => p.name?.trim() || speciesOr(p.speciesId, p.form).common;
