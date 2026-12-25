/**
 * Parameter panel of stair builder 'basic' (the straight flight): the rows of a
 * Properties card, registered in `ui/stairs/panels.ts`. The flight only: Going,
 * Risers (with Auto), the riser height read-out and Width. How the stair is
 * built (the parts, their sizes, the concrete joints) is set in the stair
 * editor's panel (`BasicBuildRows.tsx`), not here.
 * It serves a placed stair and the armed Stair tool alike: it reads the params
 * it is given and reports a patch; the caller's sink (`updateStairParams` or
 * the tool's values) runs the builder's gate, so a refused edit changes nothing.
 */
import { basicAutoRisers, basicStairBuilder, type StairParams, type StairSite } from '@core/index';
import { Num } from '../panels/PropNum';
import { NumberInput } from '../NumberInput';

/** Riser height (mm) with no storey to measure against: the builder's own default. */
const DEFAULT_RISER_MM = 175;

/**
 * The riser count a flight has on its site: an automatic one follows the height
 * and the going (a placed stair stores it on every edit; the tool's seed is
 * counted here), and the riser height and 2R+G that come of it.
 */
export const basicFlightNumbers = (
  p: { risers: number; risersAuto: boolean; going: number },
  site: StairSite | undefined,
): { risers: number; riserHeight: number; twoRPlusG: number } => {
  const rise = site?.storeyRise ?? null;
  const risers = (p.risersAuto && basicAutoRisers(rise, p.going)) || p.risers;
  const riserHeight = (rise ?? risers * DEFAULT_RISER_MM) / risers;
  return { risers, riserHeight, twoRPlusG: 2 * riserHeight + p.going };
};

export const BasicStairPanel = ({
  params,
  onChange,
  site,
}: {
  params: StairParams;
  onChange: (patch: StairParams) => void;
  site?: StairSite;
}) => {
  const p = basicStairBuilder.parse(params);
  if (!p) return null;
  return <StraightFlightRows p={p} site={site} onChange={onChange} />;
};

/** Going, Risers (with Auto), the riser height read-out and Width: the rows of every straight flight ('basic', 'stringer'). */
export const StraightFlightRows = ({
  p,
  site,
  onChange,
  heightOf,
}: {
  p: { going: number; risers: number; risersAuto: boolean; width: number };
  site?: StairSite;
  onChange: (patch: StairParams) => void;
  /** The riser height of a flight whose risers are not all alike; null = all alike. */
  heightOf?: (risers: number) => number | null;
}) => {
  const { risers, riserHeight } = basicFlightNumbers(p, site);
  const rh = heightOf?.(risers) ?? riserHeight;
  const twoRPlusG = 2 * rh + p.going;
  return (
    <>
      <Num
        label="Going"
        value={p.going}
        step={5}
        title="Tread depth, riser face to riser face"
        onChange={(v) => v !== null && v > 0 && onChange({ going: v })}
      />
      <div className="settings-field" title="Risers: counted from the height and the going while Auto is on; a count typed here is kept">
        <span>Risers</span>
        <span className="prop-num">
          <NumberInput
            aria-label="Risers"
            style={{ paddingRight: 4 }}
            value={risers}
            step={1}
            min={2}
            onCommit={(v) => v >= 2 && onChange({ risers: Math.round(v), risersAuto: false })}
          />
          <label className="prop-inline-check" title="Count the risers from the height and the going">
            <input
              type="checkbox"
              aria-label="Auto risers"
              checked={p.risersAuto}
              onChange={(e) => onChange({ risersAuto: e.target.checked })}
            />
            Auto
          </label>
        </span>
      </div>
      <div className="kv" title="Riser height, and two risers plus one going (mm)">
        <span>Riser height</span>
        <span>{rh > 0 ? `${Math.round(rh * 10) / 10} · 2R+G ${Math.round(twoRPlusG)}` : '-'}</span>
      </div>
      <Num label="Width" value={p.width} step={50} onChange={(v) => v !== null && v > 0 && onChange({ width: v })} />
    </>
  );
};
