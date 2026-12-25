/**
 * Batched plan text (incremental scale stage 15; design section 6, "2D
 * text"): the labels of one annotation layer draw as ONE troika
 * `BatchedText` (one draw call, a second for outlines) instead of one SDF
 * text mesh per label. A layer wraps its children in {@link TextBatch2D};
 * {@link BatchText} inside it adds a troika `Text` member to the batch (on by
 * default, `?textBatch=0` turns it off, see `batchingOn` below) and
 * keeps it in sync with its props; outside a batch it renders the plain
 * per-label text (`SdfText`), so every caller keeps working on its own.
 *
 * Members carry their own position, rotation, size, anchor, colour and
 * outline, so selection and hover recolour a member (a texel write in the
 * batch's data texture), never a new mesh. Members are not pick targets,
 * as the per-label texts they replace were not (the views pick through their
 * hit lines). A member's frame is the batch's: callers place batched text
 * only where the per-label text sat directly in the layer's frame.
 *
 * The batch syncs itself before each frame it draws (troika's onBeforeRender
 * syncs the members whose props changed and repacks once), so a member only
 * marks itself and asks for a frame.
 *
 * troika's BatchedText needs float textures (WebGL2), which every renderer
 * here has.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { useThree } from '@react-three/fiber';
import { BatchedText, Text as TroikaText } from 'troika-three-text';
import { Text } from './SdfText';
import { STACK_TEXT_MATERIAL } from './annoStack';

const BatchContext = createContext<BatchedText | null>(null);
/**
 * Batching is ON by default since the stage 15 continuation; `?textBatch=0` in the page URL turns
 * it off (the per-label path, for comparison). On large it takes the plan from 586 to 213 draw
 * calls per frame and the pan and zoom frame from 16.6 to 8.4 ms. The 750-850 ms wall-move frame
 * once blamed on it was the stress driver timing a 3D tile's concurrent mount after a layout
 * switch (traced; the driver now waits for an idle main thread); with that fixed, batching on and
 * off both show it in 0 of 6 runs. Glyph edges differ from the per-label text on 0.43-0.51% of
 * pixels (build log, stage 15).
 */
const batchingOn = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('textBatch') !== '0';

/** Batched text members created and synced since load (the stress driver reads it in dev builds). */
export const textBatchStats = { members: 0, syncs: 0 };
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__caddTextBatch = textBatchStats;

/**
 * One batch for the labels drawn inside it. `stacked` (v106 display order)
 * draws the batch at that renderOrder with no depth write: the members carry
 * the slot's z in their positions.
 */
export const TextBatch2D = ({ children, stacked }: { children: ReactNode; stacked?: { renderOrder: number } }) =>
  batchingOn ? <BatchLayer stacked={stacked}>{children}</BatchLayer> : <>{children}</>;

const BatchLayer = ({ children, stacked }: { children: ReactNode; stacked?: { renderOrder: number } }) => {
  const batch = useMemo(() => {
    const b = new BatchedText();
    // One bounding sphere over every member: never cull the whole layer's text by it.
    b.frustumCulled = false;
    return b;
  }, []);
  const order = stacked?.renderOrder;
  useLayoutEffect(() => {
    if (order === undefined) return;
    batch.renderOrder = order;
    batch.material = STACK_TEXT_MATERIAL;
  }, [batch, order]);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    const onSynced = () => invalidate();
    batch.addEventListener('synccomplete', onSynced);
    return () => {
      batch.removeEventListener('synccomplete', onSynced);
      batch.dispose();
    };
  }, [batch, invalidate]);
  return (
    <>
      <primitive object={batch} />
      <BatchContext.Provider value={batch}>{children}</BatchContext.Provider>
    </>
  );
};

export interface BatchTextProps {
  position: [number, number, number];
  rotation?: [number, number, number];
  fontSize: number;
  color: string;
  anchorX?: 'left' | 'center' | 'right';
  anchorY?: 'top' | 'top-baseline' | 'middle' | 'bottom-baseline' | 'bottom';
  outlineWidth?: number;
  outlineColor?: string;
  /** Wrap width (a DXF MTEXT box) and the alignment of wrapped lines. */
  maxWidth?: number;
  textAlign?: 'left' | 'center' | 'right';
  fillOpacity?: number;
  /** The face file (`screenFontUrl` of a text style); absent = troika's default font. */
  font?: string;
  children: string;
}


/** One label: a member of the enclosing batch, or a plain SDF text when there is none (or batching is off). */
export const BatchText = (props: BatchTextProps) => {
  const batch = useContext(BatchContext);
  if (!batch || !batchingOn) {
    const { children, ...rest } = props;
    return <Text {...rest}>{children}</Text>;
  }
  return <BatchMember batch={batch} {...props} />;
};

const BatchMember = ({
  batch,
  position,
  rotation,
  fontSize,
  color,
  anchorX,
  anchorY,
  outlineWidth,
  outlineColor,
  maxWidth,
  textAlign,
  fillOpacity,
  font,
  children,
}: BatchTextProps & { batch: BatchedText }) => {
  const text = useMemo(() => {
    textBatchStats.members++;
    return new TroikaText();
  }, []);
  const invalidate = useThree((s) => s.invalidate);
  useLayoutEffect(() => {
    batch.addText(text);
    return () => {
      batch.removeText(text);
      text.dispose();
      invalidate();
    };
  }, [batch, text, invalidate]);
  useLayoutEffect(() => {
    text.text = children;
    text.fontSize = fontSize;
    text.color = color;
    text.anchorX = anchorX ?? 'center';
    text.anchorY = anchorY ?? 'middle';
    text.outlineWidth = outlineWidth ?? 0;
    if (outlineColor !== undefined) text.outlineColor = outlineColor;
    text.maxWidth = maxWidth ?? Infinity;
    text.textAlign = textAlign ?? 'left';
    text.fillOpacity = fillOpacity ?? 1;
    // `font` is a troika Text field the local typings leave out.
    (text as TroikaText & { font: string | null }).font = font ?? null;
    text.position.set(position[0], position[1], position[2]);
    text.rotation.set(rotation?.[0] ?? 0, rotation?.[1] ?? 0, rotation?.[2] ?? 0);
    text.updateMatrix();
    textBatchStats.syncs++;
    invalidate();
  }, [batch, text, invalidate, children, fontSize, color, anchorX, anchorY, outlineWidth, outlineColor, maxWidth, textAlign, fillOpacity, font, position[0], position[1], position[2], rotation?.[0], rotation?.[1], rotation?.[2]]);
  return null;
};
