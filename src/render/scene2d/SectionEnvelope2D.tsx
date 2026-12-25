/**
 * The planning envelope on a live section or elevation (v93, gap G27): the
 * breach tint under the linework, the height plane (dashed), the breach
 * outline and the finished ground line, each captioned. Draws the scene's
 * `envelope` (core sectionEnvelope.ts), the same primitives both print
 * emitters draw.
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Line, Html } from '@react-three/drei';
import type { SectionEnvelope } from '@core/index';

const Z_BREACH = -0.6; // over the opaque beyond bodies (z <= -1), under every ink layer
const Z_LINE = 0.12; // over the cut outlines

export const SectionEnvelope2D = ({ envelope }: { envelope: SectionEnvelope }) => {
  const fills = useMemo(
    () =>
      envelope.fills.map((f) => {
        const [outer, ...holes] = f.rings;
        const shape = new THREE.Shape(outer.map(([h, v]) => new THREE.Vector2(h, v)));
        for (const hole of holes) shape.holes.push(new THREE.Path(hole.map(([h, v]) => new THREE.Vector2(h, v))));
        return { geometry: new THREE.ShapeGeometry(shape), color: f.color };
      }),
    [envelope],
  );
  useEffect(() => () => fills.forEach((f) => f.geometry.dispose()), [fills]);

  return (
    <>
      {fills.map((f, i) => (
        <mesh key={`f${i}`} geometry={f.geometry} position={[0, 0, Z_BREACH]} frustumCulled={false}>
          <meshBasicMaterial color={f.color} transparent opacity={0.7} depthWrite={false} />
        </mesh>
      ))}
      {envelope.lines.map((l, i) =>
        l.segments.length ? (
          <Line
            key={`l${i}`}
            points={l.segments.flatMap(([a, c]) => [[a[0], a[1], Z_LINE], [c[0], c[1], Z_LINE]] as [number, number, number][])}
            segments
            color={l.color}
            lineWidth={l.dash ? 1.6 : 2}
            dashed={!!l.dash}
            dashSize={300}
            gapSize={120}
          />
        ) : null,
      )}
      {envelope.texts.map((t, i) => (
        <Html key={`t${i}`} wrapperClass="plan-html" position={[t.at[0], t.at[1], Z_LINE]} style={{ pointerEvents: 'none' }}>
          <div className="small" style={{ whiteSpace: 'nowrap', color: t.color, transform: t.anchor === 'end' ? 'translate(-100%, -130%)' : 'translate(0, -130%)' }}>
            {t.text}
          </div>
        </Html>
      ))}
    </>
  );
};
