/**
 * How a 'basic' flight is built, as rows of the stair editor's panel
 * (`StairEditorView.tsx`): each part with its switch in front of its size
 * (Tread plate, Riser plate, Concrete waist), the nosing, and, while the
 * concrete is on, its joints at the foot and the top (`BasicConnectionRows`).
 * A part switched off keeps its size, greyed, and gets it back when it comes on.
 *
 * A plate size the body would draw smaller (a tread over 0.8 of the riser
 * height, a riser plate or a nosing over half the going) is not taken, so the
 * panel never shows a size the stair does not have. A stored size already over
 * its limit (a file wrote it, or the going or the storey changed since) may
 * still come down step by step.
 */
import { basicStairLimits, type BasicStairParams, type StairParams, type StairSite } from '@core/index';
import { BasicConnectionRows } from './BasicConnectionRows';
import { NumberInput } from '../NumberInput';

export const fits = (v: number | null, zeroOk: boolean, limit: number, stored: number): v is number =>
  v !== null && (zeroOk ? v >= 0 : v > 0) && (v <= limit + 1e-6 || v < stored);

/** One size row: an optional switch in front of the name, the size after it. */
export const SizeRow = ({
  label,
  name,
  value,
  step,
  on,
  onToggle,
  onChange,
  title,
}: {
  label: string;
  /** The size field's accessible name. */
  name: string;
  value: number;
  step: number;
  /** Absent = no switch (the row is always on). */
  on?: boolean;
  onToggle?: (on: boolean) => void;
  onChange: (v: number | null) => void;
  title?: string;
}) => (
  <div className={on === false ? 'settings-field se-size off' : 'settings-field se-size'} title={title}>
    <span>
      {onToggle ? (
        <label className="se-size-on">
          <input type="checkbox" aria-label={label} checked={on} onChange={(e) => onToggle(e.target.checked)} />
          {label}
        </label>
      ) : (
        label
      )}
    </span>
    <span className="prop-num">
      <NumberInput
        aria-label={name}
        value={Math.round(value * 100) / 100}
        exact={value}
        step={step}
        disabled={on === false}
        onCommit={onChange}
      />
      <span className="prop-num-u">mm</span>
    </span>
  </div>
);

/** The part keys a turned stair shares with the straight flight, and its landing slab. */
export type TurnBuildParams = Pick<
  BasicStairParams,
  'going' | 'risers' | 'treadOn' | 'riserOn' | 'concreteOn' | 'treadThickness' | 'riserThickness' | 'waist'
> & { landingThickness: number; turnType?: string };

/**
 * How a turned stair is built: the same part rows, no nosing or concrete
 * joints, and the landing's concrete thickness while a landing takes the turn.
 */
export const TurnBuildRows = ({ p, site, onChange }: { p: TurnBuildParams; site: StairSite; onChange: (patch: StairParams) => void }) => {
  const lim = basicStairLimits(p, site);
  return (
    <>
      <SizeRow
        label="Tread"
        name="Tread thickness"
        value={p.treadThickness}
        step={5}
        on={p.treadOn}
        onToggle={(on) => onChange({ treadOn: on })}
        title="Tread plate: on or off, and its thickness"
        onChange={(v) => fits(v, false, lim.treadThickness, p.treadThickness) && onChange({ treadThickness: v })}
      />
      <SizeRow
        label="Riser"
        name="Riser thickness"
        value={p.riserThickness}
        step={5}
        on={p.riserOn}
        onToggle={(on) => onChange({ riserOn: on })}
        title="Riser plate: on or off, and its thickness"
        onChange={(v) => fits(v, false, lim.riserThickness, p.riserThickness) && onChange({ riserThickness: v })}
      />
      <SizeRow
        label="Concrete"
        name="Waist"
        value={p.waist}
        step={10}
        on={p.concreteOn}
        onToggle={(on) => onChange({ concreteOn: on })}
        title="Concrete flight: on or off, and its waist (thickness square to the soffit)"
        onChange={(v) => v !== null && v > 0 && onChange({ waist: v })}
      />
      {p.concreteOn && p.turnType !== 'winders' && (
        <SizeRow
          label="Landing"
          name="Landing thickness"
          value={p.landingThickness}
          step={10}
          title="Landing concrete under its tread plate"
          onChange={(v) => v !== null && v > 0 && onChange({ landingThickness: v })}
        />
      )}
    </>
  );
};

export const BasicBuildRows = ({
  p,
  site,
  onChange,
}: {
  p: BasicStairParams;
  site: StairSite;
  onChange: (patch: StairParams) => void;
}) => {
  const lim = basicStairLimits(p, site);
  return (
    <>
      <SizeRow
        label="Tread"
        name="Tread thickness"
        value={p.treadThickness}
        step={5}
        on={p.treadOn}
        onToggle={(on) => onChange({ treadOn: on })}
        title="Tread plate: on or off, and its thickness"
        onChange={(v) => fits(v, false, lim.treadThickness, p.treadThickness) && onChange({ treadThickness: v })}
      />
      {p.treadOn && (
        <SizeRow
          label="Nosing"
          name="Nosing"
          value={p.nosing}
          step={5}
          title="Tread front past the riser face"
          onChange={(v) => fits(v, true, lim.nosing, p.nosing) && onChange({ nosing: v })}
        />
      )}
      <SizeRow
        label="Riser"
        name="Riser thickness"
        value={p.riserThickness}
        step={5}
        on={p.riserOn}
        onToggle={(on) => onChange({ riserOn: on })}
        title="Riser plate: on or off, and its thickness"
        onChange={(v) => fits(v, false, lim.riserThickness, p.riserThickness) && onChange({ riserThickness: v })}
      />
      <SizeRow
        label="Concrete"
        name="Waist"
        value={p.waist}
        step={10}
        on={p.concreteOn}
        onToggle={(on) => onChange({ concreteOn: on })}
        title="Concrete flight: on or off, and its waist (thickness square to the soffit)"
        onChange={(v) => v !== null && v > 0 && onChange({ waist: v })}
      />
      {p.concreteOn && <BasicConnectionRows p={p} site={site} onChange={onChange} />}
    </>
  );
};
