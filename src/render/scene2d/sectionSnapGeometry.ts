/**
 * What a section or elevation tile draws, kept for its annotation tools (v86):
 * `SectionView2D` publishes the drawn lines and storey datums per tile, and
 * `SectionAnnoToolOverlay` snaps the cursor to them (`snapSectionPoint`).
 * A plain module map: the overlay reads it on pointer moves and never needs
 * to re-render when it changes.
 */
import type { SectionSnapGeometry } from '@core/index';

const byTile = new Map<string, SectionSnapGeometry>();

const key = (tileId: string | null): string => tileId ?? '';

export const setSectionSnapGeometry = (tileId: string | null, geo: SectionSnapGeometry | null): void => {
  if (geo) byTile.set(key(tileId), geo);
  else byTile.delete(key(tileId));
};

export const sectionSnapGeometry = (tileId: string | null): SectionSnapGeometry => byTile.get(key(tileId)) ?? { segments: [], datums: [] };
