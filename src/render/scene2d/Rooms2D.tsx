/**
 * Plan rooms (v85, gap G10). Each room of the plan's storey draws a light
 * fill (unless the room turns it off) and its tag: name, number and area, the
 * lines `roomTagLines` gives the print emitters too. The selected or
 * pre-highlighted room shows its outline. Picking is the core hit test
 * (`pick.ts` kind 'room': the tag, else the interior as a last resort).
 *
 * Follows Structural2D: hidden with its layer, the Navigator eye and the
 * renovation filter, drawn on its home storey only, and absent inside open
 * group or terrain contexts.
 *
 * Scale stage 17: the tags share one DOM label layer (PlanHtmlLayer) instead
 * of one drei `Html` each; the DOM of a tag is unchanged.
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Line } from '@react-three/drei';
import { triangulateFlat } from '@core/blocks/polygon-triangulation-2d';
import {
  isLayerHidden,
  isRenoHidden,
  renoStyle,
  statusOf,
  resolveRoomBoundary,
  roomMovedBy,
  roomLevelId,
  roomTagLines,
  roomTagPoint,
  type RenoContext,
  type Room,
  type SceneModel,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore, isMultiSelected } from '@state/store';
import { useTileLevelId } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { HtmlLabel, PlanHtmlLayer } from './PlanHtmlLayer';

const Z_FILL = -0.55; // under the plan linework and the filled-region bodies (-0.5)
const Z_LINE = 0.3; // outline: with the plan region highlight
const Z_TAG = 0.4;

/** The light room tint. */
export const ROOM_FILL_COLOR = '#93c5fd';
const ROOM_FILL_OPACITY = 0.16;

type P3 = [number, number, number];

/** Flat fill geometry for an outer ring and its holes. Null when degenerate. */
export const roomFillGeometry = (outer: Vec2[], holes: Vec2[][]): THREE.BufferGeometry | null => {
  if (outer.length < 3) return null;
  const flat: number[] = [];
  for (const p of outer) flat.push(p[0], p[1]);
  const holeStarts: number[] = [];
  let at = outer.length;
  for (const h of holes) {
    if (h.length < 3) continue;
    holeStarts.push(at);
    for (const p of h) flat.push(p[0], p[1]);
    at += h.length;
  }
  const tris = triangulateFlat(flat, holeStarts);
  if (tris.length === 0) return null;
  const count = flat.length / 2;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = flat[i * 2];
    positions[i * 3 + 1] = flat[i * 2 + 1];
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setIndex(new THREE.BufferAttribute(new Uint32Array(tris), 1));
  return geom;
};

export const RoomFill = ({ outer, holes, color, opacity }: { outer: Vec2[]; holes: Vec2[][]; color: string; opacity: number }) => {
  const geom = useMemo(() => roomFillGeometry(outer, holes), [outer, holes]);
  useEffect(() => () => geom?.dispose(), [geom]);
  if (!geom) return null;
  return (
    <mesh geometry={geom} position={[0, 0, Z_FILL]} renderOrder={-2} frustumCulled={false} raycast={() => null}>
      <meshBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} />
    </mesh>
  );
};

const ring3 = (ring: Vec2[]): P3[] => [...ring, ring[0]].map((p): P3 => [p[0], p[1], Z_LINE]);

/** A room's live state: selected, pre-highlighted, and moved by a running Move. */
const useRoomLive = (base: Room) => {
  const active = useStore((s) => s.selectedRoomId === base.id || isMultiSelected(s.multiSelection, 'room', base.id));
  const pre = useStore((s) => {
    const c = s.hover ? s.hover.candidates[s.hover.index] : null;
    return c?.kind === 'room' && c.id === base.id;
  });
  // A running Move of this room previews it at the live offset.
  const moveDx = useStore((s) => (s.move?.target.kind === 'room' && s.move.target.id === base.id ? s.move.dx : 0));
  const moveDy = useStore((s) => (s.move?.target.kind === 'room' && s.move.target.id === base.id ? s.move.dy : 0));
  const room = moveDx !== 0 || moveDy !== 0 ? roomMovedBy(base, moveDx, moveDy) : base;
  return { active, lit: active || pre, room };
};

const RoomView = ({ room: base, model, reno }: { room: Room; model: SceneModel; reno: RenoContext | null }) => {
  const { active, lit, room } = useRoomLive(base);
  const b = resolveRoomBoundary(model, room);
  const reStyle = renoStyle(statusOf(room), reno);
  const fillColor = reStyle?.fillColor ?? ROOM_FILL_COLOR;
  const ink = active ? COLORS.selected : COLORS.preselect;
  return (
    <>
      {room.fill !== false && <RoomFill outer={b.outer} holes={b.holes} color={fillColor} opacity={ROOM_FILL_OPACITY} />}
      {lit && (
        <>
          <Line points={ring3(b.outer)} color={ink} lineWidth={2} />
          {b.holes.map((h, i) => (
            <Line key={i} points={ring3(h)} color={ink} lineWidth={2} />
          ))}
        </>
      )}
    </>
  );
};

/** A room's tag: a DOM component of the rooms' one label layer. */
export const RoomTag = ({ room: base, model, reno }: { room: Room; model: SceneModel; reno: RenoContext | null }) => {
  const { lit, room } = useRoomLive(base);
  const tag = roomTagPoint(model, room);
  const lines = roomTagLines(model, room);
  const reStyle = renoStyle(statusOf(room), reno);
  return (
    <HtmlLabel wrapperClass="plan-html" position={[tag[0], tag[1], Z_TAG]} center style={{ pointerEvents: 'none' }}>
      <div className={`anno-label room-tag${lit ? ' room-tag-lit' : ''}`} style={reStyle?.color ? { color: reStyle.color } : undefined}>
        {lines.map((l, i) => (
          <div key={i} className={i === 0 && room.name.trim() ? 'room-tag-name' : undefined}>
            {l.replace(/ m2$/, ' m²')}
          </div>
        ))}
      </div>
    </HtmlLabel>
  );
};

export const Rooms2D = () => {
  const model = useStore((s) => s.model);
  const topLevel = useStore((s) => s.activeGroupId === null && s.activeTerrainId === null);
  const levelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  const reno = useRenoContext(!topLevel);
  const rooms = Object.values(model.rooms ?? {});
  if (!topLevel || rooms.length === 0) return null;
  const shown = rooms.filter((r) => {
    if (levelId && roomLevelId(r) !== levelId) return false;
    if (isLayerHidden(r.layerId, hiddenLayerIds) || hiddenElementIds[r.id]) return false;
    return !isRenoHidden(r, reno);
  });
  return (
    <>
      {shown.map((r) => (
        <RoomView key={r.id} room={r} model={model} reno={reno} />
      ))}
      <PlanHtmlLayer>
        {shown.map((r) => (
          <RoomTag key={r.id} room={r} model={model} reno={reno} />
        ))}
      </PlanHtmlLayer>
    </>
  );
};
