/**
 * One DOM overlay for many plan labels (scale stage 17).
 *
 * drei's `Html` creates a React root per label, and its mount effect calls
 * `scene.updateMatrixWorld()` once per label: with one room tag per room, a
 * 10x campus spent 22 s of its load there (labels times plan objects). This
 * layer mounts ONE root for all its labels and places them from one
 * `useFrame`, re-projecting every label only when the camera, the canvas size
 * or the layer's world matrix moved, and a single label when it mounts or its
 * position changes.
 *
 * The DOM each label gets is drei's non-transform `Html` DOM: an outer div
 * with the wrapper class, `position:absolute;top:0;left:0`, transform origin
 * 0 0 and `translate3d(x px, y px, 0) scale(1)`, holding a div with
 * `position:absolute`, `translate3d(-50%,-50%,0)` when centred and the given
 * style. The outer divs sit in one container div (absolute, no z-index, so
 * no stacking context: the wrapper's own z-index still competes with the
 * canvas, as `.plan-html` sets it). Screen positions use drei's formula
 * (project, then half size), so a label lands on the same pixel.
 */
import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import * as ReactDOM from 'react-dom/client';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';

const EPS = 0.001;

interface Slot {
  el: HTMLDivElement;
  x: number;
  y: number;
  z: number;
  /** Last written screen position; NaN until placed. */
  sx: number;
  sy: number;
  visible: boolean;
}

const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const v3 = new THREE.Vector3();
const v4 = new THREE.Vector3();
const v5 = new THREE.Vector3();

/** drei's screen position of a world point (defaultCalculatePosition). */
export const screenPositionOf = (world: THREE.Vector3, camera: THREE.Camera, width: number, height: number): [number, number] => {
  const p = v1.copy(world).project(camera);
  const wh = width / 2;
  const hh = height / 2;
  return [p.x * wh + wh, -(p.y * hh) + hh];
};

/** The labels of one layer, and what places them. */
export class HtmlLabelRegistry {
  readonly slots = new Set<Slot>();
  camera: THREE.Camera | null = null;
  width = 0;
  height = 0;
  /** The layer's world matrix (a label's position is in the layer's frame). */
  readonly matrix = new THREE.Matrix4();
  /** Placements written (a test and probe counter). */
  writes = 0;

  place(slot: Slot, force = false): void {
    const cam = this.camera;
    if (!cam) return;
    const world = v2.set(slot.x, slot.y, slot.z).applyMatrix4(this.matrix);
    // drei's isObjectBehindCamera.
    const camPos = v3.setFromMatrixPosition(cam.matrixWorld);
    const toObj = v4.copy(world).sub(camPos);
    const dir = cam.getWorldDirection(v5);
    const visible = !(toObj.angleTo(dir) > Math.PI / 2);
    if (visible !== slot.visible) {
      slot.visible = visible;
      slot.el.style.display = visible ? 'block' : 'none';
    }
    const [sx, sy] = screenPositionOf(world, cam, this.width, this.height);
    if (!force && Math.abs(sx - slot.sx) <= EPS && Math.abs(sy - slot.sy) <= EPS) return;
    slot.sx = sx;
    slot.sy = sy;
    slot.el.style.transform = `translate3d(${sx}px,${sy}px,0) scale(1)`;
    this.writes++;
  }

  placeAll(): void {
    for (const s of this.slots) this.place(s);
  }
}

const RegistryContext = createContext(null as HtmlLabelRegistry | null);

/** Camera, size and layer matrix as one comparable signature. */
const signatureOf = (cam: THREE.Camera, width: number, height: number, matrix: THREE.Matrix4, out: number[]): boolean => {
  let changed = false;
  let i = 0;
  const put = (v: number) => {
    if (out[i] !== v) {
      out[i] = v;
      changed = true;
    }
    i++;
  };
  for (const e of cam.matrixWorld.elements) put(e);
  for (const e of cam.projectionMatrix.elements) put(e);
  for (const e of matrix.elements) put(e);
  put(width);
  put(height);
  return changed;
};

/**
 * The layer: put it in the R3F tree; its children are rendered in a DOM root
 * over the canvas (they are DOM components, not three objects), and each
 * `HtmlLabel` among them is placed at its world position.
 */
export const PlanHtmlLayer = ({ children, registryRef }: { children?: ReactNode; registryRef?: (r: HtmlLabelRegistry) => void }) => {
  const { gl, camera, size, events } = useThree();
  const [registry] = useState(() => new HtmlLabelRegistry());
  const [container] = useState(() => {
    const el = document.createElement('div');
    el.style.cssText = 'position:absolute;top:0;left:0;';
    return el;
  });
  const group = useRef<THREE.Group>(null);
  const root = useRef<ReactDOM.Root | null>(null);
  const sig = useRef<number[]>([]);
  registry.camera = camera;
  registry.width = size.width;
  registry.height = size.height;
  registryRef?.(registry);
  const target = (events.connected as HTMLElement | undefined) || (gl.domElement.parentNode as HTMLElement | null);

  useLayoutEffect(() => {
    const r = (root.current = ReactDOM.createRoot(container));
    target?.appendChild(container);
    return () => {
      if (target && container.parentNode === target) target.removeChild(container);
      r.unmount();
      root.current = null;
    };
  }, [target, container]);

  useLayoutEffect(() => {
    if (group.current) {
      group.current.updateWorldMatrix(true, false);
      registry.matrix.copy(group.current.matrixWorld);
    }
    root.current?.render(<RegistryContext.Provider value={registry}>{children}</RegistryContext.Provider>);
  });

  useFrame(() => {
    camera.updateMatrixWorld();
    if (group.current) {
      group.current.updateWorldMatrix(true, false);
      registry.matrix.copy(group.current.matrixWorld);
    }
    if (signatureOf(camera, size.width, size.height, registry.matrix, sig.current)) registry.placeAll();
  });

  return <group ref={group} />;
};

/**
 * One label in a `PlanHtmlLayer`, with drei `Html`'s props for the non-transform
 * case (position, center, style, className, wrapperClass).
 */
export const HtmlLabel = ({
  position,
  center,
  style,
  className,
  wrapperClass,
  children,
}: {
  position: [number, number, number];
  center?: boolean;
  style?: CSSProperties;
  className?: string;
  wrapperClass?: string;
  children?: ReactNode;
}) => {
  const registry = useContext(RegistryContext);
  const outer = useRef<HTMLDivElement>(null);
  const slot = useRef<Slot | null>(null);
  const [x, y, z] = position;

  useLayoutEffect(() => {
    if (!registry || !outer.current) return;
    const s: Slot = { el: outer.current, x, y, z, sx: NaN, sy: NaN, visible: true };
    slot.current = s;
    registry.slots.add(s);
    return () => {
      registry.slots.delete(s);
      slot.current = null;
    };
    // The slot lives as long as the element; the position effect below moves it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registry]);

  useLayoutEffect(() => {
    const s = slot.current;
    if (!registry || !s) return;
    s.x = x;
    s.y = y;
    s.z = z;
    registry.place(s);
  }, [registry, x, y, z]);

  const inner: CSSProperties = {
    position: 'absolute',
    transform: center ? 'translate3d(-50%,-50%,0)' : 'none',
    ...style,
  };
  return (
    <div ref={outer} className={wrapperClass} style={{ position: 'absolute', top: 0, left: 0, transformOrigin: '0 0' }}>
      <div style={inner} className={className}>
        {children}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------- label sink

/** One label a component in the R3F tree hands to the sink. */
interface SinkEntry {
  position: [number, number, number];
  center?: boolean;
  style?: CSSProperties;
  className?: string;
  wrapperClass?: string;
  children?: ReactNode;
}

/** Labels registered from the R3F tree, drawn by one layer; listeners hear once per microtask. */
class LabelSink {
  readonly entries = new Map<string, SinkEntry>();
  private readonly listeners = new Set<() => void>();
  private queued = false;
  set(key: string, e: SinkEntry): void {
    this.entries.set(key, e);
    this.changed();
  }
  delete(key: string): void {
    if (this.entries.delete(key)) this.changed();
  }
  subscribe(l: () => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  private changed(): void {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      for (const l of this.listeners) l();
    });
  }
}

const SinkContext = createContext(null as LabelSink | null);

/**
 * A label layer for labels made deep inside R3F components (the link
 * markers: a marker's label follows its own drag state, so the label cannot be
 * built apart from the marker). Put it where the labels' frame is (positions
 * are in this component's frame); every {@link SinkLabel} below it is drawn by
 * its one layer, with the DOM a drei `Html` gave it.
 */
export const PlanHtmlSink = ({ children }: { children?: ReactNode }) => {
  const [sink] = useState(() => new LabelSink());
  const [, bump] = useState(0);
  useLayoutEffect(() => sink.subscribe(() => bump((n) => n + 1)), [sink]);
  return (
    <SinkContext.Provider value={sink}>
      {children}
      <PlanHtmlLayer>
        {[...sink.entries].map(([k, e]) => (
          <HtmlLabel key={k} position={e.position} center={e.center} style={e.style} className={e.className} wrapperClass={e.wrapperClass}>
            {e.children}
          </HtmlLabel>
        ))}
      </PlanHtmlLayer>
    </SinkContext.Provider>
  );
};

/**
 * A label for the nearest {@link PlanHtmlSink} (drei `Html` props, non-transform
 * case). Renders nothing in the R3F tree; the sink's layer draws it.
 */
export const SinkLabel = (props: SinkEntry) => {
  const sink = useContext(SinkContext);
  const id = useId();
  useLayoutEffect(() => {
    sink?.set(id, props);
  });
  useLayoutEffect(() => () => sink?.delete(id), [sink, id]);
  return null;
};
