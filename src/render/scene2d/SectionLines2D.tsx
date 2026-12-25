/**
 * Placed section-line markers in the plan (v64, stage 1): each
 * {@link SectionLine} renders as its cut line, a screen-stable viewing flag at
 * both ends (a tick toward the viewing side), and the marker name just off end
 * `a`. Clicking the marker selects it as a unit (the text-note pattern —
 * direct `selectSectionLine`, an invisible pick strip along the line); the
 * selected marker highlights. Layer-hidden markers don't render.
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Line, Html } from '@react-three/drei';
import { Text } from './SdfText';
import type { ThreeEvent } from '@react-three/fiber';
import { sectionNormal, sectionDir, isRenoHidden, elevationMarkerGlyph, elevationMarkerOnLevel, viewRefLabel, type SectionLine } from '@core/index';
import { useRenoContext } from '../useRenoContext';
import { useStore, hostModel } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { PHONE } from '@state/phone';
import { useTileLevelId } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { useOverlayScale } from './useOverlayScale';

const Z = 0.3; // above plan linework, below active-tool overlays
const MARKER_COLOR = '#7c3aed'; // section markers (violet — distinct from links/terrain)
const FLAG_PX = 16; // viewing-side tick length (screen px)
const PICK_PX = 14; // pick strip width (screen px)

/**
 * Open the live section a marker cuts, as the palette's Open section button
 * does: the action palette the first click of a double-click opened closes.
 */
export const openSectionFromMarker = (line: SectionLine): void => {
  const s = useStore.getState();
  s.closePalette();
  s.setActiveView(line.viewId);
};

const Marker = ({ line }: { line: SectionLine }) => {
  const selected = useStore((s) => s.selectedSectionLineId === line.id);
  const selectSectionLine = useStore((s) => s.selectSectionLine);
  const openPalette = useStore((s) => s.openPalette);
  const { px } = useOverlayScale();
  // The sheet reference the printed marker carries (G19).
  const ref = useStore((s) => viewRefLabel(hostModel(s), line.viewId));

  // Select + open the action palette at the cursor (Move / flip / open / delete).
  const pick = (clientX: number, clientY: number): void => {
    selectSectionLine(line.id);
    openPalette({ kind: 'sectionLine', id: line.id }, clientX, clientY);
  };

  const d = sectionDir(line);
  const n = sectionNormal(line);
  if (!d || !n) return null;
  const [ax, ay] = line.a;
  const [bx, by] = line.b;
  const flag = px(FLAG_PX);
  const color = selected ? COLORS.selected : MARKER_COLOR;

  const mid: [number, number] = [(ax + bx) / 2, (ay + by) / 2];
  const len = Math.hypot(bx - ax, by - ay);
  const angle = Math.atan2(by - ay, bx - ax);

  return (
    <>
      <Line
        points={[
          [ax, ay, Z],
          [bx, by, Z],
        ]}
        color={color}
        lineWidth={selected ? 2.5 : 1.8}
      />
      {/* Viewing-side flags: a tick at each end pointing the way the viewer looks. */}
      <Line
        points={[
          [ax, ay, Z],
          [ax + n[0] * flag, ay + n[1] * flag, Z],
        ]}
        color={color}
        lineWidth={selected ? 2.5 : 1.8}
      />
      <Line
        points={[
          [bx, by, Z],
          [bx + n[0] * flag, by + n[1] * flag, Z],
        ]}
        color={color}
        lineWidth={selected ? 2.5 : 1.8}
      />
      {/* Name bubble just off end `a`, on the viewing side. */}
      <Html wrapperClass="plan-html" position={[ax + n[0] * flag * 1.6, ay + n[1] * flag * 1.6, Z]} center>
        <div
          className="measure-label"
          style={{ color, borderColor: color, cursor: 'pointer' }}
          onClick={(e) => {
            e.stopPropagation();
            pick(e.clientX, e.clientY);
          }}
        >
          {ref && !PHONE ? `${line.name} · ${ref}` : line.name}
        </div>
      </Html>
      {/* Invisible pick strip along the line (the text-note direct-select
          pattern); double-click opens the live section view. */}
      <mesh
        position={[mid[0], mid[1], Z - 0.01]}
        rotation={[0, 0, angle]}
        onClick={(e) => {
          e.stopPropagation();
          pick(e.nativeEvent.clientX, e.nativeEvent.clientY);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          openSectionFromMarker(line);
        }}
      >
        <planeGeometry args={[len, px(PICK_PX)]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
    </>
  );
};

/**
 * An elevation marker (v84): the core glyph the print emitters draw
 * (`elevationMarkerGlyph`), sized to the plan's drawing scale so the screen
 * shows what prints: a circle, a filled pointer toward the face looked at,
 * the name behind it, and for an interior elevation its width as a thin line.
 */
const ElevationMarker = ({ line, planScale }: { line: SectionLine; planScale: number }) => {
  const selected = useStore((s) => s.selectedSectionLineId === line.id);
  const selectSectionLine = useStore((s) => s.selectSectionLine);
  const openPalette = useStore((s) => s.openPalette);
  const g = useMemo(() => elevationMarkerGlyph(line, planScale), [line, planScale]);
  const ref = useStore((s) => viewRefLabel(hostModel(s), line.viewId));
  const pointer = useMemo(() => {
    if (!g) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(g.pointer.flatMap(([x, y]) => [x, y, Z])), 3));
    return geo;
  }, [g]);
  useEffect(() => () => pointer?.dispose(), [pointer]);
  if (!g || !pointer) return null;
  const color = selected ? COLORS.selected : MARKER_COLOR;
  const r = Math.hypot(g.circle[0][0] - g.center[0], g.circle[0][1] - g.center[1]);
  const pick = (e: ThreeEvent<MouseEvent>): void => {
    e.stopPropagation();
    selectSectionLine(line.id);
    openPalette({ kind: 'sectionLine', id: line.id }, e.nativeEvent.clientX, e.nativeEvent.clientY);
  };
  return (
    <>
      <Line points={[...g.circle, g.circle[0]].map(([x, y]) => [x, y, Z] as [number, number, number])} color={color} lineWidth={selected ? 2.5 : 1.6} />
      <mesh geometry={pointer}>
        <meshBasicMaterial color={color} side={THREE.DoubleSide} />
      </mesh>
      {g.extent && (
        <Line
          points={g.extent.map(([x, y]) => [x, y, Z] as [number, number, number])}
          color={color}
          lineWidth={1}
          dashed
          dashSize={r / 2}
          gapSize={r / 3}
        />
      )}
      <Text position={[g.label.at[0], g.label.at[1], Z]} fontSize={g.label.height * Math.max(1, planScale)} color={color} anchorX="center" anchorY="middle">
        {line.name}
      </Text>
      {ref && (
        <Text position={[g.refAt[0], g.refAt[1], Z]} fontSize={0.8 * g.label.height * Math.max(1, planScale)} color={color} anchorX="center" anchorY="middle">
          {ref}
        </Text>
      )}
      {/* Pick disc over the circle and pointer; double-click opens the elevation. */}
      <mesh
        position={[g.center[0], g.center[1], Z - 0.01]}
        onClick={pick}
        onDoubleClick={(e) => {
          e.stopPropagation();
          openSectionFromMarker(line);
        }}
      >
        <circleGeometry args={[r * 1.9, 24]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
    </>
  );
};

export const SectionLines2D = () => {
  const sectionLines = useStore((s) => s.model.sectionLines);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const levelId = useTileLevelId();
  // Elevation markers are drawn at the plan's drawing scale, as they print.
  const planScale = useDisplayPrefs((s) => s.planScale);
  // Section markers sit at the top level of a model space; a renovation filter
  // that hides a marker's status hides the marker, like its layer does.
  const reno = useRenoContext(false);
  const lines = Object.values(sectionLines).filter((l) => !(l.layerId && hiddenLayerIds[l.layerId]) && !isRenoHidden(l, reno));
  if (lines.length === 0) return null;
  return (
    <>
      {lines.map((l) =>
        !l.marker ? (
          <Marker key={l.id} line={l} />
        ) : elevationMarkerOnLevel(l, levelId) ? (
          <ElevationMarker key={l.id} line={l} planScale={planScale} />
        ) : null,
      )}
    </>
  );
};
