// @vitest-environment jsdom
/**
 * What's-New marker logic (src/ui/whatsnew.ts): which changelog entries count
 * as fresh for a given last-seen marker, and what marker a dismissal writes.
 * The WelcomeOverlay's boot decision rides entirely on these helpers:
 * null marker → new visitor (welcome tab), fresh entries → what's-new tab,
 * neither → no popup.
 */
import './ui/indexedDBStub'; // must load before @state/store (the command registry imports it)
import { describe, it, expect } from 'vitest';
import { WHATS_NEW, entriesSince, newestDate, type WhatsNewEntry } from '../src/ui/whatsnew';
import { MENU_ORDER, MENU_LABELS, commandsInMenu } from '../src/ui/commands';

const entries: WhatsNewEntry[] = [
  { date: '2026-07-19', title: 'C', body: '' },
  { date: '2026-07-15', title: 'B', body: '' },
  { date: '2026-07-15', title: 'B2', body: '' },
  { date: '2026-07-10', title: 'A', body: '' },
];

describe('whatsnew marker logic', () => {
  it('null marker (new visitor) yields every entry', () => {
    expect(entriesSince(entries, null)).toHaveLength(4);
  });

  it('returns only entries strictly newer than the marker', () => {
    expect(entriesSince(entries, '2026-07-15').map((e) => e.title)).toEqual(['C']);
    expect(entriesSince(entries, '2026-07-12').map((e) => e.title)).toEqual(['C', 'B', 'B2']);
  });

  it('up-to-date marker yields nothing — the overlay stays quiet', () => {
    expect(entriesSince(entries, '2026-07-19')).toHaveLength(0);
    expect(entriesSince(entries, '2026-08-01')).toHaveLength(0);
  });

  it('dismissal marker is the newest date regardless of entry order', () => {
    expect(newestDate(entries)).toBe('2026-07-19');
    expect(newestDate([...entries].reverse())).toBe('2026-07-19');
  });

  it('real changelog is well-formed: ISO dates, newest first, non-empty copy', () => {
    expect(WHATS_NEW.length).toBeGreaterThan(0);
    for (const e of WHATS_NEW) {
      expect(e.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(e.title.length).toBeGreaterThan(0);
      expect(e.body.length).toBeGreaterThan(0);
    }
    const dates = WHATS_NEW.map((e) => e.date);
    expect([...dates].sort().reverse()).toEqual(dates);
  });
});

/** A menu path in the copy: `Menu > Command` or `Menu > Group > Command`. */
const SEP = / [>▸] /g;
const plain = (label: string): string => label.replace(/…$/, '');
/**
 * Whether `text` starts with `label` as a whole name: the next character ends
 * the word, and no capitalised word follows (`Room Schedule` is not `Room`
 * followed by prose; copy goes on in lower case or with punctuation).
 */
const startsWithPhrase = (text: string, label: string): boolean =>
  text.startsWith(label) && !/[\w]/.test(text.charAt(label.length)) && !/^ [A-Z]/.test(text.slice(label.length));
/** Every command label in every menu, for the wrong-menu check. */
const allLabels = (): string[] => MENU_ORDER.flatMap((id) => commandsInMenu(id).map((c) => plain(c.label)));

/**
 * Every `A > B` path in an entry, checked against the command registry: A is a
 * menu, and B is a command in it, a group of it (the header in its dropdown),
 * or a group followed by `> command`. A path whose words name a longer command
 * of another menu (`Design > Room Schedule`) is in the wrong menu. Returns the
 * paths that do not resolve.
 */
const deadPaths = (text: string): string[] => {
  const dead: string[] = [];
  const consumed = new Set<number>();
  const labels = allLabels();
  for (const m of text.matchAll(SEP)) {
    const at = m.index!;
    if (consumed.has(at)) continue;
    const before = /(\S+)$/.exec(text.slice(0, at))?.[1] ?? '';
    const rest = text.slice(at + m[0].length);
    const menu = MENU_ORDER.find((id) => MENU_LABELS[id] === before);
    const cmds = menu ? commandsInMenu(menu) : [];
    const groups = [...new Set(cmds.map((c) => c.group).filter((g): g is string => !!g))];
    const viaGroup = groups.find((g) => {
      const tail = /^ [>▸] /.exec(rest.slice(g.length));
      return rest.startsWith(g) && tail && cmds.some((c) => c.group === g && startsWithPhrase(rest.slice(g.length + tail[0].length), plain(c.label)));
    });
    if (viaGroup) {
      consumed.add(at + m[0].length + viaGroup.length);
      continue;
    }
    const matched = [
      ...cmds.map((c) => plain(c.label)),
      ...groups.filter((g) => !/^ [>▸] /.test(rest.slice(g.length))),
    ].filter((name) => startsWithPhrase(rest, name));
    const longest = Math.max(0, ...matched.map((name) => name.length));
    const wrongMenu = labels.some((l) => l.length > longest && rest.startsWith(l) && !/[\w]/.test(rest.charAt(l.length)));
    if (matched.length === 0 || wrongMenu) dead.push(`${before}${m[0]}${rest.slice(0, 40)}`);
  }
  return dead;
};

describe('whatsnew copy', () => {
  it('finds a dead path and passes a live one (the checker itself)', () => {
    expect(deadPaths('Use File > Export IFC to save.')).toEqual([]);
    expect(deadPaths('Open Options > Resources > Wall Types… now.')).toEqual([]);
    expect(deadPaths('Document > Schedules lists them.')).toEqual([]);
    expect(deadPaths('Options > Resources > Nothing here')).toHaveLength(2);
    expect(deadPaths('Project > New > Starter doors')).toHaveLength(2);
    expect(deadPaths('Window > Requests')).toHaveLength(1);
  });

  it('flags a command named under the wrong menu, and a group header followed by a made-up command', () => {
    // Each starts with a shorter label (Room, Roof, Wall) or a group header (Export) of the named menu.
    expect(deadPaths('Design > Room Schedule')).toHaveLength(1);
    expect(deadPaths('Design > Roof Plan')).toHaveLength(1);
    expect(deadPaths('Design > Wall Types')).toHaveLength(1);
    expect(deadPaths('File > Export Everything')).toHaveLength(1);
  });

  it('names only menu paths that exist in the command registry', () => {
    const dead = WHATS_NEW.flatMap((e) => deadPaths(`${e.title}. ${e.body}`).map((p) => `${e.title}: ${p}`));
    expect(dead).toEqual([]);
  });

  it('keeps each entry to two short sentences', () => {
    const long = WHATS_NEW.filter((e) => {
      const sentences = e.body.split(/(?<=[.!?])\s+(?=[A-Z0-9])/).filter((s) => s.trim());
      return sentences.length > 2 || e.body.split(/\s+/).length > 40;
    }).map((e) => e.title);
    expect(long).toEqual([]);
  });
});
