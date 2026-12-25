/**
 * Floating **Slab Types** editor (Options, Slab Types). Each slab type is a
 * named build-up of layers listed top to bottom: name, material (its colour
 * fills the layer in a section) and thickness. The total is the thickness of
 * every slab using the type. Drag/resize/persist chrome comes from FloatingPalette.
 */
import { useStore } from '@state/store';
import { slabTypeThickness, type SlabLayer, type SlabType } from '@core/index';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';

/** A name field that commits on Enter or blur; an empty name is refused. */
const NameInput = ({ value, label, onCommit }: { value: string; label: string; onCommit: (v: string) => void }) => (
  <input
    key={value}
    className="space-name"
    defaultValue={value}
    aria-label={label}
    title={label}
    onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    onBlur={(e) => {
      const v = e.target.value.trim();
      if (v && v !== value) onCommit(v);
      else e.target.value = value;
    }}
  />
);

const TypeEditor = ({ type }: { type: SlabType }) => {
  const materials = useStore((s) => s.model.materials);
  const users = useStore((s) => Object.values(s.model.extrusions).filter((e) => e.slabTypeId === type.id).length);
  const updateSlabType = useStore((s) => s.updateSlabType);
  const duplicateSlabType = useStore((s) => s.duplicateSlabType);
  const deleteSlabType = useStore((s) => s.deleteSlabType);
  const setLayers = (layers: SlabLayer[]) => updateSlabType(type.id, { layers });
  const patchLayer = (i: number, patch: Partial<SlabLayer>) =>
    setLayers(type.layers.map((l, j) => {
      if (j !== i) return l;
      const next = { ...l, ...patch };
      if (!next.materialId) delete next.materialId;
      return next;
    }));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= type.layers.length) return;
    const next = [...type.layers];
    [next[i], next[j]] = [next[j], next[i]];
    setLayers(next);
  };

  return (
    <div className="slab-type" data-slab-type={type.id}>
      <div className="pen-row">
        <NameInput value={type.name} label="Slab type name" onCommit={(name) => updateSlabType(type.id, { name })} />
        <span className="muted small" title="Total thickness (mm)">{`${Math.round(slabTypeThickness(type))} mm`}</span>
        <span className="muted small" title="Slabs using this type">{users}</span>
        <button className="param-del" title="Duplicate slab type" onClick={() => duplicateSlabType(type.id)}>
          {'⧉'}
        </button>
        <button className="param-del danger" title="Delete slab type (its slabs keep their thickness)" onClick={() => deleteSlabType(type.id)}>
          {'×'}
        </button>
      </div>
      {type.layers.map((l, i) => (
        <div className="pen-row slab-layer" key={i}>
          <NameInput value={l.name} label={`Layer ${i + 1} name`} onCommit={(name) => patchLayer(i, { name })} />
          <select
            value={l.materialId ?? ''}
            aria-label={`Layer ${i + 1} material`}
            title="Material (section fill colour)"
            onChange={(e) => patchLayer(i, { materialId: e.target.value || undefined })}
          >
            <option value="">Default</option>
            {Object.values(materials).map((mat) => (
              <option key={mat.id} value={mat.id}>
                {mat.name}
              </option>
            ))}
          </select>
          <NumberInput
            className="pen-weight"
            min={1}
            step={5}
            value={Math.round(l.thickness)}
            exact={l.thickness}
            aria-label={`Layer ${i + 1} thickness`}
            title="Thickness (mm)"
            onCommit={(v) => v > 0 && patchLayer(i, { thickness: v })}
          />
          <button className="param-del" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
            {'↑'}
          </button>
          <button className="param-del" title="Move down" disabled={i === type.layers.length - 1} onClick={() => move(i, 1)}>
            {'↓'}
          </button>
          <button
            className="param-del danger"
            title={type.layers.length === 1 ? 'A slab type keeps at least one layer' : 'Remove layer'}
            disabled={type.layers.length === 1}
            onClick={() => setLayers(type.layers.filter((_, j) => j !== i))}
          >
            {'×'}
          </button>
        </div>
      ))}
      <div className="pen-row pen-add">
        <button className="param-add-btn" title="Add a layer at the bottom" onClick={() => setLayers([...type.layers, { name: 'Layer', thickness: 50 }])}>
          + Layer
        </button>
      </div>
    </div>
  );
};

export const SlabTypesWindow = ({ onClose }: { onClose: () => void }) => {
  const slabTypes = useStore((s) => s.model.slabTypes);
  const addSlabType = useStore((s) => s.addSlabType);
  const list = Object.values(slabTypes ?? {});

  return (
    <FloatingPalette
      title="Slab Types"
      storageKey="cadd.slabTypesWindow.rect"
      defaultRect={{ x: 400, y: 150, w: 420, h: 380 }}
      onClose={onClose}
    >
      {list.map((t) => (
        <TypeEditor key={t.id} type={t} />
      ))}
      <div className="pen-row pen-add">
        <button className="param-add-btn" onClick={() => addSlabType()} title="Add a slab type">
          + Slab type
        </button>
      </div>
    </FloatingPalette>
  );
};
