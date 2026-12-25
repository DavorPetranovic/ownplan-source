/**
 * The spans of a note with styled words (Dev Note c99c9f83): one SDF text per
 * span, each in its own face, size and colour, anchored at the left end of its
 * baseline, and a thin bar under each underlined span. Drawn in the note's own
 * frame (inside its rotated group); the layout is core's (`layoutNote`), mapped
 * by `runDrawProps`.
 */
import type { Material } from 'three';
import type { ThreeEvent } from '@react-three/fiber';
import { Text } from './SdfText';
import { runUnderlineColor, type RunDrawProps } from './richTextSpans';

export const RunText = ({
  draw,
  z = 0,
  outlineColor,
  fillOpacity,
  material,
  renderOrder,
  onClick,
  onDoubleClick,
}: {
  draw: RunDrawProps;
  /** z of the glyphs and underlines in the note frame. */
  z?: number;
  /** Outline every glyph in this colour (a selected note), as the one-style note does. */
  outlineColor?: string;
  fillOpacity?: number;
  /** A stacked note's text material and draw order (v106). */
  material?: Material;
  renderOrder?: number;
  onClick?: (e: ThreeEvent<MouseEvent>) => void;
  onDoubleClick?: (e: ThreeEvent<MouseEvent>) => void;
}) => (
  <>
    {draw.spans.map((s) => (
      <Text
        key={s.key}
        position={[s.position[0], s.position[1], z]}
        fontSize={s.fontSize}
        color={s.color}
        anchorX="left"
        // A span is one line: its bottom baseline is its baseline.
        anchorY="bottom-baseline"
        font={s.font}
        outlineWidth={outlineColor ? s.fontSize * 0.04 : 0}
        outlineColor={outlineColor}
        {...(fillOpacity !== undefined ? { fillOpacity } : {})}
        {...(material ? { material } : {})}
        {...(renderOrder !== undefined ? { renderOrder } : {})}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
      >
        {s.text}
      </Text>
    ))}
    {draw.underlines.map((u) => (
      <mesh key={u.key} position={[u.centre[0], u.centre[1], z]} renderOrder={renderOrder ?? 0} raycast={() => null}>
        <planeGeometry args={[u.width, u.thickness]} />
        <meshBasicMaterial
          color={runUnderlineColor(u, outlineColor)}
          transparent={fillOpacity !== undefined || renderOrder !== undefined}
          opacity={fillOpacity ?? 1}
          depthWrite={false}
        />
      </mesh>
    ))}
  </>
);
