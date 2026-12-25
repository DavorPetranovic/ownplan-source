import { useStore } from '@state/store';
import { wallThickness, wallHeight, wallTypeOf, wallTypesOf, parameterOriginSuffix, retainingLevels, formatRL, type SiteWallKind, type WallJustification } from '@core/index';
import { Icon } from '../Icon';
import { NumberInput } from '../NumberInput';

const JUSTIFICATIONS: { value: WallJustification; label: string; icon: string }[] = [
  { value: 'center', label: 'Center', icon: 'justifyCenter' },
  { value: 'left', label: 'Left', icon: 'justifyLeft' },
  { value: 'right', label: 'Right', icon: 'justifyRight' },
];

/**
 * The wall's own values in Properties, split by card (Properties option 8):
 * the name sits in the panel header, thickness + its binding in Size, and
 * justification, height (or inherit the storey) and base offset in Position,
 * next to the panel's shared Storeys control. The solid operations card is
 * the panel's (SolidOpList). They used to sit in the wall palette, which now
 * holds verbs only (palette/WallActions.tsx).
 * Thickness and height show the EFFECTIVE value; typing writes a fixed value
 * (the `set*` actions drop any binding).
 */
export const WallNameInput = ({ wallId }: { wallId: string }) => {
  const wall = useStore((s) => s.model.walls[wallId]);
  const renameWall = useStore((s) => s.renameWall);
  if (!wall) return null;
  return (
    <input
      type="text"
      className="prop-head-name"
      aria-label="Name"
      title="Name"
      key={wall.id}
      defaultValue={wall.name}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      onBlur={(e) => {
        const v = e.target.value.trim();
        if (v && v !== wall.name) renameWall(wall.id, v);
        else e.target.value = wall.name;
      }}
    />
  );
};

/** Size card: thickness and what drives it. */
export const WallSizeFields = ({ wallId }: { wallId: string }) => {
  const model = useStore((s) => s.model);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const spaces = useStore((s) => s.spaces);
  const setWallThickness = useStore((s) => s.setWallThickness);
  const setWallThicknessParameter = useStore((s) => s.setWallThicknessParameter);
  const setWallSiteKind = useStore((s) => s.setWallSiteKind);
  const fitRetainingWall = useStore((s) => s.fitRetainingWall);

  const setWallType = useStore((s) => s.setWallType);
  const setWallTypeFlipped = useStore((s) => s.setWallTypeFlipped);
  const openWallTypes = useStore((s) => s.openWallTypes);

  const wall = model.walls[wallId];
  if (!wall) return null;
  const thickness = Math.round(wallThickness(model, wall) * 10) / 10;
  const type = wallTypeOf(model, wall);
  const thicknessLinked = !!wall.thicknessParameterId || !!type;
  const parameters = Object.values(model.parameters);
  const types = wallTypesOf(model);

  return (
    <>
      <div className="settings-field">
        <span>Type</span>
        <select
          aria-label="Wall type"
          title="A wall type sets the skins and the thickness"
          value={type?.id ?? ''}
          onChange={(e) => setWallType(wallId, e.target.value || null)}
        >
          <option value="">None</option>
          {types.map((t) => (
            <option key={t.id} value={t.id}>
              {t.mark ? `${t.mark} ` : ''}
              {t.name}
            </option>
          ))}
        </select>
        {type && (
          <>
            <button
              type="button"
              className="prop-toggle"
              aria-label="Flip skins"
              aria-pressed={!!wall.typeFlipped}
              title="Lay the skins from the other face"
              onClick={() => setWallTypeFlipped(wallId, !wall.typeFlipped)}
            >
              <Icon name="mirror" size={13} />
            </button>
            <button type="button" className="prop-toggle" aria-label="Edit wall type" title="Edit this wall type" onClick={() => openWallTypes(type.id)}>
              <Icon name="open" size={13} />
            </button>
          </>
        )}
      </div>
      <div className="settings-field">
        <span>Thickness</span>
        <span className="prop-num" title={type ? 'Set by the wall type: the sum of its skins' : undefined}>
          <NumberInput
            aria-label="Thickness"
            value={thickness}
            min={1}
            disabled={thicknessLinked}
            onCommit={(v) => v > 0 && setWallThickness(wallId, v)}
          />
          <span className="prop-num-u">mm</span>
        </span>
      </div>
      {!type && <label className="settings-field">
        <span>Driven by</span>
        <select
          aria-label="Thickness binding"
          title="A fixed value, or a parameter that drives (and locks) the thickness"
          value={wall.thicknessParameterId ?? ''}
          onChange={(e) => setWallThicknessParameter(wallId, e.target.value || null)}
        >
          <option value="">Fixed value</option>
          {parameters.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {parameterOriginSuffix(p, activeSpaceId, (id) => spaces[id]?.name)} ({p.value} {p.unit})
            </option>
          ))}
        </select>
      </label>}
      <label className="settings-field">
        <span>Site</span>
        <select
          aria-label="Site wall"
          value={wall.siteKind ?? ''}
          onChange={(e) => setWallSiteKind(wallId, (e.target.value || null) as SiteWallKind | null)}
        >
          <option value="">Building wall</option>
          <option value="fence">Fence</option>
          <option value="retaining">Retaining wall</option>
        </select>
      </label>
      {wall.siteKind === 'retaining' && (
        <div className="settings-field">
          <span>Levels</span>
          <span>
            {(() => {
              const r = retainingLevels(model, wall);
              return `TW ${formatRL(model, r.top)}, BW ${formatRL(model, r.bottom)}`;
            })()}
          </span>
          <button type="button" className="settings-subaction" onClick={() => fitRetainingWall(wallId)}>
            Fit to terrain
          </button>
        </div>
      )}
    </>
  );
};

/** Position card (wall part): justification, height, base offset. */
export const WallPositionFields = ({ wallId }: { wallId: string }) => {
  const model = useStore((s) => s.model);
  const setWallJustification = useStore((s) => s.setWallJustification);
  const setWallHeight = useStore((s) => s.setWallHeight);
  const setWallBaseOffset = useStore((s) => s.setWallBaseOffset);

  const wall = model.walls[wallId];
  if (!wall) return null;
  const height = Math.round(wallHeight(model, wall));
  const inherits = wall.height == null && !wall.heightParameterId;

  return (
    <>
      <div className="settings-field">
        <span title="Justification: which side of the baseline the wall body sits on">Justify</span>
        <span className="prop-seg" role="group" aria-label="Justification">
          {JUSTIFICATIONS.map((j) => (
            <button
              key={j.value}
              type="button"
              aria-label={j.label}
              title={j.label}
              aria-pressed={wall.justification === j.value}
              onClick={() => setWallJustification(wallId, j.value)}
            >
              <Icon name={j.icon} size={14} />
            </button>
          ))}
        </span>
      </div>
      <div className="settings-field">
        <span>Height</span>
        <span
          className={inherits ? 'prop-num inherited' : 'prop-num'}
          title={inherits ? 'Follows the storey height. Turn Inherit off to set a height for this wall.' : undefined}
        >
          <NumberInput
            aria-label="Height"
            value={height}
            min={1}
            readOnly={inherits}
            onCommit={(v) => v > 0 && setWallHeight(wallId, v)}
          />
          <span className="prop-num-u">mm</span>
        </span>
        <button
          type="button"
          className="prop-toggle"
          aria-label="Inherit"
          aria-pressed={inherits}
          title="Inherit the storey height"
          onClick={() => setWallHeight(wallId, inherits ? height : null)}
        >
          <Icon name="inherit" size={13} />
        </button>
      </div>
      <div className="settings-field">
        <span>Base offset</span>
        <span className="prop-num">
          <NumberInput
            aria-label="Base offset"
            value={Math.round(wall.baseOffset ?? 0)}
            exact={wall.baseOffset ?? 0}
            step={50}
            title="Bottom relative to the home storey (+ up, - down)"
            onCommit={(v) => setWallBaseOffset(wallId, v)}
          />
          <span className="prop-num-u">mm</span>
        </span>
      </div>
    </>
  );
};
