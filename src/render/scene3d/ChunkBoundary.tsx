/**
 * Round a part of the 3D view that loads on demand: a chunk that cannot load
 * (a stale tab after a deploy) leaves `fallback` in its place, never a broken
 * 3D view.
 */
import { Component, type ReactNode } from 'react';

export class ChunkBoundary extends Component<{ what: string; fallback?: ReactNode; onFail?: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  componentDidCatch(error: unknown): void {
    console.warn(`${this.props.what} could not load; drawing without it.`, error);
    this.props.onFail?.();
  }
  render(): ReactNode {
    return this.state.failed ? this.props.fallback ?? null : this.props.children;
  }
}
