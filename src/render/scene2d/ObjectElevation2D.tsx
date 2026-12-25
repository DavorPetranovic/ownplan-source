/**
 * Object-editor **elevation overlay** (v57). When the Object Editor's 2D pane is a
 * Front (XZ) or Side (YZ) elevation, this draws the members projected into that
 * plane plus the reference-plane DATUM lines. Coordinates map straight to the plan
 * Canvas (`[inPlaneHorizontal, worldZ]` → `[x, y]`, the ortho camera looks down −Z).
 *
 * It is **display-only**: picking runs through the shared hover machine (the
 * always-mounted PickOverlay feeds `updateHoverAt`, which builds `elevMember` /
 * `datum` candidates via `elevationPickCandidates`, and MarqueeOverlay commits the
 * pick), so Tab / hover-highlight / select behave exactly like the plan. This
 * component only reflects that state: it tints the hovered / selected member and
 * datum, and — while a "Link to member" gesture is armed — emphasises the face
 * (top / bottom) the cursor is over.
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Line } from '@react-three/drei';
import { buildElevationScene, datumViewOf, type MemberElevationBox } from '@core/index';
import { useStore } from '@state/store';
import { tileSketchPlane } from '@state/slices/tiles';
import { useTileId } from '../tileContext';
import { COLORS } from '../edgeStyle';

const DATUM_COLOR = '#ff3ea5'; // the reference-line pink (Edges2D CONSTRUCTION_COLOR)
const ARMED_COLOR = '#39a0ff'; // a datum armed for "Link to member", or the face to link
const Z = 0;

/** The four edges of a member's projected box (for a hover / selected outline). */
const boxLoop = (b: MemberElevationBox, z = Z + 0.03): [number, number, number][] => [
  [b.hMin, b.zMin, z],
  [b.hMax, b.zMin, z],
  [b.hMax, b.zMax, z],
  [b.hMin, b.zMax, z],
  [b.hMin, b.zMin, z],
];

export const ObjectElevation2D = () => {
  // This tile's own plane (an object editor shows Top, Front and Left at once).
  const tileId = useTileId();
  const plane = useStore((s) => tileSketchPlane(s, tileId));
  const model = useStore((s) => s.model);
  const isObjectSpace = useStore((s) => !!s.spaces[s.activeSpaceId]?.object);
  const hover = useStore((s) => s.hover);
  const selectedExtrusionId = useStore((s) => s.selectedExtrusionId);
  const selectedRevolveId = useStore((s) => s.selectedRevolveId);
  const selectedPlaneId = useStore((s) => s.selectedPlaneId);
  const datumLinkSource = useStore((s) => s.datumLinkSource);
  const active = isObjectSpace && plane !== 'top';

  const scene = useMemo(
    () => (active ? buildElevationScene(model, plane) : null),
    [active, model, plane],
  );

  const geometry = useMemo(() => {
    if (!scene || scene.segments.length === 0) return null;
    const positions = new Float32Array(scene.segments.length * 6);
    scene.segments.forEach(([a, b], i) => {
      positions[i * 6] = a[0];
      positions[i * 6 + 1] = a[1];
      positions[i * 6 + 2] = Z;
      positions[i * 6 + 3] = b[0];
      positions[i * 6 + 4] = b[1];
      positions[i * 6 + 5] = Z;
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return g;
  }, [scene]);
  useEffect(() => () => geometry?.dispose(), [geometry]);

  // Datums as their quads project here: a line edge-on, the quad outline face-on.
  const view = useMemo(() => (active ? datumViewOf(model, plane) : null), [active, model, plane]);

  if (!active || !scene || !view) return null;
  const r = view.rect;
  const hovered = hover?.candidates[hover.index];
  const datumColor = (id: string): string =>
    datumLinkSource === id
      ? ARMED_COLOR
      : id === selectedPlaneId
        ? COLORS.selected
        : hovered?.kind === 'datum' && hovered.id === id
          ? COLORS.preselect
          : DATUM_COLOR;

  return (
    <>
      {geometry && (
        <lineSegments geometry={geometry} frustumCulled={false}>
          <lineBasicMaterial color={COLORS.plain} />
        </lineSegments>
      )}

      {/* Member hover / selected outline + (while arming a datum link) the face. */}
      {scene.members.map((mb) => {
        const selected = mb.id === selectedExtrusionId || mb.id === selectedRevolveId;
        const isHover = hovered?.kind === 'elevMember' && hovered.id === mb.id;
        const armFace = datumLinkSource && isHover && hovered.kind === 'elevMember' ? hovered.face : null;
        return (
          <group key={mb.id}>
            {(selected || isHover) && (
              <Line points={boxLoop(mb)} color={selected ? COLORS.selected : COLORS.preselect} lineWidth={1.5} />
            )}
            {armFace && (
              <Line
                points={[
                  [mb.hMin, armFace === 'top' ? mb.zMax : mb.zMin, Z + 0.04],
                  [mb.hMax, armFace === 'top' ? mb.zMax : mb.zMin, Z + 0.04],
                ]}
                color={ARMED_COLOR}
                lineWidth={2.5}
              />
            )}
          </group>
        );
      })}

      {/* Datum lines (dashed) — recoloured when armed / selected / hovered. */}
      {view.lines.map((d) => {
        const points: [number, number, number][] =
          d.orient === 'h'
            ? [
                [r.hMin, d.at, Z],
                [r.hMax, d.at, Z],
              ]
            : [
                [d.at, r.vMin, Z],
                [d.at, r.vMax, Z],
              ];
        return (
          <Line key={d.id} points={points} color={datumColor(d.id)} lineWidth={1.5} dashed dashSize={90} gapSize={60} />
        );
      })}
      {view.faces.map((id) => (
        <Line
          key={id}
          points={[
            [r.hMin, r.vMin, Z],
            [r.hMax, r.vMin, Z],
            [r.hMax, r.vMax, Z],
            [r.hMin, r.vMax, Z],
            [r.hMin, r.vMin, Z],
          ]}
          color={datumColor(id)}
          lineWidth={1.5}
          dashed
          dashSize={90}
          gapSize={60}
        />
      ))}
    </>
  );
};
