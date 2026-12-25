/**
 * Reference grid for the 2D plan view. Uses a Three.js GridHelper rotated into
 * the XY plane (the modelling plane), since the orthographic camera looks down
 * the -Z axis. Cell size is in model units (mm).
 *
 * With the plan cut on (v73) the grid drops behind the cut's depth band
 * (PlanCut2D, z down to about -800), so poché and below-cut bodies hide it and
 * it shows only on empty paper.
 */

import { COLORS } from '../edgeStyle';
import { usePlanCutOn } from './PlanCut2D';

interface Grid2DProps {
  size?: number; // total extent in model units
  cell?: number; // cell size in model units
}

/** Grid depth under the plan cut band (inside the camera's far plane, z > -900). */
const Z_UNDER_CUT = -850;

export const Grid2D = ({ size = 40000, cell = 1000 }: Grid2DProps) => {
  const planCut = usePlanCutOn();
  const divisions = Math.max(1, Math.round(size / cell));
  return (
    <gridHelper
      args={[size, divisions, COLORS.gridMajor, COLORS.grid]}
      rotation={[Math.PI / 2, 0, 0]}
      position={[0, 0, planCut ? Z_UNDER_CUT : -0.1]}
    />
  );
};
