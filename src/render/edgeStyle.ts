/**
 * Visual classification + colours for edges, so the 2D view can clearly
 * distinguish plain / reference / dependent / selected / hovered edges
 * (a core MVP requirement).
 */

import { type SceneModel, type Id } from '@core/index';

export type EdgeRole = 'plain' | 'reference' | 'dependent';

export const COLORS = {
  plain: '#475569',
  reference: '#0284c7',
  dependent: '#d97706',
  selected: '#16a34a',
  hovered: '#0f172a',
  preselect: '#06b6d4', // hover-pick pre-highlight (distinct from committed selection)
  underlay: '#94a3b8', // imported DXF reference underlay (muted, sits behind the model)
  terrain: '#b08968', // terrain (site mesh) boundary + surface fill (earthy)
  contour: '#7c5e3b', // terrain contour polylines + spot heights (darker earth)
  region: '#2d6e8e', // terrain material-region outlines (authoring + pick)
  grid: '#e8eaee',
  gridMajor: '#d6dae1',
  background: '#f7f8fa',
  danger: '#dc2626', // reveal-hidden ghosts (per-view hidden elements)
  edge3d: '#1e293b', // 3D crease-edge outlines (dark slate, near-black)
  ghostEdge3d: '#ffffff', // 3D outlines of the solids ghosted around a free form in edit (opaque white)
} as const;

export const edgeRole = (model: SceneModel, edgeId: Id): EdgeRole => {
  for (const link of Object.values(model.links)) {
    if (link.dependentEdgeId === edgeId) return 'dependent';
  }
  for (const link of Object.values(model.links)) {
    if (link.referenceEdgeId === edgeId) return 'reference';
  }
  return 'plain';
};

export const edgeColor = (
  role: EdgeRole,
  opts: { selected?: boolean; hovered?: boolean } = {},
): string => {
  if (opts.selected) return COLORS.selected;
  if (opts.hovered) return COLORS.hovered;
  return COLORS[role];
};
