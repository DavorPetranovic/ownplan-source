/**
 * A demo model matching the spec's demo scenario: a rectangular outer wall
 * outline + inner outline, with the four edge pairs linked by an
 * "External Wall Thickness" parameter, plus a wall-height extrusion.
 *
 * Used to seed the app on first load so the structure is demonstrable while
 * the interactive draw/link tools are built out.
 */

import { type SceneModel } from './types';
import { emptyModel } from './model';
import { resolveModel } from './solver/resolve';

export const sampleModel = (): SceneModel => {
  const model = emptyModel();

  const thicknessId = 'param_ext_wall_thickness';
  model.parameters[thicknessId] = {
    id: thicknessId,
    name: 'External Wall Thickness',
    value: 300,
    unit: 'mm',
  };

  const heightId = 'param_wall_height';
  model.parameters[heightId] = {
    id: heightId,
    name: 'Ground Floor Wall Height',
    value: 3000,
    unit: 'mm',
  };

  // Outer rectangle (CCW): 8000 x 6000.
  const outer = [
    [0, 0],
    [8000, 0],
    [8000, 6000],
    [0, 6000],
  ] as const;

  const outerEdgeIds: string[] = [];
  for (let i = 0; i < outer.length; i++) {
    const id = `edge_outer_0${i + 1}`;
    model.edges[id] = {
      id,
      start: [...outer[i]],
      end: [...outer[(i + 1) % outer.length]],
      profileId: 'outer_profile',
    };
    outerEdgeIds.push(id);
  }
  model.profiles['outer_profile'] = {
    id: 'outer_profile',
    name: 'Outer Wall Face',
    type: 'closedProfile',
    edgeIds: outerEdgeIds,
  };

  // Inner rectangle, initially offset by 300 from each outer edge.
  const t = 300;
  const inner = [
    [t, t],
    [8000 - t, t],
    [8000 - t, 6000 - t],
    [t, 6000 - t],
  ] as const;

  const innerEdgeIds: string[] = [];
  for (let i = 0; i < inner.length; i++) {
    const id = `edge_inner_0${i + 1}`;
    model.edges[id] = {
      id,
      start: [...inner[i]],
      end: [...inner[(i + 1) % inner.length]],
      profileId: 'inner_profile',
    };
    innerEdgeIds.push(id);
  }
  model.profiles['inner_profile'] = {
    id: 'inner_profile',
    name: 'Inner Wall Face',
    type: 'closedProfile',
    edgeIds: innerEdgeIds,
  };

  // Link each inner edge as dependent on the matching outer edge.
  for (let i = 0; i < 4; i++) {
    const id = `link_0${i + 1}`;
    model.links[id] = {
      id,
      type: 'parallelOffset',
      referenceEdgeId: outerEdgeIds[i],
      dependentEdgeId: innerEdgeIds[i],
      distanceParameterId: thicknessId,
      side: 'left',
    };
  }

  // Wall volume: a solid of the outer profile with the inner profile as a hole.
  model.extrusions['extrusion_001'] = {
    id: 'extrusion_001',
    name: 'External Wall Volume',
    type: 'extrudeRegion',
    outerProfileId: 'outer_profile',
    holeProfileIds: ['inner_profile'],
    height: 3000,
    heightParameterId: heightId,
  };

  return resolveModel(model);
};
