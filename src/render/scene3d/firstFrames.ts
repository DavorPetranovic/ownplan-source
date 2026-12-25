/**
 * What a canvas shows while programs of its picture are still being compiled
 * (`programGate.ts`). No React.
 *
 * Until the first picture that lacks nothing, the model in plain daylight
 * (`earlyPicture.ts`), which turns with the mouse; in a style without
 * realistic light the scene without the effects. Realistic light that is
 * switched on again leaves the screen as it is for that moment. After it, a frame that
 * lacks something is kept off the screen while the view rests, and drawn
 * without it while the view turns. A new frame is asked for once the programs
 * are there, and nothing runs on after that.
 */
import type * as THREE from 'three';
import { useSunLight } from '@state/sunLight';
import { EarlyPicture } from './earlyPicture';
import type { ProgramGate } from './programGate';
import { setPreparing, setPrograms, setSeen } from '@state/preparing';

/** One frame's picture: everything drawn, ending on the screen. */
export interface Picture {
  scene: THREE.Scene;
  camera: THREE.Camera;
  /** What the scene itself is drawn into: its programs are made for that. */
  target: THREE.WebGLRenderTarget | null;
  /** Its light stands: 'none' = not there yet, 'part' = there, not yet complete. */
  light: 'none' | 'part' | 'whole';
  /** The style has realistic light. */
  daylight: boolean;
  draw: () => void;
}

const viewKey = ({ matrixWorld, projectionMatrix }: THREE.Camera, gl: THREE.WebGLRenderer): string =>
  [...matrixWorld.elements, ...projectionMatrix.elements, gl.domElement.width, gl.domElement.height].join();

export class FirstFrames {
  /** The view the screen shows with nothing left out. */
  private shown = '';
  /** A picture that lacked nothing has been on the screen. */
  private once = false;
  private early: EarlyPicture | null = null;
  private callOff: (() => void) | null = null;
  /** The view whose programs were last asked for. */
  private asked = '';
  /** The view of the first frame. */
  private from = '';

  constructor(
    private readonly gl: THREE.WebGLRenderer,
    private readonly gate: ProgramGate,
    private readonly invalidate: () => void,
  ) {
    setPreparing(gl, true);
    gate.onCount = (ready, all) => setPrograms(gl, ready, all);
    gate.framesBegin();
  }

  draw({ scene, camera, target, light, daylight, draw }: Picture): void {
    const { gate } = this;
    const key = viewKey(camera, this.gl);
    this.from ||= key;
    const early = (): void => {
      if (!daylight) this.drawPlain(scene, camera);
      // Switched on again: what the screen shows stays for the few frames it takes.
      else if (!gate.lit || (gate.busy && key !== this.from)) this.drawEarly(scene, camera);
    };
    // While the view turns only the early picture is drawn. A frame from the same place comes of a change in
    // the scene: what is new there is asked for at once, next to what is under way.
    if (!this.once && (light === 'none' || (this.asked !== '' && this.asked !== key && gate.busy))) {
      early();
      if (light !== 'none') this.later();
      return;
    }
    const lacking = light !== 'whole' || gate.owed.size > 0;
    // Someone waits for a complete frame to change the scene (plants in place of their bodies): that one is not shown, the next is.
    const before = gate.awaited;
    gate.run(draw, { hold: !this.once || key === this.shown, lacking: lacking || before });
    const complete = !lacking && gate.left === (before ? 1 : 0);
    gate.frameDrawn(complete);
    const whole = complete && !before;
    if (whole) {
      this.shown = key;
      gate.lit ||= daylight;
      if (!this.once) this.settle(scene, camera, target);
      return;
    }
    if (!this.once) {
      this.asked = key;
      early();
    } else if (key !== this.shown) this.shown = '';
    this.later();
  }

  /** The scene as it is drawn without effects, on the canvas's own background. */
  private drawPlain(scene: THREE.Scene, camera: THREE.Camera): void {
    const { gl } = this;
    const { autoClear } = gl;
    gl.autoClear = true;
    gl.setRenderTarget(null);
    gl.render(scene, camera);
    gl.autoClear = autoClear;
  }

  private drawEarly(scene: THREE.Scene, camera: THREE.Camera): void {
    this.early ??= new EarlyPicture();
    this.early.draw(this.gl, scene, camera, useSunLight.getState());
  }

  dispose(): void {
    this.callOff?.();
    this.early?.dispose();
    this.gate.framesEnd();
    this.gate.onCount = null;
    setPreparing(this.gl, false);
  }

  private settle(scene: THREE.Scene, camera: THREE.Camera, target: THREE.WebGLRenderTarget | null): void {
    this.once = true;
    this.early?.dispose();
    this.early = null;
    setSeen(this.gl);
    setPreparing(this.gl, false);
    // What stands outside this view, so that it is ready when the view turns there.
    this.gate.askFor(scene, camera, target);
  }

  private later(): void {
    this.callOff?.();
    this.callOff = this.gate.whenReady(() => {
      this.callOff = null;
      this.invalidate();
    });
  }
}
