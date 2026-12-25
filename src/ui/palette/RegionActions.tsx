import { useStore } from '@state/store';
import type { PaletteState } from '@state/store';
import {
  RENOVATION_STATUSES,
  SURFACE_CLASSES,
  SURFACE_CLASS_LABELS,
  statusOf,
  type RenovationStatus,
  type SurfaceClass,
} from '@core/index';
import { NumberInput } from '../NumberInput';
import { FillSelect } from './shared';
import { PalRow, PalBtn, PalFill, PalDelete } from './pills';
import { RENO_LABELS } from '../panels/SelectionSettingsPanel';
import { PalHead } from './PalHead';

/** Material-region palette: re-assign the region's material, or delete it. */
export const RegionActions = ({ palette }: { palette: PaletteState }) => {
  const t = palette.target;
  const terrainId = t.kind === 'region' ? t.terrainId : '';
  const regionId = t.kind === 'region' ? t.id : '';
  const region = useStore((s) => s.model.terrains[terrainId]?.regions[regionId]);
  const terrain = useStore((s) => s.model.terrains[terrainId]);
  const materials = useStore((s) => s.model.materials);
  const setMaterial = useStore((s) => s.setTerrainRegionMaterial);
  const setRegionFill = useStore((s) => s.setTerrainRegionFill);
  const setRegionRenovation = useStore((s) => s.setTerrainRegionRenovation);
  const setSurfaceClass = useStore((s) => s.setTerrainRegionSurfaceClass);
  const setFinishedLevel = useStore((s) => s.setTerrainRegionFinishedLevel);
  const deleteRegion = useStore((s) => s.deleteTerrainRegion);
  const startRegionAdd = useStore((s) => s.startRegionAdd);
  const startRegionSubtract = useStore((s) => s.startRegionSubtract);

  if (!region) return null;

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{region.name ?? 'Region'}</span>
        <span className="palette-note">{region.outline.length} vertices</span>
      </PalHead>
      <PalRow>
        <PalBtn
          icon="areaAdd"
          label="Add area"
          title="Add area: draw a shape overlapping the region to merge it in"
          onClick={() => startRegionAdd({ kind: 'terrainRegion', terrainId, id: regionId })}
        />
        <PalBtn
          icon="areaSubtract"
          label="Subtract area"
          title="Subtract area: draw a shape overlapping the region to carve it out (a cut-through splits it)"
          onClick={() => startRegionSubtract({ kind: 'terrainRegion', terrainId, id: regionId })}
        />
        <PalFill />
        <PalDelete label="Delete region" onClick={() => deleteRegion(terrainId, regionId)} />
      </PalRow>
      <div className="palette-label">Material</div>
      <div className="move-fields">
        <label>
          <span>Mat</span>
          <select value={region.materialId} onChange={(e) => setMaterial(terrainId, regionId, e.target.value)}>
            {Object.values(materials).map((mat) => (
              <option key={mat.id} value={mat.id}>
                {mat.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <FillSelect value={region.fillId} onChange={(id) => setRegionFill(terrainId, regionId, id)} />
      <div className="palette-label">Site</div>
      <div className="move-fields">
        <label>
          <span>Surface</span>
          <select
            aria-label="Surface class"
            value={region.surfaceClass ?? 'landscaped'}
            onChange={(e) =>
              setSurfaceClass(terrainId, regionId, e.target.value === 'landscaped' ? null : (e.target.value as SurfaceClass))
            }
          >
            {SURFACE_CLASSES.map((c) => (
              <option key={c} value={c}>
                {SURFACE_CLASS_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        <label title="Finished level (mm) for cut and fill; empty = none">
          <span>FL</span>
          <NumberInput
            aria-label="Finished level"
            value={region.finishedLevel ?? null}
            onCommit={(v) => setFinishedLevel(terrainId, regionId, v)}
            onCommitEmpty={() => setFinishedLevel(terrainId, regionId, null)}
          />
        </label>
      </div>
      <div className="palette-label">Renovation</div>
      <div className="move-fields">
        <label>
          <span>Status</span>
          <select
            value={region.renovation ?? ''}
            title="Renovation status of this region: its own, or follow the terrain's"
            onChange={(e) =>
              setRegionRenovation(terrainId, regionId, (e.target.value || null) as RenovationStatus | null)
            }
          >
            <option value="">
              Follow terrain{terrain ? ` (${RENO_LABELS[statusOf(terrain)]})` : ''}
            </option>
            {RENOVATION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {RENO_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
};
