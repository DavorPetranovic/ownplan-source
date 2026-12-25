/**
 * The selection an unframed text box (v112, `frame` off) shows for: its note,
 * one of its outline edges or one of its corners selected (or being moved),
 * a selected link on one of its edges, or the box a running Add / Subtract
 * area reshapes. While a link or glue gesture awaits its partner edge, every
 * unframed box shows, so its outline can be that partner as a fill's can.
 * `hiddenTextBoxEdgeIds` (core text/textBox.ts) reads it for the canvas edges
 * and corners, the link markers, the hover pick, the marquee and the snaps,
 * so the outline draws and edits while it is in hand and nowhere else.
 */
import type { Id, Link, TextBoxFocus } from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import type { AppState, SelectedRef } from './store';

export interface TextBoxFocusInput {
  selectedAnnotationId: Id | null;
  multiSelection: readonly SelectedRef[];
  selectedEdgeIds: readonly Id[];
  selectedVertex: Vec2 | null;
  /** The note whose box a running Add / Subtract area reshapes. */
  boxTargetId: Id | null;
  /** The corner a running vertex Move carries. */
  movingVertex: Vec2 | null;
  /** A link or glue gesture awaits its partner edge (absent = none). */
  pairing?: boolean;
  /** The selected link: its two edges highlight and its marker shows, as a fill's do. */
  selectedLink?: Pick<Link, 'referenceEdgeId' | 'dependentEdgeId'> | null;
}

export const textBoxFocus = (i: TextBoxFocusInput): TextBoxFocus => {
  const notes = i.multiSelection.filter((r) => r.kind === 'annotation').map((r) => r.id);
  if (i.selectedAnnotationId) notes.push(i.selectedAnnotationId);
  if (i.boxTargetId) notes.push(i.boxTargetId);
  const l = i.selectedLink;
  const edgeIds = l ? [...i.selectedEdgeIds, l.referenceEdgeId, l.dependentEdgeId] : i.selectedEdgeIds;
  return { annotationIds: notes, edgeIds, vertex: i.selectedVertex ?? i.movingVertex, ...(i.pairing ? { all: true } : {}) };
};

/** Whether a link (parallel, rigid, vertex) or glue gesture awaits its partner pick. */
export const pairingOf = (s: Pick<AppState, 'linkSourceId' | 'vertexLinkSource' | 'glueSource'>): boolean =>
  !!(s.linkSourceId || s.vertexLinkSource || s.glueSource);

/** The selected link, or null. */
export const selectedLinkOf = (s: Pick<AppState, 'selectedLinkId' | 'model'>): Link | null =>
  (s.selectedLinkId && s.model?.links?.[s.selectedLinkId]) || null;

/** The note a running Add / Subtract area reshapes, or null. */
export const boxTargetIdOf = (s: Pick<AppState, 'draw'>): Id | null =>
  s.draw?.regionTarget?.kind === 'textBox' ? s.draw.regionTarget.id : null;

/** The corner a running vertex Move carries, or null. */
export const movingVertexOf = (s: Pick<AppState, 'move'>): Vec2 | null =>
  s.move?.target.kind === 'vertex' ? s.move.target.point : null;

/** Reads a whole store; a slice harness's partial state reads as nothing selected. */
export const textBoxFocusOf = (s: AppState): TextBoxFocus =>
  textBoxFocus({
    selectedAnnotationId: s.selectedAnnotationId ?? null,
    multiSelection: s.multiSelection ?? [],
    selectedEdgeIds: s.selectedEdgeIds ?? [],
    selectedVertex: s.selectedVertex ?? null,
    boxTargetId: boxTargetIdOf(s),
    movingVertex: movingVertexOf(s),
    pairing: pairingOf(s),
    selectedLink: selectedLinkOf(s),
  });
