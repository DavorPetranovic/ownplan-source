/**
 * Connection rows of stair builder 'basic', in the stair editor's panel
 * (`BasicBuildRows.tsx`), shown while Concrete is on: how the concrete flight
 * meets the floor at the foot ("Foot joint") and the slab at the top ("Top
 * joint"), each a select followed by the sizes of the picked type.
 * The default types ("On floor", "To edge") have no sizes. "Taper to slab" takes
 * the slab's thickness and drop; its length follows them.
 *
 * A size the body would draw at another value (a set-down or a slab drop over
 * its limit, a slab piece shorter or thinner than its minimum) is not taken, as
 * in the stair editor, so the card never shows a size the stair does not have.
 * Sizes of a type that is not picked stay stored and come back with the type.
 */
import {
  BASIC_BOTTOM_TYPES,
  BASIC_CONNECTION_LABELS,
  BASIC_TOP_TYPES,
  basicStairEndLimits,
  type BasicBottomType,
  type BasicStairParams,
  type BasicTopType,
  type StairParams,
  type StairSite,
} from '@core/index';
import { Num } from '../panels/PropNum';

const TOL = 1e-6;

/**
 * Whether a size with an upper limit is taken: 0 or more, and no larger than
 * the body draws. A stored size already over the limit (a file wrote it, or the
 * flight changed since) may still come down step by step.
 */
const fits = (v: number | null, limit: number, stored: number): v is number =>
  v !== null && v >= 0 && (v <= limit + TOL || v < stored);

/** The same for a size with a lower limit: a stored size under it may still come up. */
const reaches = (v: number | null, min: number, stored: number): v is number =>
  v !== null && v > 0 && (v >= min - TOL || v > stored);

const TypeRow = <T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
}) => (
  <label className="settings-field">
    <span>{label}</span>
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => (
        <option key={o} value={o}>
          {BASIC_CONNECTION_LABELS[o as BasicBottomType | BasicTopType]}
        </option>
      ))}
    </select>
  </label>
);

export const BasicConnectionRows = ({
  p,
  site,
  onChange,
}: {
  p: BasicStairParams;
  site: StairSite;
  onChange: (patch: StairParams) => void;
}) => {
  // null = a flight with no body: only the builder's own ranges apply.
  const lim = basicStairEndLimits(p, site) ?? {
    bottomDrop: Infinity,
    topDrop: Infinity,
    topLengthMin: 0,
    topThicknessMin: 0,
  };
  return (
    <>
      <TypeRow<BasicBottomType>
        label="Foot joint"
        value={p.bottomType}
        options={BASIC_BOTTOM_TYPES}
        onChange={(v) => onChange({ bottomType: v })}
      />
      {p.bottomType === 'recess' && (
        <Num
          label="Set-down depth"
          value={p.bottomDrop}
          step={5}
          title="Foot of the concrete below the floor level"
          onChange={(v) => fits(v, lim.bottomDrop, p.bottomDrop) && onChange({ bottomDrop: v })}
        />
      )}
      <TypeRow<BasicTopType>
        label="Top joint"
        value={p.topType}
        options={BASIC_TOP_TYPES}
        onChange={(v) => onChange({ topType: v })}
      />
      {(p.topType === 'slab' || p.topType === 'taper') && (
        <>
          {p.topType === 'slab' && (
            <Num
              label="Slab length"
              value={p.topLength}
              step={10}
              title="Slab piece past the top riser"
              onChange={(v) => reaches(v, lim.topLengthMin, p.topLength) && onChange({ topLength: v })}
            />
          )}
          <Num
            label="Slab thickness"
            value={p.topThickness}
            step={10}
            title={
              p.topType === 'taper'
                ? 'Slab the waist runs into: the stair ends where its soffit meets the slab soffit'
                : undefined
            }
            onChange={(v) => reaches(v, lim.topThicknessMin, p.topThickness) && onChange({ topThickness: v })}
          />
          <Num
            label="Slab drop"
            value={p.topDrop}
            step={5}
            title="Slab top below the arrival level"
            onChange={(v) => fits(v, lim.topDrop, p.topDrop) && onChange({ topDrop: v })}
          />
        </>
      )}
    </>
  );
};
