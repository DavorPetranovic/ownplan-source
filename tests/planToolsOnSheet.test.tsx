// @vitest-environment jsdom
/**
 * Review 2026-11-28 (pooled item 27): on a sheet, every tool that takes its
 * clicks in a plan tile greys out with one reason, and a tool armed when the
 * sheet opens stands down, so Properties and the status bar stop describing it.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hostModel, useStore, type AppState } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { allCommands, getCommand, isEnabled } from '@ui/commands';
import { EXCLUSIVE_TOOLS, PLAN_DRAW_REASON, PLAN_DRAW_TOOLS } from '@ui/commands/appCommands';
import { PLAN_TOOL_EXEMPT, planToolArmed } from '@ui/commands/planTools';
import { TOOLBOX_TOOL_IDS } from '@ui/Toolbox';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
});

/** A plan tile and a sheet tile side by side, the plan focused. */
const planAndSheet = () => {
  loadDemo();
  s().setViewportLayout('2d');
  const plan = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;
  const b = s().splitTile(plan, 'right')!;
  const sheet = Object.keys(hostModel(s()).sheets)[0] ?? s().addSheet();
  s().showInTile(plan, { kind: 'plan', refId: null, levelId: s().activeLevelId });
  s().showInTile(b, { kind: 'sheet', refId: sheet });
  s().focusTile(plan);
  expect(s().tiles.focusedTileId).toBe(plan);
  return { plan, sheet: b };
};

describe('tools that need a plan tile grey out on a sheet', () => {
  it('Room, Railing and Elevations go off with the same reason as Wall', () => {
    const { sheet } = planAndSheet();
    s().focusTile(sheet);
    for (const id of ['model.room', 'model.railing', 'draw.elevations', 'draw.dimension', 'draw.text', 'view.measure']) {
      const cmd = getCommand(id)!;
      expect(isEnabled(cmd, s()), id).toBe(false);
      expect(cmd.disabledReason?.(s()), id).toBe(PLAN_DRAW_REASON);
    }
  });

  it('every toolbox tool and every exclusive tool is gated or named exempt', () => {
    const ids = new Set([...TOOLBOX_TOOL_IDS, ...EXCLUSIVE_TOOLS]);
    for (const id of ids) {
      expect(getCommand(id), id).toBeDefined();
      expect(PLAN_DRAW_TOOLS.includes(id) || id in PLAN_TOOL_EXEMPT, id).toBe(true);
    }
  });

  it('every command that arms a pointer tool from a plan tile is gated', () => {
    const prefs = useDisplayPrefs.getState();
    for (const cmd of allCommands()) {
      if (!cmd.active || cmd.menu === 'window' || cmd.menu === 'help' || cmd.menu === 'options') continue;
      useStore.setState(INITIAL_STATE, true);
      planAndSheet();
      if (!isEnabled(cmd, s())) continue;
      cmd.run(s());
      const armed = planToolArmed(s());
      useDisplayPrefs.setState(prefs, true);
      if (armed) expect(PLAN_DRAW_TOOLS, cmd.id).toContain(cmd.id);
    }
  });
});

describe('an armed tool stands down when focus moves to a sheet', () => {
  const arm = (id: string) => {
    getCommand(id)!.run(s());
    return s();
  };

  it('the Window tool ends when the sheet tile takes focus', () => {
    const { sheet } = planAndSheet();
    expect(arm('model.window').openingTool).not.toBeNull();
    s().focusTile(sheet);
    expect(s().openingTool).toBeNull();
    expect(planToolArmed(s())).toBe(false);
  });

  it('Room and Railing end too', () => {
    for (const [id, field] of [
      ['model.room', (st: AppState) => st.roomTool],
      ['model.railing', (st: AppState) => st.draw],
    ] as const) {
      useStore.setState(INITIAL_STATE, true);
      const { sheet } = planAndSheet();
      expect(field(arm(id)), id).not.toBeNull();
      s().focusTile(sheet);
      expect(field(s()), id).toBeNull();
    }
  });

  it('the focused plan tile showing a sheet ends the tool as well', () => {
    const { plan } = planAndSheet();
    arm('draw.wall');
    expect(s().draw).not.toBeNull();
    s().showInTile(plan, { kind: 'sheet', refId: Object.keys(hostModel(s()).sheets)[0] });
    expect(s().draw).toBeNull();
  });

  it('a review markup keeps going on a sheet, and a 3D tile keeps a model tool', () => {
    const { sheet } = planAndSheet();
    s().armReviewTool('cloud');
    s().focusTile(sheet);
    expect(s().reviewTool).not.toBeNull();
    useStore.setState(INITIAL_STATE, true);
    const { plan } = planAndSheet();
    const three = s().splitTile(plan, 'down')!;
    s().showInTile(three, { kind: '3d', refId: null });
    s().focusTile(plan);
    arm('draw.wall');
    s().focusTile(three);
    expect(s().draw).not.toBeNull();
  });
});
