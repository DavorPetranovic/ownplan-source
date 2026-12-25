/**
 * The view preset dialog (v72): every setting a view preset carries, each
 * written at once (one undo step per change) through `updateViewPreset`.
 * Opened from a preset row (double-click, Enter, its button, the context
 * menu's Edit preset…) and right after + New > View preset.
 *
 * A field the preset leaves unset ("Left to each view") stays each view's
 * own; the trace is screen only and never prints. The preset is read from
 * the host model, so the dialog works while a project item is open.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  DEFAULT_TRACE_REF_COLOR,
  hostSpaceIdOf,
  layerPresetStates,
  resolveViewSettings,
  type Id,
  type SceneModel,
  type ViewPreset,
} from '@core/index';
import { useStore, hostModel } from '@state/store';
import { traceTargets } from '../traceTargets';
import { clearPresetCreated, foldPresetRename, presetJustCreated } from './navActions';
import { NavIcon } from './navIcons';
import './viewPresetDialog.css';

const st = () => useStore.getState();

/** The common drawing scales offered (1:n). */
export const PRESET_SCALES = [1, 5, 10, 20, 50, 100, 200, 500, 1000];

type Settings = NonNullable<Parameters<ReturnType<typeof st>['updateViewPreset']>[1]['settings']>;

/** Preset edits act on the model: an open item closes first, the Properties rail keeps its item. */
const onHost = (fn: () => void) => {
  const rail = st().railItem;
  st().ensureHostActive();
  if (rail && !st().railItem) st().setRailItem(rail);
  fn();
};

const write = (presetId: Id, settings: Settings) => onHost(() => st().updateViewPreset(presetId, { settings }));

/** How many views show through the preset (directly or through a folder), and how many folders carry it. */
export const presetUse = (m: SceneModel, presetId: Id): { views: number; folders: number } => ({
  views: Object.values(m.views).filter((v) => resolveViewSettings(v, m).viewPresetId === presetId).length,
  folders: Object.values(m.viewFolders).filter((f) => f.viewPresetId === presetId).length,
});

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="vpd-row">
    <span className="vpd-l">{label}</span>
    {children}
  </label>
);

const NameField = ({ preset, autoFocus }: { preset: ViewPreset; autoFocus: boolean }) => {
  const [name, setName] = useState(preset.name);
  const ref = useRef<HTMLInputElement>(null);
  // A rename from elsewhere (the Navigator, undo) shows here.
  useEffect(() => setName(preset.name), [preset.name]);
  useEffect(() => {
    if (!autoFocus) return;
    ref.current?.focus();
    ref.current?.select();
  }, [autoFocus]);
  const commit = () => {
    const n = name.trim();
    if (!n || n === preset.name) {
      setName(preset.name);
      return;
    }
    onHost(() => st().updateViewPreset(preset.id, { name: n }));
    foldPresetRename(preset.id);
  };
  return (
    <Field label="Name">
      <input
        ref={ref}
        type="text"
        value={name}
        aria-label="Name"
        onChange={(e) => setName(e.target.value)}
        onBlur={(e) => {
          // Escape cancels: the old name comes back and nothing is written.
          if (e.currentTarget.dataset.vpdCancel !== undefined) {
            delete e.currentTarget.dataset.vpdCancel;
            setName(preset.name);
            return;
          }
          commit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
      />
    </Field>
  );
};

/** The trace colour: written once the picker closes (the native change event), one undo step. */
const Swatch = ({ color, onPick }: { color: string; onPick: (color: string) => void }) => {
  const ref = useRef<HTMLInputElement>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onChange = () => {
      if (el.value.toLowerCase() !== color.toLowerCase()) pick.current(el.value);
    };
    el.addEventListener('change', onChange);
    return () => el.removeEventListener('change', onChange);
  }, [color]);
  return <input ref={ref} type="color" className="vpd-sw" aria-label="Trace colour" title="Trace colour" defaultValue={color} />;
};

export const ViewPresetDialog = ({ presetId }: { presetId: Id }) => {
  const m = useStore(hostModel);
  const spaces = useStore((s) => s.spaces);
  const spaceOrder = useStore((s) => s.spaceOrder);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const preset = m.viewPresets[presetId];
  const sheetRef = useRef<HTMLDivElement>(null);
  const [fresh] = useState(() => presetJustCreated(presetId));

  // The preset went (deleted, undone): nothing left to edit.
  useEffect(() => {
    if (!preset) st().closePresetEditor();
  }, [preset]);

  // Closing ends the "just created" state, so a later reopen is an ordinary edit.
  useEffect(() => () => clearPresetCreated(presetId), [presetId]);

  useEffect(() => {
    if (!fresh) sheetRef.current?.focus({ preventScroll: true });
  }, [fresh]);

  // Escape closes; inside a field it only cancels that field (the name goes back).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      const el = document.activeElement;
      if (el instanceof HTMLInputElement && sheetRef.current?.contains(el)) {
        el.dataset.vpdCancel = '';
        el.blur();
        delete el.dataset.vpdCancel;
        sheetRef.current?.focus({ preventScroll: true });
        return;
      }
      st().closePresetEditor();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [presetId]);

  if (!preset) return null;
  // A field being typed in is written before the dialog goes (its blur commits it).
  const close = () => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && sheetRef.current?.contains(el)) el.blur();
    st().closePresetEditor();
  };
  // The preset's own fields (what this dialog edits).
  const own = preset.settings;
  const use = presetUse(m, presetId);

  const scales = [...new Set([...PRESET_SCALES, ...(own.scale ? [own.scale] : [])])].sort((a, b) => a - b);
  const layerPresets = Object.values(m.layerPresets).sort((a, b) => a.name.localeCompare(b.name));
  const layerId = own.layerPresetId && m.layerPresets[own.layerPresetId] ? own.layerPresetId : '';
  const ownHidden = (own.hiddenLayers ?? []).filter((id) => m.layers[id]).length;
  const onLayers = (value: string) => {
    if (value) write(presetId, { layerPresetId: value, hiddenLayers: null });
    else {
      // Own layers start from what the layer preset hid, so nothing changes on screen.
      const lp = own.layerPresetId ? m.layerPresets[own.layerPresetId] : undefined;
      write(presetId, { layerPresetId: null, hiddenLayers: lp ? layerPresetStates(m, lp).hidden : own.hiddenLayers ?? [] });
    }
  };
  const filters = Object.values(m.renovationFilters);
  const styles = Object.values(m.styles3d);

  const spaceState = { spaces, spaceOrder, activeSpaceId };
  const drawings = traceTargets(spaceState, hostSpaceIdOf(spaceState)).drawings;
  const t = own.trace;
  const traceValue = !t ? '' : !t.enabled ? 'off' : `d:${t.spaceId}`;
  // A preset tracing a drawing that is no longer a target still names it.
  const missing = t && t.enabled && !drawings.some((d) => d.id === t.spaceId) ? t.spaceId : null;
  const onTrace = (value: string) => {
    if (!value) write(presetId, { trace: null });
    else if (value === 'off') write(presetId, { trace: { spaceId: t?.spaceId ?? '', color: t?.color ?? DEFAULT_TRACE_REF_COLOR, enabled: false } });
    else write(presetId, { trace: { spaceId: value.slice(2), color: t?.color ?? DEFAULT_TRACE_REF_COLOR, enabled: true } });
  };

  return (
    <div className="cmd-palette-backdrop" onPointerDown={close}>
      <div
        ref={sheetRef}
        className="vpd-sheet"
        role="dialog"
        aria-label="Edit view preset"
        tabIndex={-1}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="vpd-head">
          <NavIcon name="viewpreset" size={14} />
          <b>View preset</b>
          <span className="vpd-grow" />
          <button type="button" className="vpd-x" title="Close" aria-label="Close" onClick={close}>
            ×
          </button>
        </div>
        <NameField key={preset.id} preset={preset} autoFocus={fresh} />
        <Field label="Scale">
          <select
            aria-label="Scale"
            value={own.scale ? String(own.scale) : ''}
            onChange={(e) => write(presetId, { scale: e.target.value ? Number(e.target.value) : null })}
          >
            <option value="">Left to each view</option>
            {scales.map((n) => (
              <option key={n} value={String(n)}>
                1:{n}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Layer preset">
          <select aria-label="Layer preset" value={layerId} onChange={(e) => onLayers(e.target.value)}>
            <option value="">{ownHidden ? `Own layers, ${ownHidden} hidden` : 'Own layers'}</option>
            {layerPresets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Works status">
          <select
            aria-label="Works status"
            value={own.renovationFilterId && m.renovationFilters[own.renovationFilterId] ? own.renovationFilterId : ''}
            onChange={(e) => write(presetId, { renovationFilterId: e.target.value || null })}
          >
            <option value="">Show all</option>
            {filters.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="3D style">
          <select
            aria-label="3D style"
            value={own.style3dId && m.styles3d[own.style3dId] ? own.style3dId : ''}
            onChange={(e) => write(presetId, { style3dId: e.target.value || null })}
          >
            <option value="">Default</option>
            {styles.map((st3) => (
              <option key={st3.id} value={st3.id}>
                {st3.name}
              </option>
            ))}
          </select>
        </Field>
        <div className="vpd-row">
          <span className="vpd-l">Trace</span>
          <select aria-label="Trace" value={traceValue} onChange={(e) => onTrace(e.target.value)}>
            <option value="">Left to each view</option>
            <option value="off">Off</option>
            {missing && <option value={`d:${missing}`}>{spaces[missing]?.name ?? 'A drawing'}</option>}
            {drawings.map((d) => (
              <option key={d.id} value={`d:${d.id}`}>
                {d.name}
              </option>
            ))}
          </select>
          {t && t.enabled && (
            <Swatch key={t.color} color={t.color} onPick={(color) => write(presetId, { trace: { ...t, color } })} />
          )}
        </div>
        <div className="vpd-use">
          Used by {count(use.views, 'view')}
          {use.folders ? `, set on ${count(use.folders, 'folder')}` : ''}
        </div>
      </div>
    </div>
  );
};
