/**
 * Solid-operations slice: CRUD for the associative `SolidOp` (Solid Element
 * Operation) relating a target solid to operator (cutter) solids. Like walls and
 * terrains, the target's body is **derived** — every edit here is just a record
 * change run through `commit()`, and the (later) `booleanMeshes` deriver re-cuts
 * the body. The two-click target→operator authoring *gesture* arrives in B1; this
 * slice owns the underlying create / change / remove + selection.
 */
import { createSolidOp, solidOpRejectReason, type SolidOperation, type SolidOpExtrude, type Id } from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';

type SolidOpsSlice = Pick<
  AppState,
  | 'selectSolidOp'
  | 'beginSolidOp'
  | 'cancelSolidOp'
  | 'addSolidOp'
  | 'changeSolidOpOperation'
  | 'removeSolidOp'
>;

export const createSolidOpsSlice: StoreSlice<SolidOpsSlice> = (set, get, commit) => ({
  selectSolidOp: (opId) => set({ ...clearedSelection(), selectedSolidOpId: opId }),

  // Arm the two-click gesture (mirrors beginLink): the next solid pick in
  // `commitPick` becomes the operator and the op is created. Close the palette so
  // the canvas is live for the second click.
  beginSolidOp: (operation, targetId, extrude) =>
    set({ solidOpDraft: { operation, targetId, ...(extrude ? { extrude } : {}) }, palette: null }),
  cancelSolidOp: () => set({ solidOpDraft: null }),

  addSolidOp: (operation, targetId, operatorIds, extrude) => {
    // A refused op says why instead of failing silently (v76).
    const reason = solidOpRejectReason(get().model, { operation, targetId, operatorIds });
    if (reason) {
      get().setNotice?.(reason);
      return null;
    }
    let createdId: Id | null = null;
    commit((m) => {
      createdId = createSolidOp(m, operation, targetId, operatorIds, { extrude });
      return m;
    });
    // Select the new op so the (B1) palette opens on it; leave selection alone if
    // creation was rejected (cycle / missing operand).
    if (createdId) set({ ...clearedSelection(), selectedSolidOpId: createdId });
    return createdId;
  },

  changeSolidOpOperation: (opId, operation: SolidOperation, extrude?: SolidOpExtrude) =>
    commit((m) => {
      const op = m.solidOps[opId];
      if (!op) return m;
      // v76: union with a terrain operator is refused (a site-sized earth block).
      if (operation === 'union' && op.operatorIds.some((o) => o in m.terrains)) return m;
      op.operation = operation;
      if (operation === 'subtract' && extrude) op.extrude = extrude;
      else delete op.extrude;
      return m;
    }),

  removeSolidOp: (opId) => {
    commit((m) => {
      delete m.solidOps[opId];
      return m;
    });
    set({ selectedSolidOpId: null, palette: null });
  },
});
