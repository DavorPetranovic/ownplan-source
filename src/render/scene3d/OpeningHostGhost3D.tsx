/**
 * Host ghost (v81, doors and windows as object types): inside an object editor
 * hosted as a door or window, a faint wall stub with the hole, sized from the
 * editor's own Width, Height and WallThickness. Flexing those variables moves
 * the hole with the object, the way a family is flexed in its host. Drawn in
 * the object frame (X along the opening from the hinge jamb, Y across the
 * wall centred on 0, Z up from the sill): a jamb stub each side, a band over
 * the head and, for a window, a band under the sill. Ghost style, unpickable.
 */
import { useMemo } from 'react';
import { effectiveVariableValue, OPENING_RESERVED, reservedKey, type MeshData, type ObjectHostKind, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { useStyle3d } from '../useStyle3d';
import { SolidMesh, buildSolidBody } from './SolidMesh';

/** How much wall the stub shows around the hole (mm). */
const STUB_SIDE = 600;
const STUB_OVER = 400;
const STUB_UNDER = 600;

/** An axis-aligned closed box, wound outward. */
const boxMesh = (min: [number, number, number], max: [number, number, number]): MeshData => {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  // prettier-ignore
  const positions = new Float32Array([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]);
  // prettier-ignore
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // bottom
    4, 5, 6, 4, 6, 7, // top
    0, 1, 5, 0, 5, 4, // -Y
    2, 3, 7, 2, 7, 6, // +Y
    1, 2, 6, 1, 6, 5, // +X
    3, 0, 4, 3, 4, 7, // -X
  ]);
  return { positions, indices };
};

/** The host size an editor's variables give, or null when one is missing or not positive. */
export const editorHostSize = (m: SceneModel): { width: number; height: number; thickness: number } | null => {
  const vars = Object.values(m.variables ?? {});
  const read = (key: string): number | undefined => {
    const v = vars.find((x) => reservedKey(x.name) === key);
    if (!v) return undefined;
    const e = effectiveVariableValue(m, m.variables, v.id);
    return e !== undefined && Number.isFinite(e) ? e : v.value;
  };
  const width = read(OPENING_RESERVED.width);
  const height = read(OPENING_RESERVED.height);
  const thickness = read(OPENING_RESERVED.thickness);
  if (!(width! > 0 && height! > 0 && thickness! > 0)) return null;
  return { width: width!, height: height!, thickness: thickness! };
};

/** The wall stub boxes around a hole of the given size (object frame). */
export const hostGhostBoxes = (
  kind: ObjectHostKind,
  { width, height, thickness }: { width: number; height: number; thickness: number },
): MeshData[] => {
  const y0 = -thickness / 2;
  const y1 = thickness / 2;
  // A window and a skylight sit in a four-sided cut; a door stands on the floor.
  const closed = kind === 'window' || kind === 'skylight';
  const bottom = closed ? -STUB_UNDER : 0;
  const top = height + STUB_OVER;
  const boxes = [
    boxMesh([-STUB_SIDE, y0, bottom], [0, y1, top]),
    boxMesh([width, y0, bottom], [width + STUB_SIDE, y1, top]),
    boxMesh([0, y0, height], [width, y1, top]),
  ];
  if (closed) boxes.push(boxMesh([0, y0, bottom], [width, y1, 0]));
  return boxes;
};

export const OpeningHostGhost3D = () => {
  const host = useStore((s) => s.spaces[s.activeSpaceId]?.object?.host);
  const model = useStore((s) => s.model);
  const { smoothAngle } = useStyle3d();
  const size = host ? editorHostSize(model) : null;
  const w = size?.width;
  const h = size?.height;
  const t = size?.thickness;
  const bodies = useMemo(
    () => (host && w && h && t ? hostGhostBoxes(host, { width: w, height: h, thickness: t }).map((b) => buildSolidBody(b, smoothAngle)) : []),
    [host, w, h, t, smoothAngle],
  );
  return (
    <>
      {bodies.map((body, i) => (
        <SolidMesh key={i} body={body} color="#94a3b8" ghost />
      ))}
    </>
  );
};
