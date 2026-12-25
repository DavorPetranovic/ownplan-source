/**
 * Panels of stair builder 'stringer' (open treads on steel stringers).
 *
 * `StringerStairPanel` is the flight, registered in `ui/stairs/panels.ts`: the
 * rows of every straight flight (Going, Risers with Auto, riser height, Width).
 * `StringerBuildRows` is how it is built, in the stair editor's panel as for
 * 'basic': the treads (thickness, nosing, the top one's depth and whether it is
 * flush with the arrival floor), a first riser of its own height, the stringers
 * (how many, their inset, depth, thickness, gap and foot) and what carries the
 * treads on them: posts, or long cross risers with their bearing plate. Both
 * report a patch only; the caller's sink runs the builder's gate.
 */
import {
  stringerRiserLimits,
  stringerStairBuilder,
  stringerStairFlight,
  stringerStairLimits,
  type StairParams,
  type StairSite,
  type StringerStairParams,
} from '@core/index';
import { fits, SizeRow } from './BasicBuildRows';
import { StraightFlightRows } from './BasicStairPanel';

export const StringerStairPanel = ({
  params,
  onChange,
  site,
}: {
  params: StairParams;
  onChange: (patch: StairParams) => void;
  site?: StairSite;
}) => {
  const p = stringerStairBuilder.parse(params);
  if (!p) return null;
  const heightOf = (risers: number) => stringerStairFlight({ ...p, risers }, site ?? { baseZ: 0, storeyRise: null })?.rh ?? null;
  return <StraightFlightRows p={p} site={site} onChange={onChange} heightOf={p.firstRiser > 0 ? heightOf : undefined} />;
};

export const StringerBuildRows = ({
  p,
  site,
  onChange,
}: {
  p: StringerStairParams;
  site: StairSite;
  onChange: (patch: StairParams) => void;
}) => {
  const rlim = stringerRiserLimits(p, site);
  const lim = stringerStairLimits(p);
  const flight = stringerStairFlight(p, site);
  const depth = p.going + p.nosing;
  const bar = p.support === 'bar';
  return (
    <>
      <SizeRow
        label="Tread"
        name="Tread thickness"
        value={p.treadThickness}
        step={5}
        title="Slab tread thickness"
        onChange={(v) => fits(v, false, rlim.treadThickness, p.treadThickness) && onChange({ treadThickness: v })}
      />
      <SizeRow
        label="Nosing"
        name="Nosing"
        value={p.nosing}
        step={5}
        title="Tread front past the riser line"
        onChange={(v) => fits(v, true, rlim.nosing, p.nosing) && onChange({ nosing: v })}
      />
      <SizeRow
        label="Top tread"
        name="Top tread depth"
        value={p.topTreadDepth || depth}
        step={10}
        title="Depth of the top tread, nose to back"
        onChange={(v) =>
          v !== null &&
          (v >= lim.topTreadDepthMin - 1e-6 || (p.topTreadDepth > 0 && v > p.topTreadDepth)) &&
          onChange({ topTreadDepth: Math.abs(v - depth) < 1e-6 ? 0 : v })
        }
      />
      <label className="settings-field" title="The top tread lies level with the arrival floor">
        <span>Flush top</span>
        <input type="checkbox" aria-label="Flush top tread" checked={p.topFlush} onChange={(e) => onChange({ topFlush: e.target.checked })} />
      </label>
      <SizeRow
        label="First riser"
        name="First riser height"
        value={flight?.first ?? p.firstRiser}
        step={5}
        on={p.firstRiser > 0}
        onToggle={(on) => onChange({ firstRiser: on ? (flight?.first ?? 0) : 0 })}
        title="A first riser of its own height; the others share the rest"
        onChange={(v) =>
          v !== null && v > 0 && v >= rlim.firstRiserMin - 1e-6 && v <= rlim.firstRiser + 1e-6 && onChange({ firstRiser: v })
        }
      />
      <label className="settings-field" title="One under the middle, a pair set in from the edges, or the pair and one in the middle">
        <span>Stringers</span>
        <select aria-label="Stringers" value={p.stringers} onChange={(e) => onChange({ stringers: Number(e.target.value) })}>
          <option value={1}>One, centred</option>
          <option value={2}>Pair</option>
          <option value={3}>Three</option>
        </select>
      </label>
      {p.stringers > 1 && (
        <SizeRow
          label="Inset"
          name="Stringer inset"
          value={p.stringerInset}
          step={10}
          title="Flight edge to the centreline of the outer stringer"
          onChange={(v) =>
            fits(v, true, lim.stringerInset, p.stringerInset) &&
            (v >= lim.stringerInsetMin - 1e-6 || v > p.stringerInset) &&
            onChange({ stringerInset: v })
          }
        />
      )}
      <SizeRow
        label="Depth"
        name="Stringer depth"
        value={p.stringerDepth}
        step={10}
        title="Stringer depth, square to the pitch"
        onChange={(v) => v !== null && v > 0 && onChange({ stringerDepth: v })}
      />
      <SizeRow
        label="Thickness"
        name="Stringer thickness"
        value={p.stringerThickness}
        step={5}
        title="Stringer thickness across the flight"
        onChange={(v) => fits(v, false, lim.stringerThickness, p.stringerThickness) && onChange({ stringerThickness: v })}
      />
      <SizeRow
        label="Gap"
        name="Stringer gap"
        value={p.stringerGap}
        step={5}
        title="Clear height between the stringer and the back edge of each tread"
        onChange={(v) => v !== null && v >= 0 && onChange({ stringerGap: v })}
      />
      <label className="settings-field" title="The stringer runs down to the floor, or ends level under the lowest tread">
        <span>Foot</span>
        <select aria-label="Stringer foot" value={p.stringerFoot} onChange={(e) => onChange({ stringerFoot: e.target.value })}>
          <option value="floor">To floor</option>
          <option value="level">Level</option>
        </select>
      </label>
      <label className="settings-field" title="What carries each tread: a post on each stringer, or one riser across all of them">
        <span>Support</span>
        <select aria-label="Tread support" value={p.support} onChange={(e) => onChange({ support: e.target.value })}>
          <option value="post">Posts</option>
          <option value="bar">Cross riser</option>
        </select>
      </label>
      {!bar && (
        <SizeRow
          label="Post"
          name="Post size"
          value={p.postSize}
          step={5}
          title="Square post under each tread, on each stringer"
          onChange={(v) => fits(v, false, lim.postSize, p.postSize) && onChange({ postSize: v })}
        />
      )}
      {bar && (
        <>
          <SizeRow
            label="Riser"
            name="Riser thickness"
            value={p.barThickness}
            step={1}
            title="Cross riser thickness"
            onChange={(v) => fits(v, false, lim.barThickness, p.barThickness) && onChange({ barThickness: v })}
          />
          <SizeRow
            label="Riser inset"
            name="Riser inset"
            value={p.barInset}
            step={10}
            title="Flight edge to the end of the cross riser"
            onChange={(v) => fits(v, true, lim.barInset, p.barInset) && (v >= lim.barInsetMin - 1e-6 || v > p.barInset) && onChange({ barInset: v })}
          />
          <SizeRow
            label="Plate"
            name="Plate thickness"
            value={p.plateThickness || 15}
            step={1}
            on={p.plateThickness > 0}
            onToggle={(on) => onChange({ plateThickness: on ? Math.max(1, Math.min(15, rlim.plateThickness)) : 0 })}
            title="Bearing plate between each cross riser and its tread"
            onChange={(v) => fits(v, false, rlim.plateThickness, p.plateThickness) && onChange({ plateThickness: v })}
          />
          {p.plateThickness > 0 && (
            <SizeRow
              label="Plate inset"
              name="Plate inset"
              value={p.plateInset}
              step={1}
              title="How far the plate stays inside the tread"
              onChange={(v) => fits(v, true, lim.plateInset, p.plateInset) && onChange({ plateInset: v })}
            />
          )}
        </>
      )}
    </>
  );
};
