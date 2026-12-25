/**
 * Floating **Wall Types** window (Options > Resources > Wall Types, v96, gap
 * G09): the reusable build-ups walls take their skins and thickness from. A
 * list of the model's types on the left (mark, name, total thickness); on the
 * right the selected type drawn as a strip of its skins (left face at the
 * left, the core framed), its name and mark, and its skins: name, function,
 * material and thickness, with buttons to move a skin, put it in or out of
 * the core, and remove it. Follows the Profiles window.
 */
import { useEffect, useMemo, useState } from 'react';
import { useStore } from '@state/store';
import {
  WALL_SKIN_FUNCTIONS,
  WALL_SKIN_FUNCTION_LABELS,
  WALL_TYPE_PRESETS,
  movedSkin,
  removedSkin,
  toggledCore,
  wallSkinColor,
  wallTypeThickness,
  wallTypeUsage,
  type SceneModel,
  type WallSkin,
  type WallSkinFunction,
  type WallType,
} from '@core/index';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';
import './sectionProfiles.css';
import './wallTypes.css';

const fmt = (v: number): string => String(Math.round(v * 10) / 10);

/** The skins as a strip, left face at the left, widths to scale, the core framed. */
export const WallTypeStrip = ({ model, type }: { model: Pick<SceneModel, 'materials'>; type: WallType }) => {
  const total = wallTypeThickness(type) || 1;
  let x = 0;
  const cells = type.skins.map((k, i) => {
    const w = (k.thickness / total) * 100;
    const cell = { x, w, color: wallSkinColor(model, k), i };
    x += w;
    return cell;
  });
  const c0 = cells[type.core[0]];
  const c1 = cells[type.core[1]];
  return (
    <svg className="wt-strip" viewBox="0 0 100 20" preserveAspectRatio="none" role="img" aria-label={`${type.name}: ${fmt(total)} mm`}>
      {cells.map((c) => (
        <rect key={c.i} x={c.x} y={2} width={c.w} height={16} fill={c.color} data-skin={c.i} />
      ))}
      {c0 && c1 && <rect className="wt-core" x={c0.x} y={0.6} width={c1.x + c1.w - c0.x} height={18.8} />}
    </svg>
  );
};

const SkinRow = ({
  model,
  type,
  index,
  onChange,
}: {
  model: SceneModel;
  type: WallType;
  index: number;
  onChange: (patch: Partial<Omit<WallType, 'id'>>) => void;
}) => {
  const k = type.skins[index];
  const n = type.skins.length;
  const inCore = index >= type.core[0] && index <= type.core[1];
  const setSkin = (patch: Partial<WallSkin>) => onChange({ skins: type.skins.map((s, i) => (i === index ? { ...s, ...patch } : s)) });
  const move = (d: -1 | 1) => onChange(movedSkin(type, index, d));
  const remove = () => onChange(removedSkin(type, index));
  return (
    <div className="wt-skin" data-skin-row={index}>
      <span className="wt-swatch" style={{ background: wallSkinColor(model, k) }} />
      <input
        type="text"
        aria-label={`Skin ${index + 1} name`}
        key={`${type.id}:${index}:${k.name}`}
        defaultValue={k.name}
        placeholder={WALL_SKIN_FUNCTION_LABELS[k.function]}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        onBlur={(e) => e.target.value !== k.name && setSkin({ name: e.target.value })}
      />
      <select aria-label={`Skin ${index + 1} function`} value={k.function} onChange={(e) => setSkin({ function: e.target.value as WallSkinFunction })}>
        {WALL_SKIN_FUNCTIONS.map((f) => (
          <option key={f} value={f}>
            {WALL_SKIN_FUNCTION_LABELS[f]}
          </option>
        ))}
      </select>
      <select
        aria-label={`Skin ${index + 1} material`}
        value={k.materialId && model.materials[k.materialId] ? k.materialId : ''}
        onChange={(e) => {
          const { materialId: _drop, ...rest } = k;
          onChange({ skins: type.skins.map((s, i) => (i === index ? (e.target.value ? { ...rest, materialId: e.target.value } : rest) : s)) });
        }}
      >
        <option value="">No material</option>
        {Object.values(model.materials).map((mat) => (
          <option key={mat.id} value={mat.id}>
            {mat.name}
          </option>
        ))}
      </select>
      <span className="prop-num">
        <NumberInput aria-label={`Skin ${index + 1} thickness`} value={k.thickness} min={0.1} step={5} onCommit={(v) => v > 0 && setSkin({ thickness: v })} />
      </span>
      <span className="wt-skin-btns">
        <button type="button" aria-label="Core" aria-pressed={inCore} title="In the core" onClick={() => onChange({ core: toggledCore(type.core, index) })}>
          C
        </button>
        <button type="button" aria-label="Move up" title="Move toward the left face" disabled={index === 0} onClick={() => move(-1)}>
          ↑
        </button>
        <button type="button" aria-label="Move down" title="Move toward the right face" disabled={index === n - 1} onClick={() => move(1)}>
          ↓
        </button>
        <button type="button" aria-label="Remove skin" title="Remove this skin" className="danger" disabled={n <= 1} onClick={remove}>
          ×
        </button>
      </span>
    </div>
  );
};

export const WallTypesWindow = ({ onClose }: { onClose: () => void }) => {
  const model = useStore((s) => s.model);
  const addWallType = useStore((s) => s.addWallType);
  const duplicateWallType = useStore((s) => s.duplicateWallType);
  const updateWallType = useStore((s) => s.updateWallType);
  const deleteWallType = useStore((s) => s.deleteWallType);
  const focus = useStore((s) => s.wallTypesFocus);

  const types = model.wallTypes ?? {};
  const all = Object.values(types);
  const [selectedId, setSelectedId] = useState<string>(focus && types[focus.id] ? focus.id : all[0]?.id ?? '');
  useEffect(() => {
    if (focus && useStore.getState().model.wallTypes?.[focus.id]) setSelectedId(focus.id);
  }, [focus]);
  useEffect(() => {
    if (!types[selectedId] && all.length) setSelectedId(all[0].id);
  }, [types, selectedId, all]);

  const usage = useMemo(() => wallTypeUsage(model), [model]);
  const t = types[selectedId];
  const select = (id: string) => id && setSelectedId(id);

  return (
    <FloatingPalette
      title="Wall Types"
      storageKey="cadd.wallTypesWindow.rect"
      defaultRect={{ x: 300, y: 100, w: 700, h: 460 }}
      minW={560}
      minH={320}
      onClose={onClose}
    >
      <div className="lines-editor section-profiles wall-types">
        <div className="lines-list">
          {all.map((x) => {
            const n = usage[x.id] ?? 0;
            return (
              <button
                key={x.id}
                className={`lines-list-item sp-row${x.id === selectedId ? ' active' : ''}`}
                onClick={() => setSelectedId(x.id)}
                title={`${x.name}: used by ${n === 1 ? '1 wall' : `${n} walls`}`}
                data-wall-type={x.id}
              >
                <span className="wt-mark">{x.mark}</span>
                <span className="lines-list-name sp-row-name">{x.name}</span>
                <span className="sp-row-size">{fmt(wallTypeThickness(x))}</span>
              </button>
            );
          })}
          {all.length === 0 && <p className="muted small">No wall types yet.</p>}
          <div className="sp-list-foot">
            <select
              aria-label="New wall type"
              value=""
              onChange={(e) => {
                if (e.target.value !== '') select(addWallType(Number(e.target.value)));
              }}
            >
              <option value="">New from…</option>
              {WALL_TYPE_PRESETS.map((p, i) => (
                <option key={p.name} value={i}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {t && (
          <div className="lines-detail">
            <label className="settings-field">
              <span>Name</span>
              <input
                type="text"
                aria-label="Name"
                key={`${t.id}:${t.name}`}
                defaultValue={t.name}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== t.name) updateWallType(t.id, { name: v });
                  else e.target.value = t.name;
                }}
              />
            </label>
            <label className="settings-field">
              <span>Mark</span>
              <input
                type="text"
                aria-label="Mark"
                key={`${t.id}:m:${t.mark}`}
                defaultValue={t.mark}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v !== t.mark) updateWallType(t.id, { mark: v });
                }}
              />
            </label>

            <WallTypeStrip model={model} type={t} />
            <div className="wt-total" data-total={wallTypeThickness(t)}>
              Total {fmt(wallTypeThickness(t))} mm
            </div>

            <div className="wt-skins">
              {t.skins.map((_, i) => (
                <SkinRow key={`${t.id}:${i}`} model={model} type={t} index={i} onChange={(patch) => updateWallType(t.id, patch)} />
              ))}
            </div>

            <div className="lines-detail-foot">
              <button
                className="param-add-btn"
                title="Add a skin on the right face"
                onClick={() => updateWallType(t.id, { skins: [...t.skins, { name: '', thickness: 10, function: 'finish' }] })}
              >
                Add skin
              </button>
              <button className="param-add-btn" title="Copy this wall type" onClick={() => select(duplicateWallType(t.id))}>
                Duplicate
              </button>
              <button
                className="param-del danger"
                title="Delete this wall type: its walls keep their thickness as plain walls"
                onClick={() => deleteWallType(t.id)}
              >
                Delete
              </button>
            </div>
          </div>
        )}
      </div>
    </FloatingPalette>
  );
};
