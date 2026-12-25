/**
 * Timeline and roadmap (src/ui/timeline.ts, src/ui/roadmap.ts,
 * src/ui/roadmap.json, scripts/roadmap.ts).
 *
 * The roadmap rules: ids unique, dependencies exist and form no cycle, every
 * window runs forward, no item starts before its dependencies end (a
 * same-day hand-over is allowed), done items carry doneOn, and no open item
 * ended before the plan date. The source release chain OS-1..OS-6 is present.
 * The vertical layout: dated dots sit in the past, bars pack without overlap,
 * labels never collide in a column and reveal more as the scale grows, and
 * scroll and zoom keep the day under the cursor. The rendered panel is tested
 * in timelinePanel.test.tsx.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import {
  AXIS_END,
  AXIS_START,
  DEFAULT_SCALE,
  HEAD_H,
  LANES,
  LINE_H,
  MAX_SCALE,
  NARROW_W,
  NOW_DAY,
  TIMELINE_ITEMS,
  TIMELINE_NOW,
  TIMELINE_PHASES,
  TIMELINE_START,
  TODAY_AT,
  TOTAL_DAYS,
  barExtent,
  barLabelTop,
  barVisible,
  cardBelow,
  clampScale,
  columnGeometry,
  dayAt,
  dayNumber,
  dayY,
  dotLabelTop,
  fitScale,
  fitView,
  frameView,
  isFuturePhase,
  labelRect,
  layoutScaleFor,
  layoutTimelineLabels,
  openingView,
  placeBars,
  placeItems,
  rectsMeet,
  waitsOnDecision,
  yDay,
  zoomAt,
  type LabelRect,
} from '../src/ui/timeline';
import {
  ROADMAP,
  ROADMAP_ITEMS,
  ROADMAP_PATH,
  formatRoadmap,
  nextItems,
  overdueItems,
  setStatus,
  validateRoadmap,
  type RoadmapFile,
} from '../src/ui/roadmap';
import { WHATS_NEW } from '../src/ui/whatsnew';

const placed = placeItems();
const viteNode = createRequire(import.meta.url).resolve('vite-node/cli');
const bars = placeBars();
const byId = new Map(ROADMAP_ITEMS.map((it) => [it.id, it]));
const clone = (f: RoadmapFile): RoadmapFile => JSON.parse(JSON.stringify(f));

/*
 * The real roadmap changes every day (`npm run roadmap -- status ...`), so it
 * gets only data-agnostic checks: it keeps every rule, the CLI formatter
 * writes it back unchanged, and the source release chain is present. The rules,
 * `next`, `status`, the replan and the CLI are tested on a small synthetic
 * roadmap that never changes.
 */
describe('roadmap data', () => {
  it('keeps every rule', () => {
    expect(validateRoadmap(ROADMAP)).toEqual([]);
  });

  it('carries the source release chain OS-1 to OS-6, OS-6 after every earlier step', () => {
    const chain = ['OS-1', 'OS-2', 'OS-3', 'OS-4', 'OS-5', 'OS-6'].map((id) => byId.get(id));
    chain.forEach((it, i) => {
      expect(it, `OS-${i + 1}`).toBeDefined();
      expect(it!.lane).toBe('open');
    });
    const reach = (id: string, seen = new Set<string>()): Set<string> => {
      for (const d of byId.get(id)?.dependsOn ?? []) if (!seen.has(d)) reach(d, seen.add(d));
      return seen;
    };
    expect([...reach('OS-6')].sort()).toEqual(['OS-1', 'OS-2', 'OS-3', 'OS-4', 'OS-5']);
  });

  it('is checked in exactly as the CLI writes it', () => {
    const disk = readFileSync(resolve(ROADMAP_PATH), 'utf8').replace(/\r\n/g, '\n');
    expect(formatRoadmap(ROADMAP)).toBe(disk);
  });
});

/** A small roadmap that never changes: A-1 then B-1 then C-1 (which waits on a decision); D-1 alone; E-1 done. */
const FIXTURE: RoadmapFile = {
  asOf: '2026-11-22',
  items: [
    { id: 'A-1', lane: 'model', level: 2, title: 'Alpha', body: 'The first step.', start: '2026-11-23', end: '2026-11-25', status: 'planned' },
    {
      id: 'B-1',
      lane: 'open',
      level: 2,
      title: 'Bravo',
      body: 'After Alpha.',
      start: '2026-11-25',
      end: '2026-11-28',
      status: 'planned',
      dependsOn: ['A-1'],
    },
    {
      id: 'C-1',
      lane: 'open',
      level: 1,
      title: 'Charlie',
      body: 'After Bravo.',
      start: '2026-12-01',
      end: '2026-12-02',
      status: 'planned',
      dependsOn: ['B-1'],
      decision: 'Pick one of two.',
    },
    {
      id: 'D-1',
      lane: 'platform',
      level: 3,
      title: 'Delta',
      body: 'Stands alone.',
      start: '2026-11-23',
      end: '2026-11-24',
      status: 'planned',
      gaps: ['G31'],
    },
    {
      id: 'E-1',
      lane: 'drawings',
      level: 2,
      title: 'Echo',
      body: 'Already done.',
      start: '2026-11-10',
      end: '2026-11-20',
      status: 'done',
      prs: [5],
      doneOn: '2026-11-20',
    },
  ],
};
const fixture = (): RoadmapFile => clone(FIXTURE);

describe('roadmap rules catch mistakes', () => {
  const broken = (edit: (f: RoadmapFile) => void): string[] => {
    const f = fixture();
    edit(f);
    return validateRoadmap(f);
  };
  it('accepts the fixture', () => {
    expect(validateRoadmap(FIXTURE)).toEqual([]);
  });
  it('flags duplicates, unknown dependencies, cycles and reversed windows', () => {
    expect(broken((f) => f.items.push({ ...f.items[0] })).join()).toMatch(/duplicate id/);
    expect(broken((f) => (byIdIn(f, 'A-1').dependsOn = ['NOPE'])).join()).toMatch(/unknown item NOPE/);
    expect(broken((f) => (byIdIn(f, 'A-1').dependsOn = ['C-1'])).join()).toMatch(/cycle/);
    expect(broken((f) => (byIdIn(f, 'A-1').end = '2026-11-22')).join()).toMatch(/after it ends/);
  });
  it('flags an item that starts before its dependency ends, and a done item without a date', () => {
    expect(broken((f) => (byIdIn(f, 'B-1').start = '2026-11-24')).join()).toMatch(/before its dependency/);
    expect(broken((f) => (byIdIn(f, 'A-1').status = 'done')).join()).toMatch(/without a doneOn/);
    expect(broken((f) => (byIdIn(f, 'A-1').doneOn = '2026-11-24')).join()).toMatch(/doneOn set but status is planned/);
  });
  it('flags an open item whose window ended before the plan date', () => {
    expect(broken((f) => (f.asOf = '2026-11-26')).join()).toMatch(/A-1: open but its window ended .*replan it/);
  });
});

const byIdIn = (f: RoadmapFile, id: string) => f.items.find((i) => i.id === id)!;

describe('roadmap next and status', () => {
  it('lists only items whose dependencies are done, active first, then by start date', () => {
    expect(nextItems(FIXTURE).map((i) => i.id)).toEqual(['A-1', 'D-1']);
    const f = setStatus(FIXTURE, 'D-1', { status: 'active' });
    expect(nextItems(f).map((i) => i.id)).toEqual(['D-1', 'A-1']);
    for (const it of nextItems(ROADMAP)) {
      expect(['planned', 'active']).toContain(it.status);
      for (const d of it.dependsOn ?? []) expect(['done', 'dropped']).toContain(byId.get(d)!.status);
    }
  });

  it('unlocks dependants once an item is done, and records PRs and the day', () => {
    let f = setStatus(FIXTURE, 'A-1', { status: 'done', pr: 120, on: '2026-11-25' });
    expect(byIdIn(f, 'A-1')).toMatchObject({ status: 'done', doneOn: '2026-11-25', prs: [120] });
    expect(nextItems(f).map((i) => i.id)).toContain('B-1');
    expect(nextItems(f).map((i) => i.id)).not.toContain('C-1');
    f = setStatus(f, 'A-1', { status: 'active', pr: 120 });
    expect(byIdIn(f, 'A-1').doneOn).toBeUndefined();
    expect(byIdIn(f, 'A-1').prs).toEqual([120]);
    expect(byIdIn(FIXTURE, 'A-1').status).toBe('planned');
    expect(() => setStatus(FIXTURE, 'NOPE', { status: 'done' })).toThrow(/no roadmap item/);
    expect(() => setStatus(FIXTURE, 'A-1', { status: 'finished' as never })).toThrow(/unknown status/);
    expect(() => setStatus(FIXTURE, 'A-1', { status: 'done', on: '2026-13-40' })).toThrow(/ISO date/);
  });

  it('treats a dropped dependency as settled, so the steps after it still unlock', () => {
    let f = setStatus(FIXTURE, 'B-1', { status: 'dropped', on: '2026-11-23' });
    f = setStatus(f, 'A-1', { status: 'done', on: '2026-11-24' });
    expect(validateRoadmap(f)).toEqual([]);
    expect(nextItems(f).map((i) => i.id)).toContain('C-1');
  });

  it('keeps the day an item was done when it is marked done again to add a PR', () => {
    let f = setStatus(FIXTURE, 'A-1', { status: 'done', on: '2026-11-24' });
    f = setStatus(f, 'A-1', { status: 'done', pr: 5 });
    expect(byIdIn(f, 'A-1')).toMatchObject({ status: 'done', doneOn: '2026-11-24', prs: [5] });
    f = setStatus(f, 'A-1', { status: 'done', on: '2026-11-26' });
    expect(byIdIn(f, 'A-1').doneOn).toBe('2026-11-26');
  });

  it('stays valid when the plan date moves forward over active items (the documented replan)', () => {
    const f = fixture();
    f.asOf = '2026-11-25';
    // The documented replan: mark work in hand active, and push an open window that ended to a day on or after asOf.
    for (const id of ['A-1', 'D-1']) {
      const it = byIdIn(f, id);
      it.status = 'active';
      if (it.end < f.asOf) it.end = '2026-11-26';
    }
    byIdIn(f, 'B-1').start = '2026-11-26';
    expect(validateRoadmap(f)).toEqual([]);
    const followUps = TIMELINE_PHASES.find((p) => p.title === 'Follow-ups')!;
    expect(isFuturePhase(followUps, f.asOf)).toBe(true);
    for (const p of TIMELINE_PHASES) if (!isFuturePhase(p, f.asOf)) expect(p.to <= f.asOf).toBe(true);
  });

  it('lists open items past their end date by the calendar, outside the rules that a build checks', () => {
    // D-1 ends 2026-11-24, the plan is as of 2026-11-22: no broken rule, late from the 25th.
    expect(validateRoadmap(FIXTURE)).toEqual([]);
    expect(overdueItems(FIXTURE, '2026-11-24')).toEqual([]);
    expect(overdueItems(FIXTURE, '2026-11-25').map((i) => i.id)).toEqual(['D-1']);
    const done = setStatus(FIXTURE, 'D-1', { status: 'done', on: '2026-11-24' });
    expect(overdueItems(done, '2026-11-25')).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), 'roadmap-'));
    const copy = join(dir, 'roadmap.json');
    try {
      writeFileSync(copy, formatRoadmap(FIXTURE), 'utf8');
      const check = (on: string, ...extra: string[]) =>
        spawnSync(process.execPath, [viteNode, 'scripts/roadmap.ts', 'check', '--on', on, '--file', copy, ...extra], {
          encoding: 'utf8',
        });
      const onTime = check('2026-11-24', '--overdue');
      expect(onTime.status).toBe(0);
      expect(onTime.stdout).toMatch(/roadmap valid/);
      // Lateness breaks no rule: the documented validation passes and lists the late items.
      const late = check('2026-11-25');
      expect(late.status).toBe(0);
      expect(late.stdout).toMatch(/1 open item\(s\) past their end date on 2026-11-25:\s+D-1/);
      // --overdue (the weekly health check) fails on them, with an exit code of its own.
      const flagged = check('2026-11-25', '--overdue');
      expect(flagged.status).toBe(3);
      expect(flagged.stderr).toMatch(/1 open item\(s\) past their end date on 2026-11-25:\s+D-1/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('edits a copy of a roadmap file through the CLI and changes only that item', () => {
    const dir = mkdtempSync(join(tmpdir(), 'roadmap-'));
    const copy = join(dir, 'roadmap.json');
    try {
      const original = formatRoadmap(FIXTURE);
      writeFileSync(copy, original, 'utf8');
      const cli = (...args: string[]) =>
        execFileSync(process.execPath, [viteNode, 'scripts/roadmap.ts', ...args, '--file', copy], {
          encoding: 'utf8',
          stdio: 'pipe',
        });
      cli('status', 'D-1', 'done', '--pr', '130', '--on', '2026-11-24');
      const after = JSON.parse(readFileSync(copy, 'utf8')) as RoadmapFile;
      expect(validateRoadmap(after)).toEqual([]);
      expect(byIdIn(after, 'D-1')).toMatchObject({ status: 'done', doneOn: '2026-11-24', prs: [130] });
      for (const id of ['A-1', 'B-1', 'C-1', 'E-1']) expect(byIdIn(after, id)).toEqual(byIdIn(FIXTURE, id));
      // Put D-1 back as it was: the rest of the file is byte for byte what it was.
      const restored = { ...after, items: after.items.map((i) => (i.id === 'D-1' ? byIdIn(FIXTURE, 'D-1') : i)) };
      expect(formatRoadmap(restored)).toBe(original);
      expect(cli('show', 'd-1')).toMatch(/status done on 2026-11-24/);
      expect(cli('next')).not.toMatch(/D-1/);
      // A change that breaks a rule is refused and the file is left alone.
      const kept = readFileSync(copy, 'utf8');
      expect(() => cli('status', 'D-1', 'nonsense')).toThrow();
      expect(readFileSync(copy, 'utf8')).toBe(kept);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('timeline data', () => {
  it('dates every shipped item between the first commit and the plan date', () => {
    for (const it of TIMELINE_ITEMS) {
      expect(it.when, it.title).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(it.when >= TIMELINE_START && it.when <= TIMELINE_NOW, it.title).toBe(true);
    }
    expect(TIMELINE_NOW).toBe(ROADMAP.asOf);
    expect(dayNumber(TIMELINE_START)).toBe(0);
    expect(dayNumber('2026-07-01')).toBe(13);
  });

  it("carries every What's New entry, once", () => {
    const titles = TIMELINE_ITEMS.map((i) => i.title);
    expect(new Set(titles).size).toBe(titles.length);
    expect(TIMELINE_ITEMS.length).toBeGreaterThan(WHATS_NEW.length);
  });

  it('has a key item in every lane', () => {
    for (const lane of ['model', 'drawings', 'platform', 'open'] as const) {
      expect(ROADMAP_ITEMS.some((i) => i.lane === lane && i.level <= 2), lane).toBe(true);
    }
  });

  it('keeps phases in order, the past ones before the plan date', () => {
    TIMELINE_PHASES.forEach((p, i) => {
      expect(p.from <= p.to).toBe(true);
      if (!isFuturePhase(p)) expect(p.to <= TIMELINE_NOW).toBe(true);
      if (i > 0) expect(p.from > TIMELINE_PHASES[i - 1].to).toBe(true);
    });
  });

  it('draws every item that waits on a decision at every scale, the opening view included', () => {
    // A refinement that waits on a decision (from the fixture) plus every such item in the live roadmap.
    const refinement = { ...byIdIn(FIXTURE, 'C-1'), level: 3 as const };
    expect(waitsOnDecision(refinement)).toBe(true);
    const decisions = [refinement, ...ROADMAP_ITEMS.filter(waitsOnDecision)];
    for (const it of decisions) {
      expect(barVisible(it, 0.1), it.id).toBe(true);
      expect(barVisible(it, 7), it.id).toBe(true);
    }
    const quiet = ROADMAP_ITEMS.find((i) => i.level === 3 && !waitsOnDecision(i));
    if (quiet) expect(barVisible(quiet, 7)).toBe(false);
  });

  it('writes no em dashes', () => {
    for (const it of TIMELINE_ITEMS.filter((i) => !WHATS_NEW.some((e) => e.title === i.title))) {
      expect(`${it.title} ${it.body ?? ''}`).not.toMatch(/—/);
    }
    for (const it of ROADMAP_ITEMS) expect(`${it.title} ${it.body} ${it.decision ?? ''}`).not.toMatch(/—/);
  });
});

describe('timeline placement', () => {
  it('puts shipped items before the plan date, in date order', () => {
    for (const it of placed) expect(it.t).toBeLessThan(NOW_DAY);
    for (let i = 1; i < placed.length; i++) expect(placed[i].t).toBeGreaterThanOrEqual(placed[i - 1].t);
  });

  it('draws every roadmap bar over its window, and no two bars of a row overlap', () => {
    for (const b of bars) {
      expect(b.t0).toBe(dayNumber(b.item.start));
      expect(b.t1).toBe(dayNumber(b.item.end) + 1);
      expect(b.t1).toBeLessThanOrEqual(TOTAL_DAYS);
    }
    for (const a of bars) {
      for (const b of bars) {
        if (a === b || a.item.lane !== b.item.lane || a.row !== b.row) continue;
        expect(a.t0 < b.t1 && b.t0 < a.t1, `${a.item.id} / ${b.item.id}`).toBe(false);
      }
    }
  });
});

/** Visible height of the timeline in a laptop-sized overlay. */
const VIEW_H = 600;
const TODAY = dayNumber('2026-11-22') + 0.5;
const OPEN = openingView(VIEW_H, TODAY);

describe('timeline vertical geometry', () => {
  it('runs time top to bottom, and draws each bar as tall as its window', () => {
    for (const s of [fitScale(VIEW_H), 1, DEFAULT_SCALE, 37, MAX_SCALE]) {
      expect(dayY(10, s)).toBeLessThan(dayY(11, s));
      expect(yDay(dayY(123.25, s), s)).toBeCloseTo(123.25, 9);
      for (const b of bars) {
        const { top, height } = barExtent(b, s);
        expect(top).toBe(dayY(b.t0, s));
        expect(height).toBeCloseTo((b.t1 - b.t0) * s, 9);
        expect(top + height).toBeCloseTo(dayY(b.t1, s), 9);
      }
    }
  });

  it('puts the card beside the columns, and under them below 700 px', () => {
    expect(NARROW_W).toBe(700);
    expect(cardBelow(600)).toBe(true);
    expect(cardBelow(699)).toBe(true);
    expect(cardBelow(700)).toBe(false);
    expect(cardBelow(1400)).toBe(false);
  });

  it('keeps every label inside its column at every width', () => {
    for (const w of [400, 600, 699, 700, 980, 1400]) {
      const g = columnGeometry(w);
      for (const { id } of LANES) {
        expect(g.labelX[id] + g.labelMaxW[id], `${w} px ${id}`).toBeLessThanOrEqual(g.colW);
        expect(g.labelMaxW[id]).toBeGreaterThan(20);
      }
    }
    // A narrow overlay gives the columns the whole width, so they are wider than at 700 px with the card beside.
    expect(columnGeometry(699).colW).toBeGreaterThan(columnGeometry(700).colW);
  });
});

/** The labels the panel draws for a panel `panelW` px wide at `scale`, as rectangles in column pixels. */
const drawnLabels = (panelW: number, scale: number) => {
  const geom = columnGeometry(panelW);
  const layout = layoutTimelineLabels(placed, bars, layoutScaleFor(scale), geom);
  const out: (LabelRect & { name: string; lane: string })[] = [];
  placed.forEach((it, i) => {
    if (!layout.dots[i]) return;
    const r = labelRect(it.title, it.level, it.lane, dotLabelTop(it.t, scale), geom);
    expect(r.lines).toBe(layout.dots[i]);
    out.push({ ...r, name: it.title, lane: it.lane });
  });
  bars.forEach((b, i) => {
    if (!layout.bars[i]) return;
    const { title, level, lane } = b.item;
    const r = labelRect(title, level, lane, barLabelTop(b.t0, scale) + layout.barShift[i], geom);
    // A label slid down its bar stays beside the bar.
    if (layout.barShift[i] > 0) expect(r.y1, title).toBeLessThanOrEqual(dayY(b.t1, scale) + 1e-6);
    expect(r.lines).toBe(layout.bars[i]);
    out.push({ ...r, name: title, lane });
  });
  for (const r of out) expect(r.x1, r.name).toBeLessThanOrEqual(geom.colW);
  return out;
};
const collisions = (labels: ReturnType<typeof drawnLabels>): string[] => {
  const hits: string[] = [];
  labels.forEach((p, i) =>
    labels.slice(i + 1).forEach((q) => {
      if (p.lane === q.lane && rectsMeet(p, q)) hits.push(`${p.name} / ${q.name}`);
    }),
  );
  return hits;
};
const labelledDots = (scale: number, panelW = 980) =>
  layoutTimelineLabels(placed, bars, scale, columnGeometry(panelW)).dots.filter((n) => n > 0).length;

describe('timeline labels: dots and bars together, per column', () => {
  it('draws no two labels over each other at the opening view, 600, 980 and 1400 px wide', () => {
    for (const w of [600, 980, 1400]) {
      const labels = drawnLabels(w, OPEN.pxPerDay);
      expect(labels.length, `${w} px`).toBeGreaterThan(0);
      expect(collisions(labels), `${w} px`).toEqual([]);
    }
  });

  it('draws no two labels over each other at other zooms', () => {
    const scales = [fitScale(VIEW_H), 1, 2, 4.3, 7.9, 8, 12, 18, 30, 60, 150, MAX_SCALE];
    for (const w of [600, 980, 1400]) {
      for (const s of scales) expect(collisions(drawnLabels(w, s)), `${s} px/day, ${w} px`).toEqual([]);
      // Between two layout steps the labels hold and still do not meet.
      for (const s of [5.2, 9.7, 21.3]) expect(collisions(drawnLabels(w, s)), `${s} px/day, ${w} px`).toEqual([]);
    }
  });

  it('shows key items only at the opening scale, and more as the scale grows', () => {
    const layout = layoutTimelineLabels(placed, bars, OPEN.pxPerDay, columnGeometry(980));
    placed.forEach((it, i) => {
      if (layout.dots[i]) expect(it.level, it.title).toBe(1);
    });
    expect(labelledDots(10)).toBeGreaterThan(labelledDots(OPEN.pxPerDay));
    expect(labelledDots(40)).toBeGreaterThan(labelledDots(10));
    // Zoomed right in, nearly every item has its label; the rest keep their dot and tooltip.
    expect(labelledDots(MAX_SCALE)).toBeGreaterThanOrEqual(Math.floor(placed.length * 0.95));
  });

  it('labels every key roadmap bar at the opening view', () => {
    const layout = layoutTimelineLabels(placed, bars, OPEN.pxPerDay, columnGeometry(980));
    bars.forEach((b, i) => {
      if (b.item.level === 1) expect(layout.bars[i], b.item.id).toBeGreaterThan(0);
      else expect(layout.bars[i], b.item.id).toBe(0);
    });
  });

  it('wraps a long title to two lines in a narrow column rather than running into the next', () => {
    const g = columnGeometry(600);
    const long = 'Site envelope, surfaces, cut and fill';
    const r = labelRect(long, 2, 'model', 100, g);
    expect(r.lines).toBe(2);
    expect(r.y1 - r.y0).toBe(2 * LINE_H);
    expect(labelRect('Roofs', 2, 'model', 100, g).lines).toBe(1);
  });
});

describe('timeline scroll and zoom', () => {
  it('opens on Today, with the recent past above and the next months below', () => {
    expect(OPEN.pxPerDay).toBe(DEFAULT_SCALE);
    const visible = VIEW_H - HEAD_H;
    expect(dayAt(OPEN, HEAD_H + visible * TODAY_AT)).toBeCloseTo(TODAY, 6);
    expect(dayAt(OPEN, HEAD_H)).toBeLessThan(NOW_DAY - 30);
    expect(dayAt(OPEN, VIEW_H)).toBeGreaterThan(dayNumber('2027-01-15'));
  });

  it('zooms about the cursor and keeps the scale between the whole axis and MAX_SCALE', () => {
    for (const py of [HEAD_H + 10, 300, VIEW_H - 10]) {
      for (const f of [2, 0.7, 1.6]) {
        const v = zoomAt(OPEN, f, py, VIEW_H);
        expect(v.pxPerDay).toBeCloseTo(OPEN.pxPerDay * f, 9);
        expect(dayAt(v, py)).toBeCloseTo(dayAt(OPEN, py), 6);
      }
    }
    expect(zoomAt(OPEN, 1e6, 300, VIEW_H).pxPerDay).toBe(MAX_SCALE);
    expect(zoomAt(OPEN, 1e-6, 300, VIEW_H).pxPerDay).toBe(fitScale(VIEW_H));
    expect(clampScale(0, VIEW_H)).toBe(fitScale(VIEW_H));
  });

  it('fits the whole axis, and frames a phase', () => {
    const fit = fitView(VIEW_H);
    expect(dayAt(fit, HEAD_H)).toBeLessThanOrEqual(AXIS_START + 0.01);
    expect(dayAt(fit, VIEW_H)).toBeGreaterThanOrEqual(AXIS_END - 0.01);
    for (const p of TIMELINE_PHASES) {
      const from = dayNumber(p.from);
      const to = dayNumber(p.to) + 1;
      const v = frameView(from, to, VIEW_H);
      expect(dayAt(v, HEAD_H), p.title).toBeLessThanOrEqual(from);
      expect(dayAt(v, VIEW_H), p.title).toBeGreaterThanOrEqual(to);
    }
  });

  it('ends the axis after the last bar', () => {
    expect(AXIS_START).toBeLessThan(0);
    expect(AXIS_END).toBeGreaterThan(TOTAL_DAYS);
  });
});
