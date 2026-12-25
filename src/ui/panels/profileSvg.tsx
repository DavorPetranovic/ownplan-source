/**
 * Drawing a section profile in the UI (v82): the small list thumbnail shared by
 * the Profiles window and the profile picker. The profile frame is y up; SVG is
 * y down, so every point is flipped on the way out.
 */
import { ringsBounds, sectionProfileRings, type SectionProfile, type SectionRings } from '@core/index';

/** One SVG path for the rings (outer plus holes; draw with fill-rule evenodd). */
export const ringsPath = (r: SectionRings): string =>
  [r.outer, ...r.holes]
    .map((ring) => ring.map(([x, y], i) => `${i ? 'L' : 'M'}${round(x)} ${round(-y)}`).join('') + 'Z')
    .join('');

const round = (v: number): number => Math.round(v * 100) / 100;

/** The viewBox that frames the rings with `pad` (a fraction of the larger side) around them. */
export const ringsViewBox = (r: SectionRings, pad: number): { x: number; y: number; w: number; h: number } => {
  const b = ringsBounds(r);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  const p = Math.max(w, h) * pad;
  // SVG y runs down: the top of the frame is the profile's maxY.
  return { x: b.minX - p, y: -b.maxY - p, w: w + 2 * p, h: h + 2 * p };
};

/** A small outline of the profile, scaled to fit a square; nothing for a profile that cannot be drawn. */
export const ProfileThumb = ({
  profile,
  size = 22,
}: {
  profile: Pick<SectionProfile, 'shape' | 'dims' | 'outer' | 'holes'>;
  size?: number;
}) => {
  const rings = sectionProfileRings(profile);
  if (!rings) return <span className="sp-thumb" style={{ width: size, height: size }} />;
  const vb = ringsViewBox(rings, 0.08);
  // Square box: the shorter side is centred, so a slim profile stays slim.
  const side = Math.max(vb.w, vb.h);
  const x = vb.x - (side - vb.w) / 2;
  const y = vb.y - (side - vb.h) / 2;
  return (
    <svg className="sp-thumb" width={size} height={size} viewBox={`${x} ${y} ${side} ${side}`} aria-hidden>
      <path d={ringsPath(rings)} fillRule="evenodd" />
    </svg>
  );
};
