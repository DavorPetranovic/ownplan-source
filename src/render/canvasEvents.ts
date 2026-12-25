/**
 * Where a pointer event is on a tile's canvas.
 *
 * The canvas hears events on its container, which also holds the HTML labels
 * and value boxes drawn over the drawing. React Three Fiber reads `offsetX/Y`,
 * which count from the element under the pointer: over a label they are a few
 * pixels, so the pointer read as the tile's top-left corner. A label that
 * follows the cursor (the Measure distance) then jumped there and back on every
 * move. Off the canvas element itself, count from the container.
 */
import { events as createPointerEvents, type RootState } from '@react-three/fiber';

type CanvasManager = ReturnType<typeof createPointerEvents>;

/** The event's place on the canvas (px from its top-left corner). `container` is the element the canvas listens on. */
export const canvasOffset = (
  e: Pick<MouseEvent, 'offsetX' | 'offsetY' | 'clientX' | 'clientY' | 'target' | 'currentTarget'>,
  container: EventTarget | null | undefined = e.currentTarget,
): [number, number] => {
  if (e.target instanceof HTMLCanvasElement || !(container instanceof Element)) return [e.offsetX, e.offsetY];
  const r = container.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
};

/** The canvas's event manager, with the pointer read by {@link canvasOffset}. */
export const canvasEvents = (store: Parameters<typeof createPointerEvents>[0]): CanvasManager => ({
  ...createPointerEvents(store),
  compute: (event: MouseEvent, state: RootState) => {
    const [x, y] = canvasOffset(event, state.events.connected as EventTarget | undefined);
    state.pointer.set((x / state.size.width) * 2 - 1, -(y / state.size.height) * 2 + 1);
    state.raycaster.setFromCamera(state.pointer, state.camera);
  },
});
