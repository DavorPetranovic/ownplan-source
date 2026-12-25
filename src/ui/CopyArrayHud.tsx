/**
 * Post-copy array HUD (SketchUp `*n` / `/n`). A small top-centre pill that appears
 * the instant a single Move/Rotate "+ Copy" commits (see {@link CopyArrayState}):
 *  - **Hint phase** — a faint, auto-fading pill inviting `×n` / `/n`.
 *  - **Input phase** — once the user presses `*` (or `x`) / `/`, it shows the mode +
 *    typed count; a live ghost array previews on the plan ({@link CopyArrayOverlay}).
 *
 * Clash-avoidance is all here (nothing sprinkled across the store):
 *  - Keys are handled on the **capture** phase so we intercept `*` `/` digits Enter
 *    Esc *before* the app's global Escape/shortcut handlers, and only `stopPropagation`
 *    on keys we actually consume — everything else passes straight through.
 *  - The handler bails while a text field is focused, so `*` `/` type normally there.
 *  - It only listens while armed (the brief post-copy window), so the keys are free
 *    the rest of the time.
 *
 * What breaks the listener (disarm) vs. what leaves it live:
 *  - DISARM on: apply's own Esc, a **primary** (left) pointer-down outside the pill
 *    (the user began a new selection/placement), or any command becoming active.
 *  - STAYS LIVE through: the hint's fade-out (purely visual — the array is still
 *    adjustable, we just stop showing the invitation), and all plan-space navigation
 *    — middle-button pan, right-button, and wheel-zoom (see MOUSE_BUTTONS_2D in
 *    Viewport2D: middle = PAN). Panning to see the array must never cancel it.
 */
import { useEffect, useState } from 'react';
import { useStore } from '@state/store';
import { copyArrayCount } from '@state/slices/copyArray';

/** True while a transient command owns the keyboard (mirrors useCommandShortcuts). */
const commandActiveSelector = (s: ReturnType<typeof useStore.getState>): boolean =>
  Boolean(
    s.move || s.rotate || s.mirror || s.draw || s.measure || s.crop || s.setOrigin ||
      s.rotateRef || s.contour || s.spot || s.split || s.pushpull || s.moveDim ||
      s.reassign || s.jog || s.annoDim || s.textTool,
  );

export const CopyArrayHud = () => {
  const copyArray = useStore((s) => s.copyArray);
  const commandActive = useStore(commandActiveSelector);
  const beginCopyArray = useStore((s) => s.beginCopyArray);
  const setCopyArrayValue = useStore((s) => s.setCopyArrayValue);
  const applyCopyArray = useStore((s) => s.applyCopyArray);
  const cancelCopyArray = useStore((s) => s.cancelCopyArray);

  const armed = copyArray !== null;
  const input = copyArray?.input ?? null;

  // The hint pill fades after a few seconds. That fade is *visual only* — it hides
  // the invitation but leaves the listener armed so the user can still type `×n`/`/n`
  // (e.g. after panning to look at the copy). Reset it whenever a fresh copy arms.
  const [hintFaded, setHintFaded] = useState(false);
  useEffect(() => {
    if (!armed) setHintFaded(false);
  }, [armed]);

  // Disarm if a command becomes active while armed (backup to the pointer-down disarm).
  useEffect(() => {
    if (armed && commandActive) cancelCopyArray();
  }, [armed, commandActive, cancelCopyArray]);

  // Keyboard — capture phase so we beat the app's Escape/shortcut handlers.
  useEffect(() => {
    if (!armed) return;
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        (el as HTMLElement | null)?.isContentEditable
      )
        return; // typing in a field — let * / digits through
      const ca = useStore.getState().copyArray;
      if (!ca) return;
      const consume = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      // `*` or `x` → external array; `/` → internal array (works to start, or to
      // switch mode mid-count).
      if (e.key === '*' || e.key === 'x' || e.key === 'X') return (consume(), beginCopyArray('*'));
      if (e.key === '/') return (consume(), beginCopyArray('/'));
      if (e.key === 'Escape') return (consume(), cancelCopyArray());
      if (!ca.input) return; // hint phase: ignore everything else (let it pass)
      // After an array is committed, a fresh digit restarts the count (the slice
      // reverts the previous array first); otherwise it appends.
      if (e.key >= '0' && e.key <= '9')
        return (consume(), setCopyArrayValue((ca.committed ? '' : ca.input.value) + e.key));
      if (e.key === 'Backspace')
        return (consume(), setCopyArrayValue(ca.committed ? '' : ca.input.value.slice(0, -1)));
      if (e.key === 'Enter') return (consume(), applyCopyArray());
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [armed, beginCopyArray, setCopyArrayValue, applyCopyArray, cancelCopyArray]);

  // A *primary* (left) pointer-down outside the pill means the user began a new
  // selection/placement — disarm. Middle-button pan, right-button, and any other
  // non-primary press are plan-space navigation and must leave the array live so the
  // user can pan/zoom to inspect it before arraying.
  useEffect(() => {
    if (!armed) return;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return; // navigation (pan/right) — keep armed
      const t = e.target;
      if (t instanceof Element && t.closest('.array-hud')) return; // clicking the pill itself
      cancelCopyArray();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [armed, cancelCopyArray]);

  if (!copyArray) return null;

  // Hint phase: faint auto-fading pill. When its fade animation ends we only *hide*
  // it — the listener stays armed (the user can still type `×n`/`/n`; only a genuine
  // new action disarms it). Render nothing once faded, but keep the component mounted
  // so the key/pointer listeners above remain live.
  if (!input) {
    if (hintFaded) return null;
    return (
      <div className="array-hud array-hud-hint" onAnimationEnd={() => setHintFaded(true)}>
        Type <b>×n</b> or <b>/n</b> to array this copy
      </div>
    );
  }

  const n = copyArrayCount(input.value);
  const sym = input.mode === '*' ? '×' : '÷';
  const committed = copyArray.committed ?? false;
  return (
    <div className="array-hud array-hud-input">
      <span className="array-hud-count">
        {sym} {input.value || '_'}
      </span>
      <span className="array-hud-tip">
        {committed
          ? `${n} copies placed · retype to change · Esc`
          : `${input.mode === '*' ? 'array' : 'divide'} · ${n >= 2 ? `${n} copies` : 'type a count'} · Enter · Esc`}
      </span>
    </div>
  );
};
