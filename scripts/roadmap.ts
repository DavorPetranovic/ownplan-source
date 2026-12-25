/**
 * Work off the roadmap (src/ui/roadmap.json, rules in src/ui/roadmap.ts).
 *
 *   npm run roadmap -- next                    what can start now, by start date
 *   npm run roadmap -- show <id>               one item in full
 *   npm run roadmap -- list                    every item
 *   npm run roadmap -- status <id> <status> [--pr N] [--on YYYY-MM-DD]
 *       planned | active | blocked | done | dropped; edits the file in place
 *       (status, prs, doneOn), so commit it with the work it records.
 *   npm run roadmap -- check [--overdue] [--on YYYY-MM-DD]
 *       validate the file (exit 1 on a broken rule) and list the open items past their end
 *       date today; --overdue exits 3 on such an item (the weekly health check, never CI)
 *
 * `--file <path>` works on another copy of the file (the tests use it).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ROADMAP_PATH,
  describeItem,
  describeLine,
  formatRoadmap,
  isoToday,
  nextItems,
  overdueItems,
  setStatus,
  validateRoadmap,
  type RoadmapFile,
  type RoadmapStatus,
} from '../src/ui/roadmap';

const USAGE = `usage: npm run roadmap -- <next | list | check [--overdue] | show <id> | status <id> <status> [--pr N] [--on YYYY-MM-DD]> [--file <path>]`;

const fail = (msg: string): never => {
  console.error(msg);
  process.exit(1);
};

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith('--')) fail(`${name} needs a value\n${USAGE}`);
  args.splice(i, 2);
  return v;
};

const file = resolve(opt('--file') ?? ROADMAP_PATH);
const prArg = opt('--pr');
const onArg = opt('--on');
const overdue = args.includes('--overdue');
if (overdue) args.splice(args.indexOf('--overdue'), 1);
const [cmd, ...rest] = args;

const load = (): RoadmapFile => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as RoadmapFile;
  } catch (e) {
    return fail(`cannot read ${file}: ${(e as Error).message}`);
  }
};

const data = load();
const find = (id: string | undefined) => {
  if (!id) fail(USAGE);
  const it = data.items.find((x) => x.id === id || x.id.toLowerCase() === id!.toLowerCase());
  return it ?? fail(`no roadmap item "${id}"; ids: ${data.items.map((x) => x.id).join(', ')}`);
};

switch (cmd) {
  case 'next': {
    const today = isoToday();
    const items = nextItems(data);
    console.log(`Roadmap ${file.replace(/\\/g, '/').split('/').slice(-3).join('/')}, plan as of ${data.asOf}, today ${today}`);
    console.log(`${items.length} item(s) can start now (dependencies done):\n`);
    for (const it of items) {
      console.log(describeLine(it) + (it.end < today ? '  [LATE]' : ''));
      if (it.decision) console.log(`${' '.repeat(21)}waits on a decision by the owner: ${it.decision}`);
    }
    const decisions = data.items.filter((it) => it.decision && (it.status === 'planned' || it.status === 'blocked'));
    if (decisions.length) {
      console.log('\nDecisions waiting on the owner (the item cannot start before it):');
      for (const it of decisions) console.log(`${it.id.padEnd(20)} by ${it.start}  ${it.decision}`);
    }
    const blocked = data.items.filter((it) => it.status === 'blocked');
    if (blocked.length) {
      console.log('\nBlocked:');
      for (const it of blocked) console.log(describeLine(it));
    }
    break;
  }
  case 'list':
    for (const it of [...data.items].sort((a, b) => a.start.localeCompare(b.start))) console.log(describeLine(it));
    break;
  case 'show':
    console.log(describeItem(find(rest[0]), data));
    break;
  case 'check': {
    const errors = validateRoadmap(data);
    if (errors.length) fail(errors.join('\n'));
    console.log(`roadmap valid: ${data.items.length} items`);
    const today = onArg ?? isoToday();
    const late = overdueItems(data, today);
    if (!late.length) break;
    const msg = `${late.length} open item(s) past their end date on ${today}:\n${late.map(describeLine).join('\n')}`;
    // Lateness breaks no rule: only --overdue (the weekly health check) fails on it, with exit 3.
    if (!overdue) console.log(msg);
    else {
      console.error(msg);
      process.exit(3);
    }
    break;
  }
  case 'status': {
    const it = find(rest[0]);
    const status = rest[1] as RoadmapStatus | undefined;
    if (!status) fail(USAGE);
    let next: RoadmapFile;
    try {
      next = setStatus(data, it.id, {
        status: status!,
        pr: prArg === undefined ? undefined : Number(prArg),
        on: onArg,
      });
    } catch (e) {
      next = fail((e as Error).message);
    }
    const errors = validateRoadmap(next);
    if (errors.length) fail(`not written, the result breaks the roadmap rules:\n${errors.join('\n')}`);
    writeFileSync(file, formatRoadmap(next), 'utf8');
    console.log(describeItem(next.items.find((x) => x.id === it.id)!, next));
    console.log(`\nwritten ${file}; commit it with the work it records.`);
    break;
  }
  default:
    fail(USAGE);
}
