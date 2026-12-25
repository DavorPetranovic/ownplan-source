/**
 * Floating **Materials** editor (Options ▸ Materials). Defines + edits surface
 * materials (colour, 2D hatch, opacity) and assigns one to the selected
 * solid. The hatch is the 2D poché. Each material folds out its finish (how
 * rough, metallic, lacquered or luminous it is in 3D), its image texture
 * (v116: the image drawn on its faces, its surface maps and the real size one
 * repeat covers) and its product data (v103) for the materials legend
 * schedule.
 */
import { useMemo, useRef, useState } from 'react';
import { useStore } from '@state/store';
import {
  DEFAULT_MATERIAL_ID,
  suggestFinishes,
  type HatchPatternId,
  type MaterialProduct,
  type MaterialTexture,
  type SurfaceMaterial,
  type TextureAsset,
  type TextureSource,
} from '@core/index';
import { MATERIAL_TEXTURE_ACCEPT, materialTextureFromFile } from '@state/import3d/materialTexture';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';
import { GestureColor } from '../GestureInput';
import { MaterialFinishFields } from './MaterialFinishFields';
import { MaterialMapFields, type SetMaterialMaps } from './MaterialMapFields';

const HATCHES: (HatchPatternId | '')[] = ['', 'hatch45', 'crosshatch', 'brick', 'concrete', 'earth'];

const PRODUCT_FIELDS: { key: keyof MaterialProduct; label: string }[] = [
  { key: 'manufacturer', label: 'Manufacturer' },
  { key: 'product', label: 'Product' },
  { key: 'colour', label: 'Colour' },
  { key: 'code', label: 'Code' },
];

/** A material's product data, folded under its row (v103). */
export const MaterialProductFields = ({
  mat,
  onChange,
}: {
  mat: SurfaceMaterial;
  onChange: (product: MaterialProduct | undefined) => void;
}) => {
  const p = mat.product ?? {};
  const set = (key: keyof MaterialProduct, v: string) => {
    const next: MaterialProduct = { ...p };
    if (v) next[key] = v;
    else delete next[key];
    onChange(Object.keys(next).length > 0 ? next : undefined);
  };
  return (
    <details className="mat-product">
      <summary>{[p.product, p.code].filter(Boolean).join(' · ') || 'Product'}</summary>
      {PRODUCT_FIELDS.map((f) => (
        <label key={f.key} className="settings-field">
          <span>{f.label}</span>
          <input
            type="text"
            aria-label={f.label}
            key={`${mat.id}-${f.key}-${p[f.key] ?? ''}`}
            defaultValue={p[f.key] ?? ''}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v !== (p[f.key] ?? '')) set(f.key, v);
            }}
          />
        </label>
      ))}
    </details>
  );
};

const round = (v: number, digits = 0): number => {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
};

/**
 * A material's image texture, folded under its row (v116): pick, replace or
 * remove the image, and set how it lies on a face. `asset` is the image the
 * material draws (null: none, or its image is gone). `readFile` turns a picked
 * file into a texture source (null: not a readable image).
 */
export const MaterialTextureFields = ({
  mat,
  asset,
  onSet,
  onUpdate,
  textures,
  onMaps,
  readFile = materialTextureFromFile,
}: {
  mat: SurfaceMaterial;
  asset: TextureAsset | null;
  /** The model's images, for the names of the surface maps. */
  textures?: Record<string, TextureAsset>;
  /** Sets or removes images of the set; absent = no surface maps are offered. */
  onMaps?: SetMaterialMaps;
  onSet: (src: TextureSource | null) => void;
  onUpdate: (patch: Partial<Omit<MaterialTexture, 'textureId' | 'maps'>>) => void;
  readFile?: (file: File) => Promise<TextureSource | null>;
}) => {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const t = asset || mat.texture?.maps ? mat.texture : undefined;
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setFailed(false);
    try {
      const src = await readFile(file);
      if (src) onSet(src);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  const [w, h] = t?.size ?? [0, 0];
  const [ox, oy] = t?.offset ?? [0, 0];
  return (
    <details className="mat-product">
      <summary>{asset ? `Texture · ${asset.name}` : 'Texture'}</summary>
      <input
        ref={input}
        type="file"
        hidden
        accept={MATERIAL_TEXTURE_ACCEPT}
        aria-label="Texture image file"
        onChange={(e) => void pick(e.target.files?.[0])}
      />
      <div className="mat-texture-actions">
        <button className="param-add-btn" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? 'Reading…' : asset ? 'Replace image…' : 'Choose image…'}
        </button>
        {asset && (
          <button className="param-add-btn" onClick={() => onSet(null)}>
            Remove
          </button>
        )}
        {failed && <span className="mat-texture-error">Not a readable image</span>}
      </div>
      {t && (
        <>
          <label className="settings-field">
            <span>Width</span>
            <NumberInput
              min={1}
              value={round(w, 1)}
              exact={w}
              aria-label="Texture width"
              title="Real width one repeat of the image covers (mm); the height follows in proportion"
              onCommit={(v) => v > 0 && onUpdate({ size: [v, (h * v) / w] })}
            />
          </label>
          <label className="settings-field">
            <span>Height</span>
            <NumberInput
              min={1}
              value={round(h, 1)}
              exact={h}
              aria-label="Texture height"
              title="Real height one repeat of the image covers (mm)"
              onCommit={(v) => v > 0 && onUpdate({ size: [w, v] })}
            />
          </label>
          <label className="settings-field">
            <span>Rotation</span>
            <NumberInput
              value={round(((t.rotation ?? 0) * 180) / Math.PI, 2)}
              aria-label="Texture rotation"
              title="Turn of the image on the face (degrees, anticlockwise)"
              onCommit={(v) => onUpdate({ rotation: (v * Math.PI) / 180 })}
            />
          </label>
          <label className="settings-field">
            <span>Offset</span>
            <span className="settings-inline">
              <NumberInput
                value={round(ox, 1)}
                exact={ox}
                aria-label="Texture offset along its width"
                title="Shift of the image along its width (mm)"
                onCommit={(v) => onUpdate({ offset: [v, oy] })}
              />
              <NumberInput
                value={round(oy, 1)}
                exact={oy}
                aria-label="Texture offset along its height"
                title="Shift of the image along its height (mm)"
                onCommit={(v) => onUpdate({ offset: [ox, v] })}
              />
            </span>
          </label>
        </>
      )}
      {onMaps && <MaterialMapFields mat={mat} textures={textures} onMaps={onMaps} onUpdate={onUpdate} />}
    </details>
  );
};

export const MaterialsWindow = ({ onClose }: { onClose: () => void }) => {
  const materials = useStore((s) => s.model.materials);
  const textures = useStore((s) => s.model.textures);
  const setMaterialTexture = useStore((s) => s.setMaterialTexture);
  const updateMaterialTexture = useStore((s) => s.updateMaterialTexture);
  const setMaterialMaps = useStore((s) => s.setMaterialMaps);
  const applyMaterialFinishes = useStore((s) => s.applyMaterialFinishes);
  const suggestions = useMemo(() => suggestFinishes(materials), [materials]);
  const addMaterial = useStore((s) => s.addMaterial);
  const updateMaterial = useStore((s) => s.updateMaterial);
  const deleteMaterial = useStore((s) => s.deleteMaterial);
  const setExtrusionMaterial = useStore((s) => s.setExtrusionMaterial);
  const selectedExtrusionId = useStore((s) => s.selectedExtrusionId);

  return (
    <FloatingPalette
      title="Materials"
      storageKey="cadd.materialsWindow.rect"
      defaultRect={{ x: 380, y: 160, w: 380, h: 420 }}
      onClose={onClose}
    >
      {Object.values(materials).map((mat) => (
        <div key={mat.id}>
        <div className="pen-row">
          <GestureColor
            gestureKey={`material-color:${mat.id}`}
            className="pen-swatch"
            value={mat.color}
            title="Material colour"
            onValue={(v) => updateMaterial(mat.id, { color: v })}
          />
          <input
            key={mat.name}
            className="space-name"
            defaultValue={mat.name}
            title="Material name"
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v && v !== mat.name) updateMaterial(mat.id, { name: v });
              else e.target.value = mat.name;
            }}
          />
          <select
            className="pen-linetype"
            value={mat.hatchId ?? ''}
            title="2D hatch pattern (poché)"
            onChange={(e) => updateMaterial(mat.id, { hatchId: e.target.value || undefined })}
          >
            {HATCHES.map((h) => (
              <option key={h || 'none'} value={h}>
                {h || 'no hatch'}
              </option>
            ))}
          </select>
          <NumberInput
            className="pen-weight"
            min={0}
            max={1}
            step={0.05}
            value={mat.opacity ?? 1}
            title="Opacity (1 = opaque)"
            aria-label="Opacity"
            onCommit={(v) => {
              const next = Math.min(1, Math.max(0, v));
              if (next !== (mat.opacity ?? 1)) updateMaterial(mat.id, { opacity: next >= 1 ? undefined : next });
            }}
          />
          <button
            className="param-add-btn"
            disabled={!selectedExtrusionId}
            title="Assign this material to the selected solid"
            onClick={() => selectedExtrusionId && setExtrusionMaterial(selectedExtrusionId, mat.id)}
          >
            ←sel
          </button>
          <button className="param-del danger" title="Delete material" disabled={mat.id === DEFAULT_MATERIAL_ID} onClick={() => deleteMaterial(mat.id)}>
            {'×'}
          </button>
        </div>
        <MaterialFinishFields mat={mat} onChange={(patch) => updateMaterial(mat.id, patch)} />
        <MaterialTextureFields
          mat={mat}
          asset={(mat.texture?.textureId && textures?.[mat.texture.textureId]) || null}
          textures={textures}
          onSet={(src) => setMaterialTexture(mat.id, src)}
          onMaps={(maps) => setMaterialMaps(mat.id, maps)}
          onUpdate={(patch) => updateMaterialTexture(mat.id, patch)}
        />
        <MaterialProductFields mat={mat} onChange={(product) => updateMaterial(mat.id, { product })} />
        </div>
      ))}
      <div className="pen-row pen-add">
        <button className="param-add-btn" onClick={() => addMaterial()} title="Add a material">
          + Material
        </button>
        {suggestions.length > 0 && (
          <button
            className="param-add-btn"
            title={suggestions.map((x) => `${materials[x.id].name}: ${x.preset.label.toLowerCase()}`).join('\n')}
            onClick={applyMaterialFinishes}
          >
            Finishes from names
          </button>
        )}
      </div>
    </FloatingPalette>
  );
};
