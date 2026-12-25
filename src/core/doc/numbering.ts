/**
 * Stored sheet and drawing numbers (v71, R-06 / DM-30 / DM-32).
 *
 * Before v71 a sheet's number was its key position in `model.sheets` and a
 * drawing's its insertion position on the sheet, so deleting one renumbered
 * the rest. Numbers are now stored: the v71 migration writes today's
 * positions in (`stampDocNumbers`), new sheets and drawings take the next free
 * number, and nothing renumbers by itself. Readers use `sheetNumberOf` /
 * `drawingNumberOf`, which fall back to the old position only for a record
 * that somehow has no number.
 */
import type { Id, SceneModel, Sheet, SheetGroup } from '../types';

/** Sheets in book order: `sheetOrder` first, then any it misses in key order. */
export const sheetsInBookOrder = (m: SceneModel): Sheet[] => {
  const seen = new Set<Id>();
  const out: Sheet[] = [];
  for (const id of m.sheetOrder) {
    const s = m.sheets[id];
    if (s && !seen.has(id)) {
      seen.add(id);
      out.push(s);
    }
  }
  for (const s of Object.values(m.sheets)) if (!seen.has(s.id)) out.push(s);
  return out;
};

/** A sheet's printed number: stored, else its pre-v71 key position. */
export const sheetNumberOf = (m: SceneModel, sheet: Sheet): string =>
  sheet.number ?? String(Object.keys(m.sheets).indexOf(sheet.id) + 1);

/** A drawing's printed number: stored, else its pre-v71 insertion position. */
export const drawingNumberOf = (sheet: Pick<Sheet, 'viewports'>, viewportId: Id): string =>
  sheet.viewports[viewportId]?.number ?? String(Object.keys(sheet.viewports).indexOf(viewportId) + 1);

/** The trailing integer of a number after its prefix ('DA-110' -> 110), or null. */
const trailingInt = (value: string, prefix: string): number | null => {
  if (prefix && !value.startsWith(prefix)) return null;
  const m = /(\d+)$/.exec(value.slice(prefix.length));
  return m ? Number(m[1]) : null;
};

const pad = (n: number, digits?: number): string => (digits ? String(n).padStart(digits, '0') : String(n));

/**
 * The number a new sheet in `groupId` (absent = ungrouped) should get: the
 * group prefix plus one step past the highest number in that scope, never
 * below the group's start (the start itself when the scope is empty). Never
 * returns a number already used by any sheet. The UI suggests it; the user may type another.
 */
export const nextSheetNumber = (m: SceneModel, groupId?: Id): string => {
  const group: SheetGroup | undefined = groupId ? m.sheetGroups[groupId] : undefined;
  const prefix = group?.numberPrefix ?? '';
  const own = group?.numbering?.mode === 'own' ? group.numbering : undefined;
  const step = own ? Math.max(1, own.step) : 1;
  const start = own ? own.start : 1;
  const used = new Set(Object.values(m.sheets).map((s) => s.number).filter((n): n is string => !!n));
  let max: number | null = null;
  for (const s of Object.values(m.sheets)) {
    if ((s.groupId ?? undefined) !== groupId) continue;
    const n = trailingInt(s.number ?? '', prefix);
    if (n !== null && (max === null || n > max)) max = n;
  }
  // An own sequence never numbers below its Start: a group that already holds
  // DA1, DA2 and switches to Start 100 continues at DA100, not DA12.
  let n = max === null ? start : Math.max(start, max + step);
  while (used.has(prefix + pad(n, own?.digits))) n += step;
  return prefix + pad(n, own?.digits);
};

/** The number a new drawing on `sheet` should get: one past the highest. */
export const nextDrawingNumber = (sheet: Pick<Sheet, 'viewports'>): string => {
  const vps = Object.values(sheet.viewports);
  const used = new Set(vps.map((vp) => vp.number).filter((n): n is string => !!n));
  let max = 0;
  for (const vp of vps) {
    const n = trailingInt(vp.number ?? '', '');
    if (n !== null && n > max) max = n;
  }
  let n = Math.max(max, vps.length) + 1;
  while (used.has(String(n))) n += 1;
  return String(n);
};

/**
 * v71 migration (and repair): give every sheet and drawing a stored number and
 * make `sheetOrder` list each sheet once. `positional` (files saved before
 * v71) writes exactly the numbers those files printed (key positions, R-06),
 * so every label stays byte-identical (M-INV-7); otherwise a record that lacks
 * a number gets the next free one. Idempotent: stored numbers never change.
 */
export const stampDocNumbers = (m: SceneModel, positional: boolean): void => {
  const sheetIds = Object.keys(m.sheets);
  sheetIds.forEach((id, i) => {
    const s = m.sheets[id];
    if (!s.number) s.number = positional ? String(i + 1) : nextSheetNumber(m, s.groupId);
    Object.keys(s.viewports).forEach((vpId, j) => {
      const vp = s.viewports[vpId];
      if (!vp.number) vp.number = positional ? String(j + 1) : nextDrawingNumber(s);
    });
  });
  const order = m.sheetOrder.filter((id, i, a) => m.sheets[id] && a.indexOf(id) === i);
  for (const id of sheetIds) if (!order.includes(id)) order.push(id);
  m.sheetOrder = order;
};
