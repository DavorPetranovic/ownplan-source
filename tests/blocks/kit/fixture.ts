/**
 * Fixture format (design section 5.1): one port call per JSON file under
 * tests/fixtures/blocks/<block-id>/{real,harvest,robust,shrunk,captured}/.
 * The id is the path below the block folder without `.json`
 * (`<group>/<source>/<site>/<hash8>` for model fixtures,
 * `robust/<category>/<name>` for the robustness corpus).
 */
import type { Transform2D } from './geom/transform';

export type Tier = 's' | 'm' | 'l' | 'xl';
export const TIERS: readonly Tier[] = ['s', 'm', 'l', 'xl'];
export type SourceKind = 'model' | 'harvest' | 'generator' | 'captured' | 'hand';
export const GROUPS = ['real', 'harvest', 'robust', 'shrunk', 'captured'] as const;

/** The six equally weighted robustness categories (design 5.3, D11). */
export const CATEGORIES = ['degenerate', 'collinear', 'coincident', 'near-zero', 'survey', 'crossing'] as const;
export type Category = (typeof CATEGORIES)[number];

export interface FixtureSource {
  kind: SourceKind;
  /** Source group: the held-out split key (D25). */
  model?: string;
  file?: string;
  fileSha256?: string;
  cadd?: string;
  site?: string;
  op?: string;
  /** Generator fixtures: the generator, its seed and params (design 5.3). */
  generator?: string;
  seed?: number;
  params?: Record<string, unknown>;
}

export interface FixtureJson {
  fixture: 1;
  port: string;
  id: string;
  tier: Tier;
  tags: string[];
  source: FixtureSource;
  expect: 'ok' | 'may-fail';
  /** Caps the fixture needs: `flag` (must be true) or `flag=value`. */
  requires: string[];
  /** Independent truths only (area, volume, mustFail); never an engine's output. */
  truths: Record<string, unknown>;
  tolerance: { lengthMm?: number };
  /** { "<adapter id>": "<ref>" } => it.fails in strict mode. */
  knownDefect: Record<string, string>;
  /** Metamorphic copy: checked as out(T(x)) ~ T(out(x)) against the base fixture. */
  metamorphic?: { base: string; transform: Transform2D };
  input: unknown;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Structural problems of a parsed fixture (empty = valid). `relId` is its path id, when loaded from disk. */
export const fixtureErrors = (raw: unknown, relId?: string): string[] => {
  const e: string[] = [];
  if (!isObj(raw)) return ['not a JSON object'];
  if (raw.fixture !== 1) e.push(`fixture: ${String(raw.fixture)} (want 1)`);
  if (typeof raw.port !== 'string' || !/^[a-z0-9-]+@\d+$/.test(raw.port)) e.push(`port: ${String(raw.port)}`);
  if (typeof raw.id !== 'string' || !raw.id) e.push('id missing');
  else {
    if (relId !== undefined && raw.id !== relId) e.push(`id ${raw.id} does not match its path ${relId}`);
    if (!(GROUPS as readonly string[]).includes(raw.id.split('/')[0])) e.push(`id group ${raw.id.split('/')[0]} not in ${GROUPS.join('|')}`);
  }
  if (!(TIERS as readonly unknown[]).includes(raw.tier)) e.push(`tier: ${String(raw.tier)}`);
  if (!Array.isArray(raw.tags) || raw.tags.some((t) => typeof t !== 'string')) e.push('tags: want string[]');
  if (!isObj(raw.source) || typeof raw.source.kind !== 'string') e.push('source.kind missing');
  if (raw.expect !== 'ok' && raw.expect !== 'may-fail') e.push(`expect: ${String(raw.expect)}`);
  if (!Array.isArray(raw.requires)) e.push('requires: want string[]');
  if (!isObj(raw.truths)) e.push('truths: want object');
  if (!isObj(raw.tolerance)) e.push('tolerance: want object');
  if (!isObj(raw.knownDefect)) e.push('knownDefect: want object');
  if (raw.metamorphic !== undefined && (!isObj(raw.metamorphic) || typeof raw.metamorphic.base !== 'string' || !isObj(raw.metamorphic.transform)))
    e.push('metamorphic: want { base, transform }');
  if (!('input' in raw)) e.push('input missing');
  if (typeof raw.id === 'string' && raw.id.startsWith('robust/')) {
    const cat = raw.id.split('/')[1];
    if (!(CATEGORIES as readonly string[]).includes(cat)) e.push(`robust category ${cat} not in ${CATEGORIES.join('|')}`);
  }
  return e;
};

/** Robust category: the `cat:<x>` tag, else the second id segment of a robust fixture. */
export const categoryOf = (fx: Pick<FixtureJson, 'id' | 'tags'>): Category | null => {
  const tag = fx.tags.find((t) => t.startsWith('cat:'))?.slice(4);
  const c = tag ?? (fx.id.startsWith('robust/') ? fx.id.split('/')[1] : undefined);
  return c && (CATEGORIES as readonly string[]).includes(c) ? (c as Category) : null;
};

/** A cap requirement holds: `flag` needs caps[flag] === true; `flag=value` needs String(caps[flag]) === value. */
export const capHolds = (caps: object, req: string): boolean => {
  const c = caps as Record<string, unknown>;
  const eq = req.indexOf('=');
  if (eq < 0) return c[req] === true;
  return String(c[req.slice(0, eq)]) === req.slice(eq + 1);
};

const KEY_ORDER = ['fixture', 'port', 'id', 'tier', 'tags', 'source', 'expect', 'requires', 'truths', 'tolerance', 'knownDefect', 'metamorphic', 'input'];

/**
 * Fixture file text: keys in the spec's order, one key per line, compact
 * values; each top-level array inside `input` gets one element per line, so a
 * diff shows which piece changed. LF line endings, trailing newline.
 */
export const fixtureText = (fx: FixtureJson): string => {
  const o = fx as unknown as Record<string, unknown>;
  const lines: string[] = [];
  const keys = [...KEY_ORDER.filter((k) => o[k] !== undefined), ...Object.keys(o).filter((k) => !KEY_ORDER.includes(k) && o[k] !== undefined)];
  keys.forEach((k, i) => {
    const comma = i < keys.length - 1 ? ',' : '';
    const v = o[k];
    if (k === 'input' && isObj(v)) {
      const inner = Object.keys(v);
      lines.push(`  "input": {`);
      inner.forEach((ik, j) => {
        const c2 = j < inner.length - 1 ? ',' : '';
        const iv = v[ik];
        if (Array.isArray(iv) && iv.length > 0) {
          lines.push(`    ${JSON.stringify(ik)}: [`);
          iv.forEach((el, n) => lines.push(`      ${JSON.stringify(el)}${n < iv.length - 1 ? ',' : ''}`));
          lines.push(`    ]${c2}`);
        } else lines.push(`    ${JSON.stringify(ik)}: ${JSON.stringify(iv)}${c2}`);
      });
      lines.push(`  }${comma}`);
    } else lines.push(`  ${JSON.stringify(k)}: ${JSON.stringify(v)}${comma}`);
  });
  return `{\n${lines.join('\n')}\n}\n`;
};
