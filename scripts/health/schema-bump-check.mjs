// Schema bump check: a change to the saved model's top-level keys must raise
// SCHEMA_VERSION, or an older build opens the newer file and its next save
// loses data without a warning.
// usage: node scripts/health/schema-bump-check.mjs [base ref]
//        (run from the repo root, after npm ci and a git fetch of the base ref)
// With no ref: origin/main; on GitHub the push's previous tip, or a pull
// request's target branch (checkout with fetch-depth: 0 so both are there).
// Compares the working tree with the merge base of HEAD and the base ref.
// Exit 0: no key change, or SCHEMA_VERSION rose above the base's. Exit 1: a
// key change without a bump, or a source this script can no longer read.
// Only keys count: comments, formatting and behaviour fixes pass.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

export const TYPES_FILE = 'src/core/types.ts';
export const SERIALIZE_FILE = 'src/core/persistence/serialize.ts';

const parse = (text) => ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true);

const find = (node, test) => {
  if (test(node)) return node;
  let hit = null;
  ts.forEachChild(node, (c) => {
    hit ??= find(c, test);
  });
  return hit;
};

const printer = ts.createPrinter({ removeComments: true });
/** A node's text without comments, in the printer's own formatting. */
const plain = (node, sf) => printer.printNode(ts.EmitHint.Unspecified, node, sf).replace(/["']/g, "'").replace(/\s+/g, ' ').trim();

const nameOf = (n) => (n && (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) ? n.text : null);

/**
 * The members of `interface SceneModel` in a types.ts text: key -> its type
 * (with `?` in front when the key is optional). Null when there is none.
 */
export const sceneModelMembers = (typesText) => {
  const sf = parse(typesText);
  const decl = find(sf, (n) => ts.isInterfaceDeclaration(n) && n.name.text === 'SceneModel');
  if (!decl) return null;
  const out = new Map();
  for (const m of decl.members) {
    const key = nameOf(m.name);
    if (key === null) return null;
    out.set(key, `${m.questionToken ? '?' : ''}${m.type ? plain(m.type, sf) : ''}`);
  }
  for (const h of decl.heritageClauses ?? []) out.set(plain(h, sf), '');
  return out;
};

/**
 * The top-level keys the load writes: the properties of `const model:
 * SceneModel = { ... }` in normalizeModel, those of a conditional spread
 * (`...(m.x ? { x: m.x } : {})`) included. Null when it is not there.
 */
export const serializeKeys = (serializeText) => {
  const sf = parse(serializeText);
  const fn = find(sf, (n) => ts.isVariableDeclaration(n) && nameOf(n.name) === 'normalizeModel');
  const decl = fn && find(fn, (n) => ts.isVariableDeclaration(n) && nameOf(n.name) === 'model' && !!n.initializer && ts.isObjectLiteralExpression(n.initializer));
  if (!decl) return null;
  const keys = new Set();
  // The object literals a spread expression can give: itself, or a branch of it.
  const literals = (e) => {
    if (ts.isParenthesizedExpression(e)) return literals(e.expression);
    if (ts.isObjectLiteralExpression(e)) return [e];
    if (ts.isConditionalExpression(e)) return [...literals(e.whenTrue), ...literals(e.whenFalse)];
    if (ts.isBinaryExpression(e)) return [...literals(e.left), ...literals(e.right)];
    return [];
  };
  const add = (obj) => {
    for (const p of obj.properties) {
      if (ts.isSpreadAssignment(p)) for (const o of literals(p.expression)) add(o);
      else {
        const k = nameOf(p.name);
        if (k !== null) keys.add(k);
      }
    }
  };
  add(decl.initializer);
  return keys;
};

/** SCHEMA_VERSION in a types.ts text, or NaN. */
export const schemaVersion = (typesText) => Number(/export const SCHEMA_VERSION = (\d+)/.exec(typesText)?.[1] ?? NaN);

/** What changed between two sources' saved keys, one line each. */
export const keyChanges = (base, head) => {
  const out = [];
  const a = sceneModelMembers(base.types);
  const b = sceneModelMembers(head.types);
  for (const [k, t] of b) {
    if (!a.has(k)) out.push(`SceneModel gained "${k}"`);
    else if (a.get(k) !== t) out.push(`SceneModel "${k}" changed type`);
  }
  for (const k of a.keys()) if (!b.has(k)) out.push(`SceneModel lost "${k}"`);
  const c = serializeKeys(base.serialize);
  const d = serializeKeys(head.serialize);
  for (const k of d) if (!c.has(k)) out.push(`normalizeModel now writes "${k}"`);
  for (const k of c) if (!d.has(k)) out.push(`normalizeModel no longer writes "${k}"`);
  return out;
};

/**
 * The check. Each source is `{ types, serialize }` texts; `base` is where the
 * work started (the merge base), `tip` the base ref itself (default: `base`).
 * `errors` is empty when it passes.
 */
export const checkSchemaBump = ({ base, tip = base, head }) => {
  const errors = [];
  for (const [label, src] of [['base', base], ['base ref', tip], ['this tree', head]]) {
    if (!sceneModelMembers(src.types)) errors.push(`no "interface SceneModel" with plain keys in ${TYPES_FILE} (${label}): update scripts/health/schema-bump-check.mjs`);
    if (!serializeKeys(src.serialize)) errors.push(`no "const model: SceneModel = { ... }" in normalizeModel, ${SERIALIZE_FILE} (${label}): update scripts/health/schema-bump-check.mjs`);
    if (!Number.isFinite(schemaVersion(src.types))) errors.push(`no SCHEMA_VERSION in ${TYPES_FILE} (${label})`);
  }
  if (errors.length) return { errors, changes: [], from: NaN, to: NaN };
  const from = Math.max(schemaVersion(base.types), schemaVersion(tip.types));
  const to = schemaVersion(head.types);
  const changes = keyChanges(base, head);
  // A tree that reads as the base ref's tip added nothing of its own.
  if (changes.length && to <= from && keyChanges(tip, head).length)
    errors.push(`${changes.join('; ')}, but SCHEMA_VERSION is ${to} and the base has ${from}. Raise it in ${TYPES_FILE} above ${from}, with a "// v${from + 1}:" line.`);
  return { errors, changes, from, to };
};

/**
 * The base ref when none is named. On GitHub a push's origin/main is the
 * pushed commit itself, so the push's previous tip (`before` in the event) is
 * the base; a pull request compares with its target branch. Null: a first push
 * with no previous tip. `readEvent` returns the event JSON text.
 */
export const defaultBase = (env, readEvent) => {
  if (env.GITHUB_EVENT_NAME === 'pull_request' && env.GITHUB_BASE_REF) return `origin/${env.GITHUB_BASE_REF}`;
  if (env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_EVENT_PATH) {
    const before = JSON.parse(readEvent(env.GITHUB_EVENT_PATH)).before;
    return before && !/^0+$/.test(before) ? before : null;
  }
  return 'origin/main';
};

const main = (named) => {
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 256e6, stdio: ['ignore', 'pipe', 'ignore'] });
  const ref = named ?? defaultBase(process.env, (p) => fs.readFileSync(p, 'utf8'));
  if (ref === null) {
    console.log('schema-bump-check: a first push, no previous tip to compare with');
    return 0;
  }
  if (process.env.GITHUB_ACTIONS) {
    // In CI the tree is the commit under test: a base equal to it checks nothing.
    let same = false;
    try {
      same = git('rev-parse', `${ref}^{commit}`).trim() === git('rev-parse', 'HEAD').trim();
    } catch {
      // An unknown ref fails below, with its own line.
    }
    if (same) {
      console.error(`schema-bump-check: the base "${ref}" is the commit under test, so nothing is compared. On a push, pass the previous tip (github.event.before), or name no ref.`);
      return 1;
    }
  }
  const at = (r) => ({ types: git('show', `${r}:${TYPES_FILE}`), serialize: git('show', `${r}:${SERIALIZE_FILE}`) });
  const fail = (line) => {
    console.error(`schema-bump-check: ${line}`);
    return 1;
  };
  let tip;
  try {
    tip = at(ref);
  } catch {
    return fail(`cannot read ${TYPES_FILE} at "${ref}" (fetch it first)`);
  }
  let base = tip;
  try {
    // No merge base in a shallow clone: the ref itself is the base then.
    base = at(git('merge-base', ref, 'HEAD').trim());
  } catch {
    console.log(`schema-bump-check: no merge base with ${ref}, comparing with ${ref} itself`);
  }
  const head = { types: fs.readFileSync(TYPES_FILE, 'utf8'), serialize: fs.readFileSync(SERIALIZE_FILE, 'utf8') };
  const r = checkSchemaBump({ base, tip, head });
  for (const e of r.errors) fail(e);
  if (r.errors.length) return 1;
  console.log(`schema-bump-check: ok (${r.changes.length ? `${r.changes.join('; ')}; SCHEMA_VERSION ${r.from} -> ${r.to}` : `no saved key changed, SCHEMA_VERSION ${r.to}`})`);
  return 0;
};

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = main(process.argv[2]);
