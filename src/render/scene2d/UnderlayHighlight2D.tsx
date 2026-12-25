/**
 * The selection highlight of an underlay (a PDF page, an image, a DXF), in a
 * fill's look (FilledRegions2D): a body tint over its visible region (crop
 * minus holes, else its frame) while it is selected or pre-selected, its
 * pre-selected boundary edge cyan and the edge its palette works on green, a
 * boundary corner as Vertices2D's dot. At rest it draws nothing: an underlay
 * has no faint body of its own, its drawing is what shows.
 *
 * A layer of its own: a hover over an underlay re-renders this small layer,
 * never the underlay's line work (References2D).
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Line } from '@react-three/drei';
import { refWorldFromLocal, underlayRings, type Reference } from '@core/index';
import { triangulateFlat } from '@core/blocks/polygon-triangulation-2d';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import { COLORS } from '../edgeStyle';
import { bodyTint } from './bodyTint';
import { usePreselectedUnderlayPart } from './usePreselect';
import { useUnderlayPlacement } from './underlayPlacement';
import { useOverlayScale } from './useOverlayScale';
import { UNDERLAY_BLEND, UNDERLAY_LINE_RENDER_ORDER } from './underlayFills';
import { VERTEX_HANDLE_PX, VERTEX_HANDLE_SHOWN, VERTEX_HANDLE_Z } from './Vertices2D';

const Z_TINT = -0.79; // just over the underlays (DXF / PDF -0.8, images -0.82), under the model
// Opaque list, still blended: after every underlay layer (pictures, fills, lines), before all model content.
const TINT_RENDER_ORDER = UNDERLAY_LINE_RENDER_ORDER + 0.1;
const Z_EDGE = 0.2; // a highlighted boundary edge: over the plan line work, under the corner dot
const EDGE_PX = 2; // the boundary has no pen of its own: a thin screen line
const DEG2RAD = Math.PI / 180;

/** Earcut body of the rings (outer, then holes), local frame, flat at z = 0. */
const buildTint = (rings: Vec2[][]): THREE.BufferGeometry | null => {
  const flat: number[] = [];
  const holeStarts: number[] = [];
  rings.forEach((ring, i) => {
    if (ring.length < 3) return;
    if (i > 0) holeStarts.push(flat.length / 2);
    for (const p of ring) flat.push(p[0], p[1]);
  });
  const tris = triangulateFlat(flat, holeStarts);
  if (tris.length === 0) return null;
  const positions = new Float32Array((flat.length / 2) * 3);
  for (let i = 0; i < flat.length / 2; i++) {
    positions[i * 3] = flat[i * 2];
    positions[i * 3 + 1] = flat[i * 2 + 1];
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setIndex(new THREE.BufferAttribute(new Uint32Array(tris), 1));
  return geom;
};

/** `e<ring>:<i>` / `v<ring>:<i>` as [ring, i] when it is of `kind`, else null. */
const partOf = (code: string | null, kind: 'e' | 'v'): [number, number] | null => {
  if (!code || code[0] !== kind) return null;
  const [ring, i] = code.slice(1).split(':').map(Number);
  return [ring, i];
};

/** A boundary corner: Vertices2D's shown handle, a constant screen size. */
const CornerDot = ({ point, color }: { point: Vec2; color: string }) => {
  const { px } = useOverlayScale();
  const half = VERTEX_HANDLE_SHOWN * px(VERTEX_HANDLE_PX);
  return (
    <mesh position={[point[0], point[1], VERTEX_HANDLE_Z]}>
      <planeGeometry args={[half, half]} />
      <meshBasicMaterial color={color} transparent opacity={1} />
    </mesh>
  );
};

const UnderlayHighlight = ({ reference }: { reference: Reference }) => {
  const id = reference.id;
  const selected = useStore((s) => s.selection?.kind === 'reference' && s.selection.id === id);
  const pre = usePreselectedUnderlayPart(id);
  // The part its palette works on (the selected edge or corner).
  const picked = useStore((s) => {
    const t = s.palette?.target;
    if (t?.kind !== 'reference' || t.id !== id || t.ring === undefined) return null;
    return t.vertex !== undefined ? `v${t.ring}:${t.vertex}` : t.edge !== undefined ? `e${t.ring}:${t.edge}` : null;
  });
  const prepared = useDxfDrawings((s) => {
    const e = s.entries[id];
    return e?.status === 'ready' ? e.prepared : undefined;
  });
  const p = useUnderlayPlacement(reference);
  const rings = useMemo(() => underlayRings(reference, prepared), [reference, prepared]);
  const tint = useMemo(() => (rings ? buildTint(rings) : null), [rings]);
  useEffect(() => () => tint?.dispose(), [tint]);
  if (!rings) return null;

  const world = (q: Vec2): Vec2 => refWorldFromLocal(p, q);
  const edgeLine = (part: [number, number] | null, color: string, key: string) => {
    const r = part ? rings[part[0]] : undefined;
    if (!part || !r || part[1] >= r.length) return null;
    const a = world(r[part[1]]);
    const b = world(r[(part[1] + 1) % r.length]);
    return <Line key={key} points={[[a[0], a[1], Z_EDGE], [b[0], b[1], Z_EDGE]]} color={color} lineWidth={EDGE_PX} />;
  };
  const corner = (part: [number, number] | null, color: string, key: string) => {
    const q = part ? rings[part[0]]?.[part[1]] : undefined;
    return q ? <CornerDot key={key} point={world(q)} color={color} /> : null;
  };
  const { color, opacity } = bodyTint(selected, pre === 'body');
  // A part both picked and hovered shows as picked (green), as an edge or a vertex does.
  const preShown = pre !== picked ? pre : null;

  return (
    <>
      {(selected || pre === 'body') && tint && (
        <group position={[p.x, p.y, Z_TINT]} rotation={[0, 0, p.rotation * DEG2RAD]} scale={[p.scale, p.scale, 1]}>
          <mesh geometry={tint} renderOrder={TINT_RENDER_ORDER} frustumCulled={false}>
            <meshBasicMaterial color={color} opacity={opacity} {...UNDERLAY_BLEND} />
          </mesh>
        </group>
      )}
      {edgeLine(partOf(picked, 'e'), COLORS.selected, 'picked-edge')}
      {edgeLine(partOf(preShown, 'e'), COLORS.preselect, 'pre-edge')}
      {corner(partOf(picked, 'v'), COLORS.selected, 'picked-corner')}
      {corner(partOf(preShown, 'v'), COLORS.preselect, 'pre-corner')}
    </>
  );
};

/** The highlight of every underlay that needs one: the selected one, the hovered one, the one its palette works on. */
export const UnderlayHighlights2D = () => {
  // A joined primitive, so a pointer move that keeps the same underlays re-renders nothing.
  const ids = useStore((s) => {
    const out = new Set<string>();
    if (s.selection?.kind === 'reference') out.add(s.selection.id);
    const c = s.hover ? s.hover.candidates[s.hover.index] : undefined;
    if (c?.kind === 'reference' && c.index < 0) out.add(c.refId);
    if (s.palette?.target.kind === 'reference') out.add(s.palette.target.id);
    return [...out].sort().join('|');
  });
  const references = useStore((s) => s.model.references);
  const hidden = useStore((s) => s.hiddenElementIds);
  if (!ids) return null;
  return (
    <>
      {ids.split('|').map((id) => {
        const r = references[id];
        return r && !hidden[id] ? <UnderlayHighlight key={id} reference={r} /> : null;
      })}
    </>
  );
};
