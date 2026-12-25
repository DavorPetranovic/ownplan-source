/**
 * One bar from the first byte to the finished picture. It never goes back: a
 * stage takes its share of what is left when it begins, and moves only by what
 * is known of it (bytes, programs, packs). A stage that knows nothing stands
 * where it began.
 */
export type Stage = 'download' | 'open' | 'view' | 'plants';

const ORDER: readonly Stage[] = ['download', 'open', 'view', 'plants'];
/** About how long each takes, beside the others. */
const WEIGHT: Record<Stage, number> = { download: 30, open: 5, view: 40, plants: 25 };

export interface Bar {
  stage: Stage | null;
  /** 0 to 1. */
  at: number;
  /** The stretch of the stage in hand. */
  from: number;
  to: number;
}
export const EMPTY_BAR: Bar = { stage: null, at: 0, from: 0, to: 0 };

/** So much of something that is counted. */
export interface Count {
  ready: number;
  all: number;
}

/** The bar with `stage` in hand and `part` (0 to 1) of it done. */
export const moveBar = (bar: Bar, stage: Stage, part: number): Bar => {
  let { at, from, to } = bar;
  if (bar.stage !== stage) {
    const here = ORDER.indexOf(stage);
    // What went before is done, unless the work has gone back to an earlier stage.
    if (bar.stage && ORDER.indexOf(bar.stage) < here) at = Math.max(at, to);
    from = at;
    const left = ORDER.slice(here).reduce((sum, s) => sum + WEIGHT[s], 0);
    to = from + ((1 - from) * WEIGHT[stage]) / left;
  }
  at = Math.max(at, from + (to - from) * Math.min(1, Math.max(0, part)));
  return bar.stage === stage && bar.at === at ? bar : { stage, at, from, to };
};

const partOf = (c: Count | null): number => (c && c.all > 0 ? c.ready / c.all : 0);

/** Programs come in waves: a frame asks for what it shows, and the next for what that made room for. */
export interface Waves {
  /** Ready when the wave in hand began. */
  base: number;
  /** The part done by then, and now. */
  from: number;
  part: number;
}
export const NO_WAVES: Waves = { base: 0, from: 0, part: 0 };
/** A wave is this much of what is left: another may follow it. */
const WAVE = 0.6;

/** The part done with `c` programs ready. In a wave most are small and ready at once, and the last few take the time. */
export const nextWaves = ({ base, from, part }: Waves, c: Count): Waves => {
  const done = c.all > base ? (c.ready - base) / (c.all - base) : 0;
  const now = Math.max(part, from + (1 - from) * WAVE * Math.max(0, done) ** 2);
  return c.ready === c.all && c.all > base ? { base: c.all, from: now, part: now } : { base, from, part: now };
};

/** The part of a first picture that is done: the model in plain light is the first of it, the programs of the finished picture the rest. */
export const partOfView = (seen: boolean, programs: Waves): number => (seen ? 0.1 + 0.9 * programs.part : 0);

/** The part of the plants that is done: their packs are most of it on a slow line, then they are `built` (0 to 1), and the programs that draw them, asked for when all are here, are the rest. */
export const partOfPlants = (packs: Count | null, built: number, programs: Waves): number =>
  partOf(packs) * 0.5 + Math.min(1, built) * 0.25 + (packs && packs.ready === packs.all ? programs.part * 0.25 : 0);
