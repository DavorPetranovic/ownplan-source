import type { Quality3D } from '@state/realLight';

/** The motion pass never runs in a sheet picture or a hidden warm-up canvas. */
export const previewMode = (live: boolean, automatic: boolean, profile: Quality3D) =>
  !live ? 'full' : automatic ? 'adaptive' : profile === 'laptop' ? 'laptop' : 'full';

export type PreviewMode = ReturnType<typeof previewMode>;

// Each step resizes the moving targets. Keep the full-size targets intact.
const STEPS = [0.42, 0.55, 0.68, 0.82];

/** One controller per live canvas. Retain the learned scale across gestures. */
export class AdaptiveScale {
  private readonly ceiling: number;
  private level: number;
  private frames = 0;
  private slow = 0;
  private stalled = 0;
  private fast = 0;
  private headroom = 0;

  constructor(profile: Quality3D) {
    this.ceiling = profile === 'high' ? STEPS.length - 1 : 1;
    this.level = this.ceiling;
  }

  get scale(): number {
    return STEPS[this.level];
  }

  rest(): void {
    this.frames = this.slow = this.stalled = this.fast = this.headroom = 0;
  }

  /** Time until the next animation frame. Give a 60 Hz display a little slack.
   * Drop quickly below 30 fps. A single shader compile cannot trigger a change.
   * Recovery requires six good windows to avoid resizing on alternating frames.
   */
  sample(ms: number): void {
    if (!(ms > 0 && ms < 250)) return;
    this.frames++;
    if (ms > 33) this.stalled++;
    if (ms > 20) this.slow++;
    if (ms <= 17.5) this.fast++;
    if (this.stalled >= 3 || this.slow >= 5) {
      this.level = Math.max(0, this.level - 1);
      this.rest();
    } else if (this.frames === 8) {
      const good = this.fast >= 7 ? this.headroom + 1 : 0;
      this.rest();
      if (good >= 6) this.level = Math.min(this.ceiling, this.level + 1);
      else this.headroom = good;
    }
  }
}
