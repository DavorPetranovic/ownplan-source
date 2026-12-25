/**
 * Load normalisation of the v104 site plan content (gap G38): site marks,
 * site walls and the plan's site levels switch.
 */
import { SITE_MARK_KINDS, SITE_WALL_KINDS, type SceneModel, type SiteMarkAnno, type SiteMarkKind } from '../types';

/** How many points each site mark needs at least (v104). */
const SITE_MARK_MIN_POINTS: Record<SiteMarkKind, number> = { gradient: 2, pit: 1, downpipe: 1, pipe: 2, grid: 2 };

/**
 * v104: a site mark with an unknown kind or too few finite points is dropped;
 * bad optional fields are dropped from the rest. A wall's unknown `siteKind`
 * is dropped. `View.siteLevels` survives only as `true` on a plan view.
 * Idempotent.
 */
export const normalizeSiteContent = (m: SceneModel): void => {
  const isPt = (p: unknown): boolean => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
  for (const [id, raw] of Object.entries(m.annotations ?? {})) {
    if (!raw || raw.kind !== 'siteMark') continue;
    const a = raw as SiteMarkAnno;
    const min = (SITE_MARK_KINDS as readonly string[]).includes(a.mark) ? SITE_MARK_MIN_POINTS[a.mark] : 0;
    if (!min || !Array.isArray(a.points) || a.points.length < min || !a.points.every(isPt)) {
      delete m.annotations[id];
      continue;
    }
    a.points = a.points.map((p) => [p[0], p[1]]);
    if (a.label !== undefined && typeof a.label !== 'string') delete a.label;
    if (a.size !== undefined && !(Number.isFinite(a.size) && a.size > 0)) delete a.size;
    if (a.grade !== undefined && !(Number.isFinite(a.grade) && a.grade > 0)) delete a.grade;
    if (a.levels !== undefined) {
      const ok = Array.isArray(a.levels) && a.levels.length === 2 && a.levels.every((v) => v === null || Number.isFinite(v));
      if (!ok) delete a.levels;
    }
    if (a.levelId !== undefined && !m.levels[a.levelId]) delete a.levelId;
  }
  for (const w of Object.values(m.walls ?? {}))
    if (w && w.siteKind !== undefined && !(SITE_WALL_KINDS as readonly string[]).includes(w.siteKind)) delete w.siteKind;
  for (const v of Object.values(m.views ?? {}))
    if (v && v.siteLevels !== undefined && !(v.kind === 'plan' && v.siteLevels === true)) delete v.siteLevels;
};
