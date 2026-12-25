/** Properties of a placed imported 3D model (v61). */
import { NumberInput } from '../../NumberInput';
import { LEVEL_0_ID, seeThroughMaterials, type ImportedModel, type RenovationStatus } from '@core/index';
import { useStore } from '@state/store';
import { PropCard } from '../PropCard';
import { LayerOptions, LevelOptions, PlanDisplayField, RenoOptions } from './shared';
import type { KindPanelEntry, KindPanelProps } from './types';

/** Glass or cloth, for each see-through material of the file: its numbers do not tell them apart. */
const SeeThroughFields = ({ im }: { im: ImportedModel }) => {
  const parts = useStore((s) => s.model.importedModelDefs[im.defId]?.parts);
  const setImportedModelCloth = useStore((s) => s.setImportedModelCloth);
  const materials = seeThroughMaterials(parts ?? []);
  if (materials.length === 0) return null;
  return (
    <details className="rail-more">
      <summary>See-through parts</summary>
      {materials.map(({ key, named, cloth }) => {
        const label = named ? key : `Unnamed ${key}`.trim();
        return (
          <label key={key} className="settings-field">
            <span title={label}>{label}</span>
            <select aria-label={label} value={im.cloth?.[key] ?? cloth ? 'cloth' : 'glass'} onChange={(e) => setImportedModelCloth(im.id, key, e.target.value === 'cloth')}>
              <option value="glass">Glass</option>
              <option value="cloth">Cloth</option>
            </select>
          </label>
        );
      })}
    </details>
  );
};

const ImportedModelPanel = ({ id, slot, ctx }: KindPanelProps) => {
  const model = useStore((s) => s.model);
  const renameImportedModel = useStore((s) => s.renameImportedModel);
  const setImportedModelLevel = useStore((s) => s.setImportedModelLevel);
  const setImportedModelBaseOffset = useStore((s) => s.setImportedModelBaseOffset);
  const setImportedModelLayer = useStore((s) => s.setImportedModelLayer);
  const setImportedModelRenovation = useStore((s) => s.setImportedModelRenovation);
  const setImportedModelTilt = useStore((s) => s.setImportedModelTilt);
  const setImportedModelScale = useStore((s) => s.setImportedModelScale);
  const setImportedModelMaterial = useStore((s) => s.setImportedModelMaterial);
  const deleteImportedModel = useStore((s) => s.deleteImportedModel);
  const importedModel = model.importedModels[id];
  if (!importedModel) return null;
  const materials = Object.values(model.materials);

  switch (slot) {
    case 'name':
      return (
        <input
          type="text"
          className="prop-head-name"
          aria-label="Name"
          title="Name"
          key={importedModel.id}
          defaultValue={importedModel.name}
          onBlur={(e) => renameImportedModel(importedModel.id, e.target.value)}
        />
      );
    case 'head':
      return (
        <PropCard title="Model" icon="place">
          <label className="settings-field">
            <span>Source</span>
            <span title={`Imported from ${model.importedModelDefs[importedModel.defId]?.fileName ?? '?'}`}>
              {model.importedModelDefs[importedModel.defId]?.fileName ?? '(missing definition)'}
            </span>
          </label>
          {/* Tilt + scale re-key the memoised plan projection (a real silhouette
              change); plain move / plan-rotate never do. */}
          <label className="settings-field">
            <span>Tilt X °</span>
            <NumberInput
              value={Math.round(((importedModel.tiltX ?? 0) * 180) / Math.PI)}
              exact={((importedModel.tiltX ?? 0) * 180) / Math.PI}
              step={5}
              title="Rotation about the world X axis (degrees) — recomputes the plan silhouette"
              onCommit={(deg) =>
                setImportedModelTilt(importedModel.id, (deg * Math.PI) / 180, importedModel.tiltY ?? 0)
              }
            />
          </label>
          <label className="settings-field">
            <span>Tilt Y °</span>
            <NumberInput
              value={Math.round(((importedModel.tiltY ?? 0) * 180) / Math.PI)}
              exact={((importedModel.tiltY ?? 0) * 180) / Math.PI}
              step={5}
              title="Rotation about the world Y axis (degrees) — recomputes the plan silhouette"
              onCommit={(deg) =>
                setImportedModelTilt(importedModel.id, importedModel.tiltX ?? 0, (deg * Math.PI) / 180)
              }
            />
          </label>
          <label className="settings-field">
            <span>Scale</span>
            <NumberInput
              value={importedModel.scaleFactor ?? 1}
              step={0.1}
              min={0.001}
              title="Uniform scale on the imported geometry (1 = as imported; GLB imports as metres → mm)"
              onCommit={(v) => v > 0 && setImportedModelScale(importedModel.id, v)}
            />
          </label>
        </PropCard>
      );
    case 'position':
      return (
        <>
          {!ctx.isEditorSpace && (
            <label className="settings-field">
              <span>Home storey</span>
              <select
                value={importedModel.levelId ?? LEVEL_0_ID}
                onChange={(e) => setImportedModelLevel(importedModel.id, e.target.value)}
              >
                <LevelOptions />
              </select>
            </label>
          )}
          <label className="settings-field">
            <span>Height offset</span>
            <NumberInput
              value={Math.round(importedModel.baseOffset ?? 0)}
              exact={importedModel.baseOffset ?? 0}
              step={50}
              title="Base relative to the home storey (mm; +up, −down)"
              onCommit={(v) => setImportedModelBaseOffset(importedModel.id, v)}
            />
          </label>
        </>
      );
    case 'displayTail':
      return (
        <>
          <label className="settings-field">
            <span>Renovation</span>
            <select
              value={importedModel.renovation ?? 'existing'}
              onChange={(e) => setImportedModelRenovation(importedModel.id, e.target.value as RenovationStatus)}
            >
              <RenoOptions />
            </select>
          </label>
          <label className="settings-field">
            <span>Layer</span>
            <select
              value={importedModel.layerId ?? ''}
              title="Organizational layer — hiding the layer hides this model"
              onChange={(e) => setImportedModelLayer(importedModel.id, e.target.value || null)}
            >
              <option value="">No layer</option>
              <LayerOptions />
            </select>
          </label>
          <label className="settings-field">
            <span>Material</span>
            <select
              value={importedModel.materialId ?? ''}
              title="Whole-model surface material for the parts with no look of their own"
              onChange={(e) => setImportedModelMaterial(importedModel.id, e.target.value || null)}
            >
              <option value="">Default</option>
              {materials.map((mat) => (
                <option key={mat.id} value={mat.id}>
                  {mat.name}
                </option>
              ))}
            </select>
          </label>
          <SeeThroughFields im={importedModel} />
          {!ctx.isEditorSpace && <PlanDisplayField ids={[importedModel.id]} />}
        </>
      );
    case 'actions':
      return (
        <div className="settings-actions">
          <button className="settings-subaction danger" onClick={() => deleteImportedModel(importedModel.id)}>
            Delete imported model
          </button>
        </div>
      );
    default:
      return null;
  }
};

export const importedModelPanel: KindPanelEntry = {
  Panel: ImportedModelPanel,
  slots: (m, id) => (m.importedModels[id] ? ['name', 'head', 'position', 'displayTail', 'actions'] : []),
  summary: (m, id) => (m.importedModels[id] ? '1 imported model' : null),
};
