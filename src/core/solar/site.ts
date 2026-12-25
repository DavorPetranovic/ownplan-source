/**
 * The shadow study's project settings (v100, gap G21): where the site is
 * (`DocSettings.site`, default Sydney), which way true north points
 * (`DocSettings.trueNorth`, shared with the sheet north point of gap G20) and
 * the moments a council shadow set shows (21 June at 9 am, 12 noon and 3 pm).
 * Pure: no React, no three.js.
 */
import {
  DEFAULT_SITE_LOCATION,
  type DocSettings,
  type SceneModel,
  type ShadowStudyTime,
  type SiteLocation,
  type View,
} from '../types';
import { normalizeTrueNorth, projectTrueNorth } from '../doc/trueNorth';

/** The council shadow set: the winter solstice in the southern hemisphere. */
export const COUNCIL_SHADOW_DATE = { month: 6, day: 21 } as const;
/** The council shadow set's clock hours: 9 am, 12 noon and 3 pm. */
export const COUNCIL_SHADOW_HOURS: readonly number[] = [9, 12, 15];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** A stored site location, or null when it cannot be read (out of range or not numbers). */
export const normalizeSite = (raw: unknown): SiteLocation | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!finite(r.lat) || !finite(r.lon) || !finite(r.tzOffset)) return null;
  if (Math.abs(r.lat) > 90 || Math.abs(r.lon) > 180 || Math.abs(r.tzOffset) > 14) return null;
  return { lat: r.lat, lon: r.lon, tzOffset: r.tzOffset };
};

/** The project's site location (absent or unreadable = Sydney). */
export const projectSite = (m: Pick<SceneModel, 'docSettings'>): SiteLocation =>
  normalizeSite(m.docSettings?.site) ?? { ...DEFAULT_SITE_LOCATION };

/** A stored shadow time, or null when it cannot be read. */
export const normalizeShadowTime = (raw: unknown): ShadowStudyTime | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const d = r.date as Record<string, unknown> | undefined;
  if (!d || typeof d !== 'object' || !finite(r.hour) || r.hour < 0 || r.hour > 24) return null;
  if (!finite(d.year) || !finite(d.month) || !finite(d.day)) return null;
  const month = Math.round(d.month);
  const day = Math.round(d.day);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { date: { year: Math.round(d.year), month, day }, hour: r.hour };
};

/** v100 load: an unreadable site is dropped; a valid true north is folded into (-180, 180]. */
export const normalizeShadowDocSettings = (d: DocSettings): DocSettings => {
  const out = { ...d };
  if (out.site !== undefined) {
    const s = normalizeSite(out.site);
    if (s) out.site = s;
    else delete out.site;
  }
  if (out.trueNorth !== undefined) {
    const t = normalizeTrueNorth(out.trueNorth);
    if (t === null || t === 0) delete out.trueNorth;
    else out.trueNorth = t;
  }
  return out;
};

/** v100 load: a shadow time is kept only on a plan view, and only when readable. */
export const normalizeShadowViews = (m: SceneModel): void => {
  for (const v of Object.values(m.views ?? {})) {
    if (!v || v.shadowStudy === undefined) continue;
    const t = v.kind === 'plan' ? normalizeShadowTime(v.shadowStudy) : null;
    if (t) v.shadowStudy = t;
    else delete v.shadowStudy;
  }
};

/** Set the project's site location; returns false when nothing changed or it is unreadable. */
export const setSiteLocation = (m: SceneModel, patch: Partial<SiteLocation>): boolean => {
  const next = normalizeSite({ ...projectSite(m), ...patch });
  if (!next) return false;
  const cur = projectSite(m);
  if (next.lat === cur.lat && next.lon === cur.lon && next.tzOffset === cur.tzOffset && m.docSettings?.site) return false;
  m.docSettings = { ...m.docSettings, site: next };
  return true;
};

/** Set true north in degrees clockwise from plan up; 0 or null clears it. */
export const setSiteTrueNorth = (m: SceneModel, deg: number | null): boolean => {
  const t = deg === null ? 0 : normalizeTrueNorth(deg);
  if (t === null || t === projectTrueNorth(m)) return false;
  m.docSettings = { ...m.docSettings };
  if (t === 0) delete m.docSettings.trueNorth;
  else m.docSettings.trueNorth = t;
  return true;
};

/** A clock hour as a council label: "9 am", "12 noon", "3:30 pm". */
export const shadowHourLabel = (hour: number): string => {
  const h = ((hour % 24) + 24) % 24;
  let whole = Math.floor(h);
  let min = Math.round((h - whole) * 60);
  if (min === 60) {
    whole = (whole + 1) % 24;
    min = 0;
  }
  if (whole === 12 && min === 0) return '12 noon';
  if (whole === 0 && min === 0) return '12 midnight';
  const suffix = whole < 12 ? 'am' : 'pm';
  const h12 = whole % 12 === 0 ? 12 : whole % 12;
  return min === 0 ? `${h12} ${suffix}` : `${h12}:${String(min).padStart(2, '0')} ${suffix}`;
};

/** The time label of a shadow diagram: "21 June 9 am". */
export const shadowTimeLabel = (t: ShadowStudyTime): string =>
  `${t.date.day} ${MONTHS[t.date.month - 1] ?? ''} ${shadowHourLabel(t.hour)}`.replace(/\s+/g, ' ');

/** The shadow time a view draws, or null (not a plan view, or no shadow study). */
export const viewShadowTime = (v: View | null | undefined): ShadowStudyTime | null =>
  v && v.kind === 'plan' && v.shadowStudy ? normalizeShadowTime(v.shadowStudy) : null;

/** The council set's three moments for a year. */
export const councilShadowTimes = (year: number): ShadowStudyTime[] =>
  COUNCIL_SHADOW_HOURS.map((hour) => ({ date: { year, month: COUNCIL_SHADOW_DATE.month, day: COUNCIL_SHADOW_DATE.day }, hour }));
