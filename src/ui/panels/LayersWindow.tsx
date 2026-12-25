/**
 * Floating **Layers** editor (Options ▸ Layers). Create named layers, toggle
 * each one's visibility, rename or delete them, and (under a separator) toggle
 * the DXF underlay layers per loaded reference. Moved out of the right sidebar
 * into a floating window so the inspector spine stays quiet; the model layer
 * definitions are persisted/undoable, while their on/off visibility is transient
 * view state (`hiddenLayerIds`), mirroring the link-label toggle.
 */
import { useMemo, useState } from 'react';
import { useStore } from '@state/store';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import { byLayerName, layerUsage } from '@core/index';
import { FloatingPalette } from '../FloatingPalette';

/** Convert a 24-bit RGB integer to a CSS hex colour string. */
const numToHex = (n: number): string => '#' + Math.abs(n).toString(16).padStart(6, '0');

/** DXF layer rows shown beneath the model layers, one subsection per loaded DXF reference. */
const DxfLayersSection = () => {
  const references = useStore((s) => s.model.references);
  const entries = useDxfDrawings((s) => s.entries);
  const hiddenDxfLayers = useDxfDrawings((s) => s.hiddenDxfLayers);
  const toggleDxfLayer = useDxfDrawings((s) => s.toggleDxfLayer);

  const dxfRefs = Object.values(references).filter((r) => r.kind === 'dxf');
  if (dxfRefs.length === 0) return null;

  const sections = dxfRefs.flatMap((ref) => {
    const entry = entries[ref.id];
    if (entry?.status !== 'ready' || !entry.prepared) return [];
    const layers = Object.entries(entry.prepared.layers);
    if (layers.length === 0) return [];
    return [{ ref, layers, hidden: new Set(hiddenDxfLayers[ref.id] ?? []) }];
  });

  if (sections.length === 0) return null;

  return (
    <>
      <div className="dxf-layers-header">DXF Layers</div>
      {sections.map(({ ref, layers, hidden }) => (
        <div key={ref.id}>
          <div className="dxf-ref-label">{ref.name}</div>
          {layers.map(([name, def]) => {
            const isHidden = hidden.has(name);
            return (
              <div key={name} className={`dxf-layer-row${isHidden ? ' off' : ''}`}>
                <button
                  className={`layer-vis${isHidden ? ' off' : ''}`}
                  title={isHidden ? 'Hidden — click to show' : 'Visible — click to hide'}
                  onClick={() => toggleDxfLayer(ref.id, name)}
                >
                  {isHidden ? '—' : '\u{1F441}'}
                </button>
                <span
                  className="dxf-layer-color"
                  style={{ backgroundColor: def.color > 0 ? numToHex(def.color) : '#808080' }}
                  title={`Color: ${def.color > 0 ? numToHex(def.color) : 'default'}`}
                />
                <span className="dxf-layer-name">{name}</span>
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
};

export const LayersWindow = ({ onClose }: { onClose: () => void }) => {
  const hasDxfRefs = useStore((s) => Object.values(s.model.references).some((r) => r.kind === 'dxf'));
  const layers = useStore((s) => s.model.layers);
  const model = useStore((s) => s.model);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const toggleLayerVisibility = useStore((s) => s.toggleLayerVisibility);
  const addLayer = useStore((s) => s.addLayer);
  const renameLayer = useStore((s) => s.renameLayer);
  const deleteLayer = useStore((s) => s.deleteLayer);

  const [name, setName] = useState('');

  const list = Object.values(layers).sort(byLayerName);

  // How many elements of every layered kind sit on each layer (usage hint).
  const usage = useMemo(() => layerUsage(model), [model]);

  const submit = () => {
    addLayer(name);
    setName('');
  };

  return (
    <FloatingPalette
      title="Layers"
      storageKey="cadd.layersWindow.rect"
      defaultRect={{ x: 380, y: 160, w: 300, h: 340 }}
      onClose={onClose}
    >
      {list.length === 0 && !hasDxfRefs && <p className="muted">No layers yet.</p>}

      {list.map((layer) => {
        const hidden = hiddenLayerIds[layer.id] === true;
        const count = usage.get(layer.id) ?? 0;
        return (
          <div className={`layer-row${hidden ? ' off' : ''}`} key={layer.id}>
            <button
              className={`layer-vis${hidden ? ' off' : ''}`}
              aria-pressed={!hidden}
              title={hidden ? 'Hidden — click to show' : 'Visible — click to hide'}
              onClick={() => toggleLayerVisibility(layer.id)}
            >
              {hidden ? '—' : '\u{1F441}'}
            </button>
            <input
              key={layer.name}
              className="layer-name"
              type="text"
              defaultValue={layer.name}
              title="Rename layer"
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v && v !== layer.name) renameLayer(layer.id, v);
                else e.target.value = layer.name;
              }}
            />
            <span className="layer-count muted small" title="Elements on this layer">
              {count}
            </span>
            <button
              className="param-del danger"
              title={count > 0 ? `Delete layer (unassigns ${count} element${count > 1 ? 's' : ''})` : 'Delete layer'}
              onClick={() => deleteLayer(layer.id)}
            >
              {'×'}
            </button>
          </div>
        );
      })}

      <DxfLayersSection />

      <div className="layer-row layer-add">
        <span className="layer-vis-spacer" />
        <input
          className="layer-name"
          type="text"
          placeholder="New layer"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
        />
        <button className="param-add-btn" onClick={submit} title="Add layer">
          Add
        </button>
      </div>
    </FloatingPalette>
  );
};
