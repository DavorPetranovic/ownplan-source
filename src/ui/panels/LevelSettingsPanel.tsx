/**
 * Floating **Levels** palette (the Navigator's Levels cog) — the project's RL
 * (Reduced Level) management surface. Lists levels (ground → up), flips the
 * active level (which scopes the plan filter), renames, edits each storey's RL
 * (elevation) and height-to-next, inserts storeys, and deletes.
 *
 * Edits are held in an **in-memory draft** and only pushed to the model on
 * **Apply** (one undoable step) — nothing propagates live. **Revert** drops the
 * draft back to the model.
 *
 * Inserting: a `+` sits on every **border** between rows (and above the top /
 * below the bottom) — N+1 in all. Each one inserts a **0-offset** storey exactly
 * in that gap: it copies the RL of the level just below the border (nothing
 * moves), so the new storey reads height 0 against the level it stacks onto.
 * Same-RL order is positional, so an insert lands — and stays — where clicked.
 *
 * RL model (applied to the draft):
 *   • Editing **RL** moves only that level (absolute reposition).
 *   • Editing **Height-to-next** cascades — the level above (and everything
 *     above it) shifts so the gap matches; the top level stores it explicitly.
 *
 * A read-only **reference** block mirrors the last committed (applied) RLs +
 * heights, refreshing on Apply. Drag/resize/persist chrome comes from
 * FloatingPalette.
 */
import { useState } from 'react';
import { useStore } from '@state/store';
import { chooseEditStorey } from '@state/slices/levels';
import {
  makeId,
  byLevelOrder,
  levelHeightToNext,
  insertLevelAtSlot,
  cascadeHeightInList,
  DEFAULT_PLAN_CUT_HEIGHT,
  levelHeight,
  type Level,
} from '@core/index';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';

/** Stable comparison of two level lists (ignores object identity + order). */
const normalize = (ls: Level[]): string =>
  JSON.stringify(
    [...ls]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((l) => ({ id: l.id, name: l.name, elevation: l.elevation, height: l.height ?? null })),
  );

export const LevelSettingsPanel = ({ onClose }: { onClose: () => void }) => {
  const levels = useStore((s) => s.model.levels);
  const activeLevelId = useStore((s) => s.activeLevelId);
  const applyLevels = useStore((s) => s.applyLevels);

  // In-memory draft, kept ground→up. Every edit lands here, not the model.
  const [draft, setDraft] = useState<Level[]>(() =>
    [...Object.values(levels)].sort(byLevelOrder).map((l) => ({ ...l })),
  );

  // Inert reference (RL + height-to-next) mirroring the committed model: the
  // pre-change baseline while editing, refreshed automatically on Apply.
  const refSnap = (() => {
    const asc = [...Object.values(levels)].sort(byLevelOrder);
    return asc
      .map((l, i) => ({ name: l.name, elevation: l.elevation, height: levelHeightToNext(asc, i) }))
      .reverse();
  })();

  const asc = [...draft].sort(byLevelOrder);
  const display = [...asc].reverse(); // top-first
  const N = asc.length;
  const dirty = normalize(draft) !== normalize(Object.values(levels));

  // Draft mutators (pure, via the shared core helpers). Each keeps the draft
  // ground→up so the map written on Apply preserves the chosen same-RL order.
  const rename = (id: string, name: string) =>
    setDraft((d) => d.map((l) => (l.id === id ? { ...l, name } : l)));
  const setRL = (id: string, elevation: number) =>
    setDraft((d) => [...d.map((l) => (l.id === id ? { ...l, elevation } : l))].sort(byLevelOrder));
  const setHeight = (id: string, h: number) => setDraft((d) => cascadeHeightInList(d, id, h));
  const remove = (id: string) => setDraft((d) => (d.length <= 1 ? d : d.filter((l) => l.id !== id)));
  // Insert at slot `k` of the ground→up list (0 = below bottom … N = above top).
  const insertAt = (k: number) =>
    setDraft((d) => insertLevelAtSlot([...d].sort(byLevelOrder), k, makeId('level'), `Level ${d.length}`));

  // A `+` that straddles a border. `slot` is the ground→up index it inserts at.
  const BorderAdd = ({ slot, where }: { slot: number; where: string }) => (
    <div className="level-border">
      <button className="level-border-add" title={`Insert a level ${where}`} onClick={() => insertAt(slot)}>
        +
      </button>
    </div>
  );

  return (
    <FloatingPalette
      title="Levels"
      storageKey="cadd.levelSettings.rect"
      defaultRect={{ x: 340, y: 120, w: 420, h: 420 }}
      onClose={onClose}
    >
      {/* Column header — labels both the reference and editable sections, which
          share the same grid so RL lines up under RL. */}
      <div className="level-head">
        <span />
        <span className="level-col-name">Name</span>
        <span className="level-col-num">RL</span>
        <span className="level-col-num">Height</span>
        <span />
      </div>

      {/* Inert reference (last applied state), rendered as disabled copies of
          the real fields so size + alignment match the editable rows below. */}
      <div className="level-ref-title">Reference</div>
      {refSnap.map((r, i) => (
        <div className="level-row level-ref" key={i}>
          <span />
          <input className="space-name" type="text" value={r.name} readOnly disabled />
          <input className="level-elev" type="number" value={r.elevation} readOnly disabled />
          <input className="level-height" type="number" value={r.height} readOnly disabled />
        </div>
      ))}
      <div className="level-ref-divider" />

      {/* Editable storeys, top-first, with an insert `+` on every border
          (display border d ↔ ground→up slot N − d). */}
      <BorderAdd slot={N} where="at the top" />
      {display.map((l, d) => {
        const i = N - 1 - d; // index in the ground→up list
        const height = levelHeightToNext(asc, i);
        const isTop = i === N - 1;
        const active = l.id === activeLevelId;
        const isNew = !levels[l.id]; // draft-only until applied
        return (
          <div key={l.id}>
            <div className={`level-row${active ? ' active' : ''}`}>
              <button
                className={`space-active${active ? ' on' : ''}`}
                aria-pressed={active}
                disabled={isNew}
                title={
                  isNew
                    ? 'Apply to activate this new level'
                    : active
                      ? 'Active level'
                      : 'Make this the active level (plan filter)'
                }
                onClick={() => chooseEditStorey(useStore.getState(), l.id)}
              >
                {active ? '◉' : '○'}
              </button>
              <input
                key={`name-${l.name}`}
                className="space-name"
                type="text"
                defaultValue={l.name}
                title="Rename level"
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== l.name) rename(l.id, v);
                  else e.target.value = l.name;
                }}
              />
              <NumberInput
                className="level-elev"
                step={100}
                value={l.elevation}
                title="RL — reduced level / elevation (mm). Moves only this level."
                onCommit={(v) => setRL(l.id, v)}
              />
              <NumberInput
                className="level-height"
                step={100}
                value={height}
                title={
                  isTop
                    ? 'Storey height (mm) for this top level.'
                    : 'Height to the storey above (mm). Pushes the levels above to match.'
                }
                onCommit={(v) => setHeight(l.id, v)}
              />
              <button
                className="param-del danger"
                disabled={N <= 1}
                title={N <= 1 ? 'Keep at least one level' : 'Delete level (reassigns its elements on Apply)'}
                onClick={() => remove(l.id)}
              >
                {'×'}
              </button>
            </div>
            <BorderAdd slot={i} where={d === N - 1 ? 'at the bottom' : 'here'} />
          </div>
        );
      })}

      {/* Draft commit bar — nothing reaches the model until Apply. */}
      <div className="level-apply">
        <span className="level-dirty">{dirty ? 'Unsaved changes' : ''}</span>
        <button
          className="param-add-btn"
          disabled={!dirty}
          onClick={() => setDraft([...Object.values(levels)].sort(byLevelOrder).map((l) => ({ ...l })))}
        >
          Revert
        </button>
        <button className="param-add-btn primary" disabled={!dirty} onClick={() => applyLevels(draft)}>
          Apply
        </button>
      </div>

      <PlanCutSection />
    </FloatingPalette>
  );
};

/** A number field that commits on Enter / blur (mm). Empty = cleared. */
const MmField = ({
  value,
  placeholder,
  title,
  onCommit,
}: {
  value: number | undefined;
  placeholder?: string;
  title: string;
  onCommit: (v: number | undefined) => void;
}) => (
  <NumberInput
    className="level-height"
    step={100}
    value={value ?? null}
    placeholder={placeholder}
    title={title}
    onCommit={onCommit}
    onCommitEmpty={() => onCommit(undefined)}
  />
);

/**
 * Plan cut (v73) of the active storey: its view range (cut height, depth
 * below the level) and its plan regions. Commits live (each edit is one
 * undoable step), unlike the storey list's draft above.
 */
const PlanCutSection = () => {
  const levelId = useStore((s) => s.activeLevelId);
  const level = useStore((s) => s.model.levels[s.activeLevelId]);
  const planRegions = useStore((s) => s.model.planRegions);
  const setLevelViewRange = useStore((s) => s.setLevelViewRange);
  const updatePlanRegion = useStore((s) => s.updatePlanRegion);
  const startDrawPlanRegion = useStore((s) => s.startDrawPlanRegion);
  const regions = Object.values(planRegions ?? {}).filter((r) => r.levelId === levelId);
  const storeyHeight = useStore((s) => levelHeight(s.model, s.activeLevelId));
  if (!level) return null;
  return (
    <>
      <div className="level-ref-divider" />
      <label className="settings-field" title="Draw this storey's datum in sections and elevations">
        <span>Datum in sections · {level.name}</span>
        <input
          type="checkbox"
          checked={level.showInSections !== false}
          onChange={(e) => setLevelViewRange(levelId, { showInSections: e.target.checked })}
        />
      </label>
      <div className="level-ref-title">Plan cut · {level.name}</div>
      <div className="level-head cut-row">
        <span />
        <span className="level-col-name">Area</span>
        <span className="level-col-num">Cut</span>
        <span className="level-col-num">Top</span>
        <span className="level-col-num">Depth</span>
        <span />
      </div>
      <div className="level-row cut-row">
        <span />
        <input className="space-name" type="text" value="Whole storey" readOnly disabled />
        <MmField
          value={level.cutHeight}
          placeholder={String(DEFAULT_PLAN_CUT_HEIGHT)}
          title="Cut height above the storey (mm). Empty = 1200."
          onCommit={(v) => setLevelViewRange(levelId, { cutHeight: v })}
        />
        <MmField
          value={level.viewTop}
          placeholder={String(storeyHeight)}
          title="Top of the view range above the storey (mm): solids between the cut and the top draw dashed. Empty = the storey height."
          onCommit={(v) => setLevelViewRange(levelId, { viewTop: v })}
        />
        <MmField
          value={level.viewDepth}
          placeholder="0"
          title="How far below the storey the plan still shows (mm)."
          onCommit={(v) => setLevelViewRange(levelId, { viewDepth: v })}
        />
        <span />
      </div>
      {regions.map((r) => (
        <div className="level-row cut-row" key={r.id}>
          <span />
          <input
            className="space-name"
            type="text"
            key={`n-${r.name ?? ''}`}
            defaultValue={r.name ?? 'Plan region'}
            title="Rename plan region"
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v && v !== r.name) updatePlanRegion(r.id, { name: v });
            }}
          />
          <MmField
            value={r.cutHeight}
            title="Cut height inside this region, above the storey (mm)."
            onCommit={(v) => v !== undefined && updatePlanRegion(r.id, { cutHeight: v })}
          />
          <MmField
            value={r.viewTop}
            placeholder={String(level.viewTop ?? storeyHeight)}
            title="Top of the view range inside this region (mm). Empty = the storey's."
            onCommit={(v) => updatePlanRegion(r.id, { viewTop: v })}
          />
          <MmField
            value={r.viewDepth}
            placeholder={String(level.viewDepth ?? 0)}
            title="Depth below the storey inside this region (mm). Empty = the storey's."
            onCommit={(v) => updatePlanRegion(r.id, { viewDepth: v })}
          />
          <button className="param-del danger" title="Delete plan region" onClick={() => updatePlanRegion(r.id, null)}>
            {'×'}
          </button>
        </div>
      ))}
      <div className="level-apply">
        <span />
        <button className="param-add-btn" onClick={() => startDrawPlanRegion('polygon')}>
          + Plan region
        </button>
      </div>
    </>
  );
};
