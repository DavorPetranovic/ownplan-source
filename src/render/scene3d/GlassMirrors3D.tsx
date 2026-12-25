/**
 * Mirrors in glass and still water, mounted once per 3D canvas.
 *
 * Part of realistic light: while that is off, or the view paints faces in another way than by material, nothing mounts and the
 * canvas draws as before. The quality of this browser sets how many planes mirror. The drawing code (`mirrorStage.ts`) loads on first use.
 */
import { Component, Suspense, lazy, type ReactNode } from 'react';
import { useQuality3d } from '@state/realLight';
import { useLight3d } from './Light3D';
import { useStyle3d } from '../useStyle3d';

const GlassMirrorStage3D = lazy(() => import('./GlassMirrorStage3D'));

/** A failed chunk load (a stale tab after a deploy) leaves plain glass, never the 3D view broken. */
class MirrorsBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  componentDidCatch(error: unknown): void {
    console.warn('Mirrors could not load; drawing plain glass.', error);
  }
  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

export const GlassMirrors3D = () => {
  const { on } = useLight3d();
  const quality = useQuality3d();
  const { faceStyle } = useStyle3d();
  if (!on || faceStyle !== 'by-material') return null;
  return (
    <MirrorsBoundary>
      <Suspense fallback={null}>
        <GlassMirrorStage3D quality={quality} />
      </Suspense>
    </MirrorsBoundary>
  );
};
