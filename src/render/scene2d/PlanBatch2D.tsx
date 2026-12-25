/**
 * React side of the plan 2D chunks (planBatch.ts). A layer wraps its views in
 * {@link PlanBatch2D}; inside it {@link BatchLine} and {@link BatchFill} add
 * their piece to the layer's chunks instead of mounting a drei `<Line>` or a
 * mesh. Outside a batch they render the plain per-piece object, so a view
 * still works wherever else it is mounted.
 *
 * Only display pieces in the layer's own frame may batch: a piece inside a
 * transformed `<group>`, a pick target (pointer handlers) or a piece whose
 * object something reads keeps its own `<Line>` or mesh.
 *
 * The batch flushes in a frame callback that runs before the plan renders, so
 * every member a commit changed lands in the same frame.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, type ComponentProps, type ReactNode } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import { FillBatch, LineBatch, newFillMember, newLineMember, planBatchStats, type P3 } from './planBatch';
import { useStable } from '../useStable';
import { COLORS } from '../edgeStyle';

/**
 * Emphasis tier of a batched look: every plan view draws a selected piece in
 * COLORS.selected and a preselected one in COLORS.preselect, so the colour
 * says which pieces must draw over their neighbours (planBatch.ts lookDrawRank).
 */
export const emphasisTier = (color: string): number => (color === COLORS.selected ? 2 : color === COLORS.preselect ? 1 : 0);

interface Batches {
  lines: LineBatch;
  fills: FillBatch;
}

const PlanBatchContext = createContext<Batches | null>(null);

/** Plan batching is on by default; `?planBatch=0` turns it off (the per-piece path, for comparison). */
export const planBatchOn = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('planBatch') !== '0';

/**
 * The live batches per layer name (dev builds): the stress chunk oracle
 * (scripts/stress/planBatchOracle.ts) reads them, and `__caddPlanBatch` the counters.
 */
const devRegistry: Map<string, Set<Batches>> | null =
  import.meta.env.DEV && typeof window !== 'undefined' ? ((window as unknown as Record<string, unknown>).__caddPlanBatches = new Map<string, Set<Batches>>()) as Map<string, Set<Batches>> : null;
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__caddPlanBatch = planBatchStats;

/** One set of chunks for the pieces drawn inside it; `name` labels the layer for the dev oracle. */
export const PlanBatch2D = ({ name, children }: { name: string; children: ReactNode }) =>
  planBatchOn ? <BatchLayer name={name}>{children}</BatchLayer> : <>{children}</>;

const BatchLayer = ({ name, children }: { name: string; children: ReactNode }) => {
  const batches = useMemo<Batches>(() => ({ lines: new LineBatch(), fills: new FillBatch() }), []);
  const invalidate = useThree((s) => s.invalidate);
  batches.lines.onDirty = invalidate;
  batches.fills.onDirty = invalidate;
  useEffect(() => {
    if (devRegistry) {
      let set = devRegistry.get(name);
      if (!set) devRegistry.set(name, (set = new Set()));
      set.add(batches);
    }
    return () => {
      devRegistry?.get(name)?.delete(batches);
      batches.lines.dispose();
      batches.fills.dispose();
    };
  }, [batches, name]);
  // Priority 0: runs before R3F renders the frame (a positive priority would take the render over).
  useFrame(() => {
    batches.fills.flush();
    batches.lines.flush();
  });
  return (
    <>
      <primitive object={batches.fills.root} />
      <primitive object={batches.lines.root} />
      <PlanBatchContext.Provider value={batches}>{children}</PlanBatchContext.Provider>
    </>
  );
};

export interface BatchLineProps {
  points: P3[];
  segments?: boolean;
  color: string;
  lineWidth: number;
  /** See LineLook.widthKey: the stable cause of a zoom-driven width (pen weight and plan scale). */
  widthKey?: string;
  dashed?: boolean;
  dashSize?: number;
  gapSize?: number;
  transparent?: boolean;
  opacity?: number;
  renderOrder?: number;
  /** False: writes no depth (a display-order unit behind the model, v106). */
  depthWrite?: boolean;
  /** Draw at exactly `renderOrder` (v106 display order, planBatch.ts LineLook.exact). */
  exact?: boolean;
}

/** One display line: a member of the enclosing batch, or a plain drei `<Line>` without one. */
export const BatchLine = (props: BatchLineProps) => {
  const b = useContext(PlanBatchContext);
  if (!b) {
    const { widthKey: _k, exact: _x, ...rest } = props;
    return <Line {...rest} />;
  }
  return <LineMemberView batch={b.lines} {...props} />;
};

const LineMemberView = ({ batch, points, segments, color, lineWidth, widthKey, dashed, dashSize, gapSize, transparent, opacity, renderOrder, depthWrite, exact }: BatchLineProps & { batch: LineBatch }) => {
  const m = useMemo(() => newLineMember(), []);
  useLayoutEffect(() => () => batch.remove(m), [batch, m]);
  useLayoutEffect(() => {
    batch.setLine(m, points, !!segments, {
      color,
      lineWidth,
      widthKey,
      dashed: !!dashed,
      // LineMaterial's defaults, which drei leaves in place when a prop is absent.
      dashSize: dashSize ?? 1,
      gapSize: gapSize ?? 1,
      transparent: !!transparent,
      opacity: opacity ?? 1,
      renderOrder: renderOrder ?? 0,
      tier: emphasisTier(color),
      ...(depthWrite === false ? { depthWrite: false } : {}),
      ...(exact ? { exact: true } : {}),
    });
  }, [batch, m, points, segments, color, lineWidth, widthKey, dashed, dashSize, gapSize, transparent, opacity, renderOrder, depthWrite, exact]);
  return null;
};

export interface BatchFillProps {
  /** Triangle positions (x, y, z per vertex) in the batch's frame, z = 0 as the per-piece geometry. */
  positions: Float32Array;
  index: Uint32Array;
  color: string;
  opacity: number;
  transparent: boolean;
  depthWrite: boolean;
  renderOrder: number;
  z: number;
  /** Painter layer inside renderOrder for the batched path (planBatch.ts FillLook.layer); the per-piece mesh draws in mount order. */
  layer?: number;
  /** Draw at exactly `renderOrder` (v106 display order). */
  exact?: boolean;
}

/** One display fill: a member of the enclosing batch, or a plain mesh without one. */
export const BatchFill = (props: BatchFillProps) => {
  const b = useContext(PlanBatchContext);
  if (!b) return <PlainFill {...props} />;
  return <FillMemberView batch={b.fills} {...props} />;
};

/** The per-piece fill mesh (no batch): its own geometry, disposed when it changes. */
const PlainFill = ({ positions, index, color, opacity, transparent, depthWrite, renderOrder, z }: BatchFillProps) => {
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setIndex(new THREE.BufferAttribute(index, 1));
    return g;
  }, [positions, index]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <mesh geometry={geometry} position={[0, 0, z]} renderOrder={renderOrder} frustumCulled={false}>
      <meshBasicMaterial color={color} transparent={transparent} opacity={opacity} depthWrite={depthWrite} />
    </mesh>
  );
};

const FillMemberView = ({ batch, positions, index, color, opacity, transparent, depthWrite, renderOrder, z, layer, exact }: BatchFillProps & { batch: FillBatch }) => {
  const m = useMemo(() => newFillMember(), []);
  useLayoutEffect(() => () => batch.remove(m), [batch, m]);
  useLayoutEffect(() => {
    batch.setFill(m, positions, index, { color, opacity, transparent, depthWrite, renderOrder, z, tier: emphasisTier(color), layer, ...(exact ? { exact: true } : {}) });
  }, [batch, m, positions, index, color, opacity, transparent, depthWrite, renderOrder, z, layer, exact]);
  return null;
};

/**
 * A plain drei `<Line>` whose points keep their array while equal (useStable): for lines that stay
 * per piece (pick targets, hit lines), so a commit that leaves the piece alone keeps its geometry.
 */
export const StableLine = ({ points, ...rest }: ComponentProps<typeof Line>) => {
  const stable = useStable(points);
  return <Line points={stable} {...rest} />;
};
