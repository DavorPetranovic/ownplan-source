/**
 * "Ghost everything else" for a 3D canvas: while a free form is open for
 * editing in place, every other solid draws as a faint, unpickable ghost (the
 * member-focus ghost path of SolidMesh and the batch buckets). Unlike a
 * member-focus ghost it keeps its outline, in opaque white at the edge width
 * (`ghostEdges` of solidPlan.ts): a batched outline keeps its slot and takes
 * the white as a palette write.
 *
 * One flag in a context, read by SolidMesh and by `useBatchSync` (and the
 * imported models' LOD instances), so no renderer names the mode itself and no
 * solid subscribes to the store for it. The flag is read at draw time, outside
 * the layers' geometry memos: entering or leaving the mode rebuilds no body.
 * The free form in edit sits under `NoGhost`. The provider that reads the
 * store is `GhostOthersProvider.tsx`; this module stays free of the store
 * (the batch tests mount its readers without one).
 */
import { createContext, createElement, useContext, type ReactNode } from 'react';
import type { Object3D } from 'three';

export const GhostOthersContext = createContext(false);

/** Whether the solids of this canvas draw as ghosts (false outside a provider). */
export const useGhostOthers = (): boolean => useContext(GhostOthersContext);

const noRaycast = () => null;

/**
 * A ghosted mesh answers no ray at all, and its own raycast comes back when
 * the ghost ends. For a mesh drawn outside SolidMesh and the batch buckets
 * (the imported models' LOD instances): dropping its click handler only takes
 * it out of the canvas events, while the front-face test of a click on the
 * solid in edit behind it raycasts every visible mesh, and a ghost in front
 * would swallow that pick.
 */
export const setGhostRaycast = (mesh: Object3D, ghost: boolean): void => {
  mesh.raycast = ghost ? noRaycast : (Object.getPrototypeOf(mesh) as Object3D).raycast;
};

/** Draws its children as themselves inside a ghosting canvas. */
export const NoGhost = ({ children }: { children?: ReactNode }) => createElement(GhostOthersContext.Provider, { value: false }, children);
