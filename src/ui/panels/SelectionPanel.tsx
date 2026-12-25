/**
 * Summarises the current selection: one row per selected element type with its
 * count on the right. Selectable kinds are mutually exclusive in the store
 * (selecting an edge clears a selected link/group/etc.), so usually a single row
 * shows — but a marquee can select many edges, giving a real count.
 *
 * When edges are selected, their detail cards (id, role, length, nudge controls)
 * follow below. Dependent edges are read-only (a link drives them; break it to
 * edit directly).
 */

import { useStore, type AppState } from '@state/store';
import { SELECTION_TABLE, type UnitField } from '@state/selectionTable';
import { isDependentEdge } from '@core/index';
import { vec2 } from '@core/index';
import { CollapsibleSection } from '../CollapsibleSection';

const NUDGE = 100; // mm

/** The store slots the Selection panel counts. */
export type SelectionSlots = Pick<AppState, UnitField | 'selectedEdgeIds' | 'selectedVertex' | 'selectedDrawing' | 'multiSelection'> &
  Partial<Pick<AppState, 'selection'>>;

/** The unit-kind rows, in display order (each kind names its row in the selection table). */
const UNIT_ROWS = [
  'Links',
  'Solids',
  'Walls',
  'Terrains',
  'Groups',
  'Annotations',
  'Fills',
  'Imported models',
  'Free forms',
  'Planes',
  'Section lines',
  'Plan regions',
  'Openings',
  'Stairs',
  'Railings',
  'Beams and columns',
  'Rooms',
  'Roofs',
] as const;

/**
 * Element type to count, in display order, over every selection slot: the
 * single-pick slots (a wall, a terrain, an annotation, a section line picked
 * on its own) and a marquee's whole-object refs, which leave those slots
 * null. Types with no count are dropped.
 */
export const selectionCounts = (s: SelectionSlots): [string, number][] => {
  const ofKind = (kind: string) => s.multiSelection.filter((r) => r.kind === kind).length;
  const one = (id: unknown) => (id ? 1 : 0);
  const unitCount = (row: string): number => {
    let n = 0;
    const multiKinds = new Set<string>();
    for (const e of SELECTION_TABLE) {
      if (e.countGroup !== row) continue;
      n += one(e.field ? s[e.field] : s.selection?.kind === e.kind ? s.selection.id : null);
      if (e.multiKind) multiKinds.add(e.multiKind);
    }
    for (const k of multiKinds) n += ofKind(k);
    return n;
  };
  const counts: [string, number][] = [
    ['Edges', s.selectedEdgeIds.length],
    ['Vertices', one(s.selectedVertex)],
    ...UNIT_ROWS.map((row): [string, number] => [row, unitCount(row)]),
    // A placed drawing picked on a sheet (Properties shows it as "1 drawing").
    ['Drawings', one(s.selectedDrawing)],
  ];
  return counts.filter(([, n]) => n > 0);
};

export const SelectionPanel = () => {
  const model = useStore((s) => s.model);
  const selectedEdgeIds = useStore((s) => s.selectedEdgeIds);
  const moveEdge = useStore((s) => s.moveEdge);
  // One string per render key, so the panel re-renders only when a count changes.
  const countsKey = useStore((s) => JSON.stringify(selectionCounts(s)));
  const present = JSON.parse(countsKey) as [string, number][];

  return (
    <CollapsibleSection title="Selection">
      {present.length === 0 ? (
        <p className="muted">Nothing selected.</p>
      ) : (
        <div className="select-counts">
          {present.map(([label, n]) => (
            <div className="kv" key={label}>
              <span>{label}</span>
              <span>{n}</span>
            </div>
          ))}
        </div>
      )}

      {selectedEdgeIds.map((id, i) => {
        const edge = model.edges[id];
        if (!edge) return null;
        const dependent = isDependentEdge(model, id);
        const len = Math.round(vec2.distance(edge.start, edge.end));
        return (
          <div className="edge-card" key={id}>
            <div className="edge-card-head">
              <strong>{id}</strong>
              {selectedEdgeIds.length === 2 && (
                <span className="role-tag">{i === 0 ? 'reference' : 'dependent'}</span>
              )}
            </div>
            <div className="muted small">Length: {len} mm</div>
            {dependent ? (
              <div className="muted small">Driven by a link (read-only).</div>
            ) : (
              <div className="nudge">
                <button onClick={() => moveEdge(id, [0, NUDGE])}>↑</button>
                <button onClick={() => moveEdge(id, [0, -NUDGE])}>↓</button>
                <button onClick={() => moveEdge(id, [-NUDGE, 0])}>←</button>
                <button onClick={() => moveEdge(id, [NUDGE, 0])}>→</button>
              </div>
            )}
          </div>
        );
      })}
    </CollapsibleSection>
  );
};
