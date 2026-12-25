/**
 * The surface maps of a material's texture (v122), folded under its texture
 * fields: one slot per map, and one button that takes a whole set of image
 * files and sorts them into the slots by name.
 */
import { useRef, useState } from 'react';
import { TEXTURE_MAP_KINDS, type MaterialTexture, type SurfaceMaterial, type TextureAsset, type TextureMapKind, type TextureSource } from '@core/index';
import { MATERIAL_TEXTURE_ACCEPT, materialTextureFromFile, textureSetFromFiles } from '@state/import3d/materialTexture';
import { NumberInput } from '../NumberInput';

/** Sets (or with null removes) images of a material: its colour image and its surface maps. */
export type SetMaterialMaps = (maps: Partial<Record<TextureMapKind | 'color', (TextureSource & { directX?: boolean }) | null>>) => void;

const HINTS: Record<TextureMapKind, string> = {
  normal: 'Which way the surface leans: joints, grain, dents',
  roughness: 'Dull where it is light, glossy where it is dark',
  metalness: 'Bare metal where it is light',
  ao: 'Darkens cracks and corners',
  arm: 'Occlusion, roughness and metalness in one image (red, green, blue)',
};

export const MaterialMapFields = ({
  mat,
  textures,
  onMaps,
  onUpdate,
  readFile = materialTextureFromFile,
}: {
  mat: SurfaceMaterial;
  textures?: Record<string, TextureAsset>;
  onMaps: SetMaterialMaps;
  onUpdate: (patch: Partial<Omit<MaterialTexture, 'textureId' | 'maps'>>) => void;
  readFile?: (file: File, kind: TextureMapKind | 'color') => Promise<TextureSource | null>;
}) => {
  const input = useRef<HTMLInputElement>(null);
  /** The slot the picker was opened for; null = a set, sorted by name. */
  const slot = useRef<TextureMapKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const t = mat.texture;

  const open = (kind: TextureMapKind | null) => {
    slot.current = kind;
    if (input.current) input.current.multiple = kind === null;
    input.current?.click();
  };
  const pick = async (files: File[]) => {
    if (files.length === 0) return;
    const kind = slot.current;
    setBusy(true);
    setNotice('');
    try {
      if (kind) {
        const src = await readFile(files[0], kind);
        if (src) onMaps({ [kind]: src });
        else setNotice('Not a readable image');
      } else {
        const { images, skipped } = await textureSetFromFiles(files, readFile);
        if (images.length > 0) onMaps(Object.fromEntries(images.map((i) => [i.kind, i.src])));
        if (skipped.length > 0) setNotice(`Not used: ${skipped.join(', ')}`);
      }
    } catch {
      setNotice('Not a readable image');
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="mat-product">
      <summary>Surface maps</summary>
      <input
        ref={input}
        type="file"
        hidden
        accept={MATERIAL_TEXTURE_ACCEPT}
        aria-label="Surface map files"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          void pick(files);
        }}
      />
      {TEXTURE_MAP_KINDS.map(({ kind, label }) => {
        const id = t?.maps?.[kind];
        const asset = id ? textures?.[id] : undefined;
        return (
          <div key={kind} className="settings-field mat-finish">
            <span title={HINTS[kind]}>{label}</span>
            <button className="param-add-btn mat-map-name" disabled={busy} title={asset?.name} aria-label={`${label} map`} onClick={() => open(kind)}>
              {asset?.name ?? 'Choose…'}
            </button>
            {id && (
              <button className="param-del" title={`Remove the ${label.toLowerCase()} map`} onClick={() => onMaps({ [kind]: null })}>
                {'×'}
              </button>
            )}
          </div>
        );
      })}
      {t?.maps?.normal && (
        <div className="settings-field mat-finish">
          <span>Normal strength</span>
          <NumberInput className="pen-weight" min={0} step={0.1} value={t.normalScale ?? 1} aria-label="Normal strength" onCommit={(v) => v >= 0 && onUpdate({ normalScale: v })} />
          <label title="The normal map's green runs down, as DirectX tools write it">
            <input type="checkbox" checked={!!t.directX} onChange={(e) => onUpdate({ directX: e.target.checked })} /> DirectX
          </label>
        </div>
      )}
      <div className="mat-texture-actions">
        <button className="param-add-btn" disabled={busy} title="Pick all the images of a texture set; each goes to its map by name" onClick={() => open(null)}>
          {busy ? 'Reading…' : 'Choose a set…'}
        </button>
        {notice && <span className="mat-texture-error">{notice}</span>}
      </div>
    </details>
  );
};
