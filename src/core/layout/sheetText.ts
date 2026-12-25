/**
 * Text fields on sheets (DM-33, R-10 A): one field list, always written in
 * double braces, with the older names still printing. A sheet template's
 * text, a drawing title and (S9) an issue file name all resolve through
 * {@link sheetTextResolver}, highest first:
 *
 * 1. built-in sheet and drawing tokens (Sheet Number, Sheet Name, Scale, ...);
 * 2. the sheet's own `fields`;
 * 3. its sheet group chain's `fields` (the nearest group wins);
 * 4. the issue context while publishing (purpose, set, date), blank otherwise;
 * 5. project information (Project Name, Address, ...).
 *
 * This keeps today's rule that layout tokens win over project-information
 * names (`resolveAutotext`'s `extra`). Matching stays trimmed and
 * case-insensitive. A field the sheet's template declares
 * (`templateFieldTokens`) and nothing fills prints blank, like an empty
 * built-in; any other unknown token prints verbatim so a typo shows.
 */
import type { Id, PaperSize, SceneModel, Sheet } from '../types';
import { resolveAutotext } from '../annotation/autotext';
import { scaleLabel } from '../paper/scale';
import { sheetNumberOf } from '../doc/numbering';
import { viewScaleOf } from '../doc/viewSettings';
import { drawingScaleOf } from './drawings';

/** The publish context an issue passes (S9); absent outside a publish. */
export interface IssueTextContext {
  purpose?: string;
  /** The issue set's name. */
  setName?: string;
  /** Issue date, ISO `YYYY-MM-DD`. */
  date?: string;
  /** The sheet's revision in this issue (the newest issue holding it). */
  revision?: string;
  /** That revision's date, as printed. */
  revisionDate?: string;
}

/** One built-in token: its name inside the braces and the older names that still print. */
export interface BuiltInTextField {
  token: string;
  scope: 'sheet' | 'group' | 'drawing' | 'issue';
  aliases?: string[];
}

/** The built-in tokens (§3.2.5's list, the ones Ownplan can compute today). */
export const BUILT_IN_TEXT_FIELDS: readonly BuiltInTextField[] = [
  { token: 'Sheet Number', scope: 'sheet', aliases: ['Layout Number'] },
  { token: 'Sheet Name', scope: 'sheet', aliases: ['Layout Name', 'Sheet Title'] },
  { token: 'Sheet Size', scope: 'sheet' },
  { token: 'Sheet Group', scope: 'group' },
  { token: 'Scale', scope: 'drawing' },
  { token: 'Scales', scope: 'sheet' },
  { token: 'Drawing Number', scope: 'drawing' },
  { token: 'Drawing Title', scope: 'drawing' },
  { token: 'Revision', scope: 'issue' },
  { token: 'Revision Date', scope: 'issue' },
  { token: 'Issue Purpose', scope: 'issue' },
  { token: 'Issue Set', scope: 'issue' },
  { token: 'Issue Date', scope: 'issue' },
];

/**
 * Project-information names that answer to a second name (R-10 A, DM-64):
 * each pair is [new name, older name]. Either spelling prints the one entry
 * the project holds, so renamed fields keep old title blocks printing.
 */
export const PROJECT_FIELD_ALIASES: readonly [string, string][] = [
  ['Address', 'Project Address'],
  ['Designer', 'Architect'],
];

const norm = (s: string) => s.trim().toLowerCase();

const BUILT_IN_NAMES = new Set(
  BUILT_IN_TEXT_FIELDS.flatMap((f) => [f.token, ...(f.aliases ?? [])]).map(norm),
);

/** Whether a token name is a built-in (or one of its aliases); `Issue Date:FORMAT` counts. */
export const isBuiltInToken = (name: string): boolean => BUILT_IN_NAMES.has(norm(name.split(':')[0]));

/** Every `{{token}}` name in a text, in order, once each. */
export const tokensIn = (raw: string): string[] => {
  const out: string[] = [];
  for (const m of raw.matchAll(/\{\{([^}]+)\}\}/g)) {
    const t = m[1].trim();
    if (t && !out.some((o) => norm(o) === norm(t))) out.push(t);
  }
  return out;
};

/**
 * The fields a sheet template exposes for its sheets to fill (UI-75): every
 * token in its text that is neither a built-in nor a project-information
 * field (aliases included), e.g. Status, Drawn, Checked.
 */
export const templateFieldTokens = (template: SceneModel, host: SceneModel): string[] => {
  const project = new Set(Object.values(host.projectInfo).map((e) => norm(e.name)));
  for (const [a, b] of PROJECT_FIELD_ALIASES) {
    if (project.has(norm(a)) || project.has(norm(b))) {
      project.add(norm(a));
      project.add(norm(b));
    }
  }
  const out: string[] = [];
  for (const a of Object.values(template.annotations)) {
    if (a.kind !== 'text') continue;
    for (const t of tokensIn(a.text)) {
      if (isBuiltInToken(t) || project.has(norm(t)) || out.some((o) => norm(o) === norm(t))) continue;
      out.push(t);
    }
  }
  return out;
};

/** Format an ISO date with a `YYYY` / `YY` / `MM` / `DD` pattern (Issue Date:FORMAT); default `YYYY-MM-DD`. */
export const formatIssueDate = (iso: string, pattern = 'YYYY-MM-DD'): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const [, y, mo, d] = m;
  return pattern.replace(/YYYY|YY|MM|DD/g, (k) => (k === 'YYYY' ? y : k === 'YY' ? y.slice(2) : k === 'MM' ? mo : d));
};

/** A sheet's group chain, outermost first (cycle-safe). */
const groupChain = (host: SceneModel, groupId?: Id): Id[] => {
  const out: Id[] = [];
  let id = groupId;
  while (id && host.sheetGroups[id] && !out.includes(id)) {
    out.unshift(id);
    id = host.sheetGroups[id].parentId;
  }
  return out;
};

/** What a drawing passes when its own tokens resolve (a drawing title, later). */
export interface DrawingTextContext {
  number: string;
  title: string;
  scale: number | null;
}

/** What a sheet's text resolves against beyond the host and the sheet. */
export interface SheetTextContext {
  sheetNumber?: number | string;
  issue?: IssueTextContext;
  drawing?: DrawingTextContext;
  /**
   * The sheet's template model: the fields it declares print blank until a
   * sheet, a group or the project fills them (an unset Status prints nothing,
   * never `{{Status}}`).
   */
  template?: SceneModel | null;
}

/**
 * The token values for one sheet, merged lowest first (the template's
 * declared fields as blanks, issue context, group fields, sheet fields,
 * built-ins) so the higher layers win; project information sits under them
 * all inside `resolveAutotext`, so a declared blank never hides a project value.
 */
export const sheetTextTokens = (
  host: SceneModel,
  sheet: Sheet,
  size: PaperSize,
  ctx: SheetTextContext = {},
): Record<string, string> => {
  const out: Record<string, string> = {};
  const put = (k: string, v: string) => {
    out[k] = v;
  };
  // Declared template fields, blank until filled. templateFieldTokens already
  // leaves out project-information names, so these never shadow a project value.
  if (ctx.template) for (const t of templateFieldTokens(ctx.template, host)) put(t, '');
  // 5 (aliases): the other spelling of a project field the project holds.
  const project = new Map(Object.values(host.projectInfo).map((e) => [norm(e.name), e.value]));
  for (const [a, b] of PROJECT_FIELD_ALIASES) {
    if (!project.has(norm(a)) && project.has(norm(b))) put(a, project.get(norm(b))!);
    if (!project.has(norm(b)) && project.has(norm(a))) put(b, project.get(norm(a))!);
  }
  // 4: the issue context (blank outside a publish).
  const issue = ctx.issue ?? {};
  put('Issue Purpose', issue.purpose ?? '');
  put('Issue Set', issue.setName ?? '');
  put('Issue Date', issue.date ? formatIssueDate(issue.date) : '');
  // 3 and 2: the group chain's fields, then the sheet's own.
  for (const gid of groupChain(host, sheet.groupId)) Object.assign(out, host.sheetGroups[gid].fields ?? {});
  Object.assign(out, sheet.fields ?? {});
  // 1: built-ins, last so nothing overrides them.
  const views = Object.values(sheet.viewports);
  const scales = views
    .map((vp) => drawingScaleOf(host, sheet, vp))
    .filter((s): s is number => typeof s === 'number');
  // {{Scale}} keeps today's rule (the first drawing's scale, "1:100"), so
  // existing title blocks print unchanged; {{Scales}} lists them with the paper.
  const firstView = views.map((vp) => host.views[vp.viewId]).find(Boolean);
  const distinct = [...new Set(scales)].sort((a, b) => a - b);
  const number = String(ctx.sheetNumber ?? sheetNumberOf(host, sheet));
  for (const [k, v] of [
    ['Sheet Number', number],
    ['Layout Number', number],
    ['Sheet Name', sheet.name],
    ['Layout Name', sheet.name],
    ['Sheet Title', sheet.name],
    ['Sheet Size', size],
    ['Sheet Group', groupChain(host, sheet.groupId).map((g) => host.sheetGroups[g].name).join(' / ')],
    ['Scale', firstView ? scaleLabel(viewScaleOf(firstView, host)) : ''],
    ['Scales', distinct.length ? `${distinct.map(scaleLabel).join(', ')} @ ${size}` : ''],
    ['Drawing Number', ctx.drawing?.number ?? ''],
    ['Drawing Title', ctx.drawing?.title ?? ''],
    ['Revision', issue.revision ?? ''],
    ['Revision Date', issue.revisionDate ?? ''],
  ] as [string, string][])
    put(k, v);
  return out;
};

/**
 * The resolver for one sheet's text (template text, a drawing title, a file
 * name). `{{Issue Date:FORMAT}}` formats the issue date; outside a publish it
 * prints nothing, like every issue token.
 */
export const sheetTextResolver = (
  host: SceneModel,
  sheet: Sheet,
  size: PaperSize,
  ctx: SheetTextContext = {},
): ((raw: string) => string) => {
  const tokens = sheetTextTokens(host, sheet, size, ctx);
  return (raw: string) => {
    if (!raw || !raw.includes('{{')) return raw;
    const dated = raw.replace(/\{\{\s*Issue Date\s*:\s*([^}]*)\}\}/gi, (_w, fmt: string) =>
      ctx.issue?.date ? formatIssueDate(ctx.issue.date, fmt.trim() || undefined) : '',
    );
    return resolveAutotext(host, dated, tokens);
  };
};
