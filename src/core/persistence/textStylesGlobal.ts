import type { Id, SceneModel, TextStyle } from '../types';
import { DEFAULT_TEXT_STYLE_ID } from '../types';

/**
 * Text styles are project-wide (Dev Note 2bba999f, 2026-12-06): every Space shares one
 * table, as parameters do (v58). A file saved before this carries one table per Space,
 * each with its own seeded Default, so the copies may differ under the same id.
 *
 * Merge on load, walking the Spaces in their saved order (the host first):
 * - a style seen first is kept as it is (a NAME already taken gets " (2)");
 * - the same id with the same content in a later Space is the same style;
 * - the same id with different content (a Default edited in one Space, a style edited
 *   after a Space was duplicated) is kept as its own style, named after its Space, and that
 *   Space's notes, dimensions and dimension styles are pointed at it, so nothing changes
 *   how it looks.
 * Every Space then shares the one merged object. Idempotent: once the Spaces agree it
 * changes nothing, so it runs on every load.
 */
export const mergeGlobalTextStyles = (
  models: Record<Id, SceneModel>,
  spaceOrder: readonly Id[],
  spaceName: (id: Id) => string | undefined = () => undefined,
): void => {
  const merged: Record<Id, TextStyle> = {};
  const original: Record<Id, TextStyle> = {};
  const usedNames = new Set<string>();
  const freeName = (base: string): string => {
    let name = base;
    for (let n = 2; usedNames.has(name); n++) name = `${base} (${n})`;
    usedNames.add(name);
    return name;
  };
  for (const sid of spaceOrder) {
    const m = models[sid];
    if (!m) continue;
    const remap: Record<Id, Id> = {};
    for (const st of Object.values(m.textStyles ?? {})) {
      const seen = original[st.id];
      if (!seen) {
        original[st.id] = st;
        merged[st.id] = { ...st, name: freeName(st.name) };
        continue;
      }
      if (sameStyle(seen, st)) continue;
      // A copy this Space never uses is dropped; one it uses keeps its look as its own style.
      if (!usesStyle(m, st.id)) continue;
      const id = `${st.id}-${sid}`;
      if (!merged[id]) {
        const where = spaceName(sid);
        original[id] = st;
        merged[id] = { ...st, id, name: freeName(where ? `${st.name} (${where})` : st.name) };
      }
      remap[st.id] = id;
    }
    if (Object.keys(remap).length) pointAt(m, remap);
  }
  if (!Object.keys(merged).length) return;
  for (const sid of spaceOrder) {
    const m = models[sid];
    if (m) m.textStyles = merged;
  }
};

/** Two copies of one style draw the same (the id aside; an unset flag is off). */
const sameStyle = (a: TextStyle, b: TextStyle): boolean => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const val = (o: TextStyle, k: string): unknown => {
    const v = (o as unknown as Record<string, unknown>)[k];
    return v === false || v === null ? undefined : v;
  };
  for (const k of keys) {
    if (k === 'id') continue;
    if (val(a, k) !== val(b, k)) return false;
  }
  return true;
};

/** Whether a Space draws anything with a style (a note with no style uses the Default). */
const usesStyle = (m: SceneModel, id: Id): boolean =>
  Object.values(m.annotations).some(
    (a) =>
      (a.kind === 'text' && ((a.styleId ?? DEFAULT_TEXT_STYLE_ID) === id || !!a.runs?.some((r) => r.styleId === id))) ||
      (a.kind === 'dimension' && a.textStyleId === id),
  ) || Object.values(m.dimStyles).some((d) => d.textStyleId === id);

/** Point a Space's references at the styles that kept its look. A note without a style used the Default. */
const pointAt = (m: SceneModel, remap: Record<Id, Id>): void => {
  for (const a of Object.values(m.annotations)) {
    if (a.kind === 'text') {
      const to = remap[a.styleId ?? DEFAULT_TEXT_STYLE_ID];
      if (to) a.styleId = to;
      for (const r of a.runs ?? []) if (r.styleId && remap[r.styleId]) r.styleId = remap[r.styleId];
    } else if (a.kind === 'dimension' && a.textStyleId && remap[a.textStyleId]) {
      a.textStyleId = remap[a.textStyleId];
    }
  }
  for (const ds of Object.values(m.dimStyles)) {
    if (ds.textStyleId && remap[ds.textStyleId]) ds.textStyleId = remap[ds.textStyleId];
  }
};
