/**
 * The shared working copy of the view settings, and its drift from the stored
 * view (S7; K-21 / K-23 / M9 B, UI-53, OQ-22).
 *
 * Every tile draws through ONE working copy: the layers that are off (and the
 * layer preset they came from), the works status filter, the 3D style and the
 * working scale. Opening a view copies its resolved settings into it
 * (`workingFromView`); the View settings card and the Layers window edit it;
 * `viewDrift` lists where it departs from the stored view (the Changed dot);
 * `writeWorkingToView` is Update view. Cameras are never part of it, so pan
 * and zoom never count as drift.
 *
 * Reads of the stored settings go through `resolveViewSettings` only (K-44 A).
 */
import { scaleLabel } from '../paper/scale';
import type { Id, SceneModel, SpaceTraceRef, View, ViewPreset } from '../types';
import { hiddenLayerMap, layerPresetStates, resolveViewSettings } from './viewSettings';
import { setViewSettingsMode } from './ops';

/** The working copy, as the store holds it (one shape for tests and the UI). */
export interface WorkingSettings {
  /** Layers that are OFF (`true`), the renderers' map. */
  hiddenLayerIds: Record<Id, boolean>;
  /** The layer preset the hidden set came from; null for an own set. */
  layerPresetId: Id | null;
  worksFilterId: Id | null;
  styleId: Id | null;
  /** The working drawing scale; null while none applies (a plain storey keeps the browser default, D9 A). */
  scale: number | null;
  /** The drawing traced under the 2D canvas (v72); null = none. Screen only, never printed. */
  trace: SpaceTraceRef | null;
}

/** The store fields that make up the working copy (structural, so core never imports state). */
export interface WorkingSource {
  hiddenLayerIds: Record<Id, boolean>;
  workingLayerPresetId: Id | null;
  activeRenovationFilterId: Id | null;
  activeStyle3dId: Id | null;
  workingScale: number | null;
  workingTrace: SpaceTraceRef | null;
}

export const workingSettings = (s: WorkingSource): WorkingSettings => ({
  hiddenLayerIds: s.hiddenLayerIds,
  layerPresetId: s.workingLayerPresetId,
  worksFilterId: s.activeRenovationFilterId,
  styleId: s.activeStyle3dId,
  scale: s.workingScale,
  trace: s.workingTrace,
});

/**
 * What opening a view puts in the working copy: its resolved settings. A 3D
 * view has no drawing scale, so it leaves the scale alone (null here); a 2D
 * view carries no 3D style (K-24 / D5 A), so it leaves the 3D style alone
 * (null here too).
 */
export const workingFromView = (view: View, m: SceneModel): WorkingSettings => {
  const resolved = resolveViewSettings(view, m);
  return {
    hiddenLayerIds: hiddenLayerMap(resolved),
    layerPresetId: resolved.layerPresetId,
    worksFilterId: resolved.renovationFilterId,
    styleId: view.kind === '3d' ? resolved.style3dId : null,
    scale: view.kind === '3d' ? null : resolved.scale,
    // The trace draws in 2D only: a 3D view leaves the canvas's trace alone
    // (workingPatchFromView skips it, as it skips the scale).
    trace: view.kind === '3d' ? null : resolved.trace,
  };
};

/** Two traces show the same thing: both off, or the same drawing, colour and state. */
export const sameTrace = (a: SpaceTraceRef | null | undefined, b: SpaceTraceRef | null | undefined): boolean => {
  const on = (t: SpaceTraceRef | null | undefined) => !!t && t.enabled;
  if (!on(a) && !on(b)) return true;
  return !!a && !!b && a.spaceId === b.spaceId && a.color === b.color && a.enabled === b.enabled;
};

/**
 * A trace in words: the traced drawing's name; Off when one is chosen but
 * switched off; None when there is none (or its drawing is gone).
 */
export const traceWord = (t: SpaceTraceRef | null | undefined, names: Record<Id, string> = {}): string => {
  if (!t || !t.spaceId) return t && !t.enabled && t.spaceId === '' ? 'Off' : 'None';
  const known = Object.keys(names).length > 0;
  const name = names[t.spaceId] ?? (known ? null : 'A drawing');
  if (!name) return 'None';
  return t.enabled ? name : `${name}, off`;
};

/** The hidden layers of a working copy that the model still has, sorted (a set compare key). */
const hiddenList = (m: SceneModel, w: Pick<WorkingSettings, 'hiddenLayerIds'>): Id[] =>
  Object.keys(w.hiddenLayerIds)
    .filter((id) => w.hiddenLayerIds[id] && m.layers[id])
    .sort();

const sameIds = (a: Id[], b: Id[]): boolean => a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * The layer preset a working copy still shows: its preset while the hidden
 * set is the preset's own, null once a layer was toggled away from it.
 */
export const effectiveLayerPresetId = (m: SceneModel, w: WorkingSettings): Id | null => {
  const preset = w.layerPresetId ? m.layerPresets[w.layerPresetId] : undefined;
  if (!preset) return null;
  return sameIds(layerPresetStates(m, preset).hidden.slice().sort(), hiddenList(m, w)) ? preset.id : null;
};

/** One field that differs from the stored view. */
export type DriftField = 'scale' | 'layers' | 'works' | 'style3d' | 'trace';

export interface DriftItem {
  field: DriftField;
  /** The stored value, in words. */
  was: string;
  /** The working value, in words. */
  now: string;
}

/** Field names as the card shows them. */
export const DRIFT_LABELS: Record<DriftField, string> = {
  scale: 'Scale',
  layers: 'Layer preset',
  works: 'Works status',
  style3d: '3D style',
  trace: 'Trace',
};

/** A layer state in words: the preset's name, else how many layers are off. */
export const layersWord = (m: SceneModel, presetId: Id | null, hidden: Id[]): string => {
  const p = presetId ? m.layerPresets[presetId] : undefined;
  if (p) return p.name;
  return hidden.length ? `Own layers, ${hidden.length} off` : 'Own layers';
};
export const worksWord = (m: SceneModel, id: Id | null): string => (id && m.renovationFilters[id]?.name) || 'Show all';
export const style3dWord = (m: SceneModel, id: Id | null): string => (id && m.styles3d[id]?.name) || 'Default';

/**
 * Where the working copy departs from the stored view, field by field. The
 * scale counts only while a working scale applies to a 2D view, the 3D style
 * only on a 3D view (K-24); cameras never.
 */
export const viewDrift = (
  w: WorkingSettings,
  view: View,
  m: SceneModel,
  /** Space names, for the trace's words (Spaces live outside the model). */
  spaceNames: Record<Id, string> = {},
): DriftItem[] => {
  const resolved = resolveViewSettings(view, m);
  const out: DriftItem[] = [];
  if (view.kind !== '3d' && typeof w.scale === 'number' && w.scale !== resolved.scale) {
    out.push({ field: 'scale', was: scaleLabel(resolved.scale), now: scaleLabel(w.scale) });
  }
  const storedHidden = resolved.hiddenLayers.filter((id) => m.layers[id]).sort();
  const workHidden = hiddenList(m, w);
  const workPreset = effectiveLayerPresetId(m, w);
  if (!sameIds(storedHidden, workHidden) || workPreset !== resolved.layerPresetId) {
    out.push({
      field: 'layers',
      was: layersWord(m, resolved.layerPresetId, storedHidden),
      now: layersWord(m, workPreset, workHidden),
    });
  }
  if ((w.worksFilterId ?? null) !== resolved.renovationFilterId) {
    out.push({ field: 'works', was: worksWord(m, resolved.renovationFilterId), now: worksWord(m, w.worksFilterId) });
  }
  if (view.kind === '3d' && (w.styleId ?? null) !== resolved.style3dId) {
    out.push({ field: 'style3d', was: style3dWord(m, resolved.style3dId), now: style3dWord(m, w.styleId) });
  }
  if (view.kind !== '3d' && !sameTrace(w.trace, resolved.trace)) {
    let was = traceWord(resolved.trace, spaceNames);
    let now = traceWord(w.trace, spaceNames);
    // Only the colour changed: say so, or the row would read the same twice.
    if (was === now && resolved.trace && w.trace) {
      was = `${was}, ${resolved.trace.color}`;
      now = `${now}, ${w.trace.color}`;
    }
    out.push({ field: 'trace', was, now });
  }
  return out;
};

/** How Update view writes: into the view, its view preset, or the view made Manual first. */
export type UpdateViewHow = 'view' | 'preset' | 'manual';

/**
 * Update view (inside one commit): write the working copy into the stored
 * view, keeping its id, name and camera.
 *
 * - `'view'`: a Manual view takes the values as its own. Refused for a view on
 *   a view preset (own or inherited): the user picks one of the two below.
 * - `'preset'`: the view preset in effect takes the values, so every view on
 *   it follows. A preset that leaves the scale to each view keeps doing so
 *   (the view takes the scale itself).
 * - `'manual'`: the view becomes Manual, then takes the values.
 */
export const writeWorkingToView = (m: SceneModel, viewId: Id, w: WorkingSettings, how: UpdateViewHow): boolean => {
  const v = m.views[viewId];
  if (!v) return false;
  const resolved = resolveViewSettings(v, m);
  const layerPresetId = effectiveLayerPresetId(m, w);
  const hidden = hiddenList(m, w);
  const scale = v.kind !== '3d' && typeof w.scale === 'number' ? w.scale : null;
  // The 3D style belongs to 3D views only (K-24): a 2D view keeps what it has.
  const is3d = v.kind === '3d';

  if (how === 'preset') {
    const p = resolved.viewPresetId ? m.viewPresets[resolved.viewPresetId] : undefined;
    if (!p) return false;
    const presetScale = typeof p.settings.scale === 'number';
    // A 2D view leaves the preset's 3D style as it resolves (its 3D views use it).
    const presetStyle = is3d ? w.styleId : resolved.style3dId;
    // A preset that sets a trace takes the working one (off when none); one
    // that leaves it to each view keeps doing so, and the view takes it.
    const presetTrace = !!p.settings.trace;
    const traceOff = (t: SpaceTraceRef | undefined): SpaceTraceRef | undefined => (t ? { ...t, enabled: false } : undefined);
    const nextTrace = is3d ? p.settings.trace : (w.trace ?? traceOff(p.settings.trace));
    const next: ViewPreset['settings'] = {
      ...(layerPresetId ? { layerPresetId } : { hiddenLayers: hidden }),
      ...(w.worksFilterId ? { renovationFilterId: w.worksFilterId } : {}),
      ...(presetStyle ? { style3dId: presetStyle } : {}),
      ...(presetScale ? { scale: scale ?? p.settings.scale } : {}),
      ...(presetTrace && nextTrace ? { trace: nextTrace } : {}),
    };
    p.settings = next;
    if (!presetScale && scale !== null) v.scale = scale;
    if (!presetTrace && !is3d) {
      if (w.trace) v.trace = w.trace;
      else delete v.trace;
    }
    return true;
  }

  if (how === 'view' && resolved.mode !== 'manual' && resolved.viewPresetId) return false;
  if ((v.settingsMode ?? 'manual') !== 'manual') setViewSettingsMode(m, viewId, 'manual');
  if (layerPresetId) v.layerPresetId = layerPresetId;
  else delete v.layerPresetId;
  v.hiddenLayers = hidden;
  if (w.worksFilterId) v.renovationFilterId = w.worksFilterId;
  else delete v.renovationFilterId;
  if (is3d) {
    if (w.styleId) v.style3dId = w.styleId;
    else delete v.style3dId;
  } else if (w.trace) v.trace = w.trace;
  else delete v.trace;
  if (scale !== null) v.scale = scale;
  return true;
};
