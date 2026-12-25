/**
 * The selection an unframed text box (v112) shows for, as a value that keeps
 * its identity while the selection does (state/textBoxFocus.ts). Edges2D,
 * Vertices2D and the link markers read it, so the outline draws and takes its
 * corners only while the note or a part of it is selected, or a link or glue
 * gesture awaits its partner edge.
 */
import { useMemo } from 'react';
import type { TextBoxFocus } from '@core/index';
import { useStore } from '@state/store';
import { boxTargetIdOf, movingVertexOf, pairingOf, selectedLinkOf, textBoxFocus } from '@state/textBoxFocus';

export const useTextBoxFocus = (): TextBoxFocus => {
  const selectedAnnotationId = useStore((s) => s.selectedAnnotationId);
  const multiSelection = useStore((s) => s.multiSelection);
  const selectedEdgeIds = useStore((s) => s.selectedEdgeIds);
  const selectedVertex = useStore((s) => s.selectedVertex);
  const boxTargetId = useStore(boxTargetIdOf);
  const movingVertex = useStore(movingVertexOf);
  const pairing = useStore(pairingOf);
  const selectedLink = useStore(selectedLinkOf);
  return useMemo(
    () => textBoxFocus({ selectedAnnotationId, multiSelection, selectedEdgeIds, selectedVertex, boxTargetId, movingVertex, pairing, selectedLink }),
    [selectedAnnotationId, multiSelection, selectedEdgeIds, selectedVertex, boxTargetId, movingVertex, pairing, selectedLink],
  );
};
