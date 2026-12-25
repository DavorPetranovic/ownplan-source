/**
 * The plants and planting areas one 3D tile shows: its layer and renovation
 * filters applied, every plant standing on the ground below it.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  areaPlants,
  groundReader,
  isRenoHidden,
  keptReader,
  onBooleanEngineReady,
  plantLevelZ,
  plantZ,
  renoStyle,
  speciesOr,
  statusOf,
  SCATTER_STRIDE,
  type GroundReader,
  type Id,
  type Plant,
  type PlantingArea,
  type RenovationStatus,
  type SceneModel,
  type ScatterResult,
} from '@core/index';
import { useStore } from '@state/store';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';

export interface ShownPlant {
  plant: Plant;
  z: number;
  /** The colour the renovation filter asks for. */
  tint?: string;
}
export interface ShownArea {
  area: PlantingArea;
  z: number;
  tint?: string;
}
export interface ShownPlanting {
  plants: ShownPlant[];
  areas: ShownArea[];
  ground: GroundReader;
}

/** The ground of the model; the same object while the terrains and the slabs under planting did not change. */
export const useGround = (model: SceneModel): GroundReader => {
  const kept = useRef<GroundReader | null>(null);
  // Slabs and terrains that others cut are read as cut once the engine has loaded.
  const [engine, setEngine] = useState(0);
  useEffect(() => onBooleanEngineReady(() => setEngine((n) => n + 1)), []);
  return useMemo(() => {
    return (kept.current = keptReader(kept.current, groundReader(model)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, engine]);
};

export const usePlanting = (): ShownPlanting => {
  const model = useStore((s) => s.model);
  const hidden = useHiddenLayerIds3d();
  const reno = useRenoContext3d();
  const ground = useGround(model);
  const { plants, plantingAreas, levels } = model;
  return useMemo(() => {
    const shown = (e: { id: Id; layerId?: Id; renovation?: RenovationStatus }): boolean => !(e.layerId && hidden[e.layerId]) && !isRenoHidden(e, reno);
    const tint = (e: { renovation?: RenovationStatus }): string | undefined => renoStyle(statusOf(e), reno)?.materialColor;
    const m = { levels } as SceneModel;
    return {
      plants: Object.values(plants ?? {}).filter(shown).map((plant) => ({ plant, z: plantZ(m, plant, ground), tint: tint(plant) })),
      areas: Object.values(plantingAreas ?? {}).filter(shown).map((area) => ({ area, z: plantLevelZ(m, area.levelId), tint: tint(area) })),
      ground,
    };
  }, [plants, plantingAreas, levels, hidden, reno, ground]);
};

/** The plants of the areas, kept per area while its recipe and ground stay. */
export const scatterOf = (p: ShownPlanting): ScatterResult[] =>
  p.areas.flatMap(({ area }) => {
    const s = areaPlants(useStore.getState().model, area, p.ground);
    return s.count ? [s] : [];
  });

/** Most scattered plants a view shows as bodies. */
const BODY_LIMIT = 1500;

/**
 * Scattered plants as records, to be drawn as bodies: trees and shrubs in a
 * view without pictures; where pictures stand, every plant whose species is
 * not among the `pictured`. Too many are thinned evenly.
 */
export const scatterBodies = (scattered: readonly ScatterResult[], pictured: ReadonlySet<string> | null = null): ShownPlant[] => {
  const out: ShownPlant[] = [];
  const lists = scattered.map((s) => {
    const species = s.species.map((id) => speciesOr(id, 'plant'));
    const wanted = s.species.map((id, k) => (pictured ? !pictured.has(id) : species[k].form === 'tree' || species[k].form === 'shrub'));
    return { s, species, wanted };
  });
  let total = 0;
  for (const { s, wanted } of lists) wanted.forEach((w, k) => (total += w ? s.perSpecies[k] : 0));
  const share = Math.min(1, BODY_LIMIT / Math.max(1, total));
  let due = 1 - share;
  for (const { s, species, wanted } of lists) {
    for (let i = 0; i < s.count; i++) {
      const o = i * SCATTER_STRIDE;
      const k = s.data[o + 7];
      if (!wanted[k]) continue;
      due += share;
      if (due < 1 - 1e-9) continue;
      due -= 1;
      const sp = species[k];
      const height = s.data[o + 3];
      out.push({
        plant: {
          id: '', speciesId: sp.id, form: sp.form, position: [s.data[o], s.data[o + 1]], height,
          spread: (sp.spread[1] * height) / sp.height[1], rotation: s.data[o + 4], seed: i,
        },
        z: s.data[o + 2],
      });
    }
  }
  return out;
};
