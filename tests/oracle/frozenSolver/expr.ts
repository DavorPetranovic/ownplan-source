/**
 * FROZEN ORACLE COPY (incremental scale, stage 3 review fix). Do not edit.
 *
 * Verbatim copy of src/core/expr.ts at stream/scale f1af428d. The frozen solver
 * (./resolve.ts) reads link distances, fillet radii and variable values
 * through this copy, so a later cache or memo in the live value functions
 * (stage 6, stage 10) cannot feed the same stale value to the oracle and the
 * store. Its content hash is pinned by tests/oracle/frozenResolve.test.ts.
 */
/**
 * Tiny, safe arithmetic expression engine for {@link Variable} formulas (v53).
 *
 * No `eval`, no globals — a recursive-descent parser over a fixed grammar plus a
 * small **function registry** (extensible: add trig etc. by extending
 * {@link FUNCTIONS}). Expressions are stored in an *id-tokenised* source form —
 * references are `@<id>` (a sibling variable or a global parameter id) — so
 * renaming a variable never breaks a formula. The UI authors by name and
 * displays by name via {@link compileExpr} / {@link displayExpr}.
 *
 *   grammar:  expr   := add
 *             add    := mul (('+' | '-') mul)*
 *             mul    := unary (('*' | '/') unary)*
 *             unary  := '-' unary | primary
 *             primary:= number | '@' id | ident '(' args? ')' | '(' expr ')'
 *             args   := expr (',' expr)*
 */

export type ExprNode =
  | { kind: 'num'; value: number }
  | { kind: 'ref'; id: string }
  | { kind: 'unary'; op: '-'; arg: ExprNode }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/'; left: ExprNode; right: ExprNode }
  | { kind: 'call'; fn: string; args: ExprNode[] };

/**
 * A callable in a formula: implementation, arity (`null` = variadic ≥1), and
 * self-documenting metadata (surfaced by the formula help popup — keep it filled
 * in when adding a function so the docs stay in sync).
 */
export interface FnSpec {
  arity: number | null;
  apply: (args: number[]) => number;
  /** Call signature, e.g. `clamp(x, lo, hi)`. */
  signature: string;
  /** One-line description. */
  summary: string;
  /** Longer explanation with a worked example. */
  detail: string;
}

/**
 * The functions a formula may call. Extend this map to add more (e.g. trig) —
 * the parser needs no change (arity + metadata included). Kept lean for now.
 */
export const FUNCTIONS: Record<string, FnSpec> = {
  min: {
    arity: null,
    apply: (a) => Math.min(...a),
    signature: 'min(a, b, …)',
    summary: 'The smallest of its arguments.',
    detail:
      'Returns the minimum of two or more values. Ideal for a ceiling that must not exceed the smallest of several dimensions — e.g. a corner radius that can never pass half of the shorter side: max = min([Height], [Radius]) / 2.',
  },
  max: {
    arity: null,
    apply: (a) => Math.max(...a),
    signature: 'max(a, b, …)',
    summary: 'The largest of its arguments.',
    detail:
      'Returns the maximum of two or more values. Useful for a floor that must be at least the largest of several inputs — e.g. min = max(50, [Wall] * 0.1) keeps a value at least 50, or 10% of the wall, whichever is larger.',
  },
  clamp: {
    arity: 3,
    apply: ([x, lo, hi]) => Math.min(Math.max(x, lo), hi),
    signature: 'clamp(x, lo, hi)',
    summary: 'Constrain x to the range [lo, hi].',
    detail:
      'Returns x limited to between lo and hi: below lo it becomes lo, above hi it becomes hi. Equivalent to min(max(x, lo), hi). Example: clamp([Rounding], 0, [Height] / 2) folds a value into a valid span in one call.',
  },
  round: {
    arity: 1,
    apply: ([x]) => Math.round(x),
    signature: 'round(x)',
    summary: 'The nearest whole number.',
    detail:
      'Rounds x to the nearest integer (halves round up: round(2.5) = 3). Handy for snapping a computed dimension to whole millimetres — e.g. round([Height] / 3).',
  },
  floor: {
    arity: 1,
    apply: ([x]) => Math.floor(x),
    signature: 'floor(x)',
    summary: 'The whole number at or below x.',
    detail:
      'Rounds x down to an integer: floor(2.9) = 2, floor(-0.5) = -1. Useful for a count that must never overshoot, e.g. the number of glazing bars that fit: floor([Width] / 400).',
  },
  ceil: {
    arity: 1,
    apply: ([x]) => Math.ceil(x),
    signature: 'ceil(x)',
    summary: 'The whole number at or above x.',
    detail:
      'Rounds x up to an integer: ceil(2.1) = 3. Useful for a count that must cover a length, e.g. ceil([Width] / 600) panels.',
  },
  abs: {
    arity: 1,
    apply: ([x]) => Math.abs(x),
    signature: 'abs(x)',
    summary: 'The size of x without its sign.',
    detail: 'Returns x with any minus sign removed: abs(-30) = 30. Example: abs([Open Angle]) for a swing that may be entered either way.',
  },
  sin: {
    arity: 1,
    apply: ([x]) => Math.sin((x * Math.PI) / 180),
    signature: 'sin(deg)',
    summary: 'Sine of an angle in degrees.',
    detail:
      'Takes the angle in degrees: sin(30) = 0.5. Example: the reach of a leaf opened by [Open Angle] is [Width] * sin([Open Angle]).',
  },
  cos: {
    arity: 1,
    apply: ([x]) => Math.cos((x * Math.PI) / 180),
    signature: 'cos(deg)',
    summary: 'Cosine of an angle in degrees.',
    detail: 'Takes the angle in degrees: cos(60) = 0.5. Example: [Width] * cos([Open Angle]) is the leaf run along the wall.',
  },
  sqrt: {
    arity: 1,
    apply: ([x]) => Math.sqrt(x),
    signature: 'sqrt(x)',
    summary: 'Square root of x.',
    detail:
      'Returns the square root of x (no result below 0). Example: the length of a door brace is sqrt([Run] * [Run] + [Rise] * [Rise]).',
  },
};

// --- Tokeniser -----------------------------------------------------------

type Tok =
  | { t: 'num'; v: number }
  | { t: 'id'; v: string }
  | { t: 'ref'; v: string }
  | { t: 'op'; v: '+' | '-' | '*' | '/' }
  | { t: 'lp' }
  | { t: 'rp' }
  | { t: 'comma' };

/** Split source into tokens, or null on an illegal character. */
const tokenize = (src: string): Tok[] | null => {
  const toks: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
    if (c === '@') {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
      if (j === i + 1) return null; // bare '@'
      toks.push({ t: 'ref', v: src.slice(i + 1, j) });
      i = j;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < n && /[0-9.]/.test(src[j])) j++;
      const v = Number(src.slice(i, j));
      if (!Number.isFinite(v)) return null;
      toks.push({ t: 'num', v });
      i = j;
      continue;
    }
    if (c === '[') {
      // Bracketed name — for variable/parameter names containing spaces.
      const end = src.indexOf(']', i + 1);
      if (end === -1) return null;
      toks.push({ t: 'id', v: src.slice(i + 1, end).trim() });
      i = end + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
      toks.push({ t: 'id', v: src.slice(i, j) });
      i = j;
      continue;
    }
    if (c === '+' || c === '-' || c === '*' || c === '/') { toks.push({ t: 'op', v: c }); i++; continue; }
    if (c === '(') { toks.push({ t: 'lp' }); i++; continue; }
    if (c === ')') { toks.push({ t: 'rp' }); i++; continue; }
    if (c === ',') { toks.push({ t: 'comma' }); i++; continue; }
    return null; // illegal character
  }
  return toks;
};

// --- Parser --------------------------------------------------------------

class ParseError extends Error {}

const parseTokens = (toks: Tok[]): ExprNode => {
  let pos = 0;
  const peek = () => toks[pos];
  const next = () => toks[pos++];

  const parseArgs = (): ExprNode[] => {
    const args: ExprNode[] = [];
    if (peek()?.t === 'rp') return args;
    args.push(parseAdd());
    while (peek()?.t === 'comma') { next(); args.push(parseAdd()); }
    return args;
  };

  const parsePrimary = (): ExprNode => {
    const tk = next();
    if (!tk) throw new ParseError('unexpected end');
    if (tk.t === 'num') return { kind: 'num', value: tk.v };
    if (tk.t === 'ref') return { kind: 'ref', id: tk.v };
    if (tk.t === 'lp') {
      const e = parseAdd();
      if (next()?.t !== 'rp') throw new ParseError('missing )');
      return e;
    }
    if (tk.t === 'id') {
      if (next()?.t !== 'lp') throw new ParseError(`'${tk.v}' is not a function`);
      const args = parseArgs();
      if (next()?.t !== 'rp') throw new ParseError('missing )');
      return { kind: 'call', fn: tk.v, args };
    }
    throw new ParseError('unexpected token');
  };

  const parseUnary = (): ExprNode => {
    const tk = peek();
    if (tk?.t === 'op' && tk.v === '-') { next(); return { kind: 'unary', op: '-', arg: parseUnary() }; }
    return parsePrimary();
  };

  const parseMul = (): ExprNode => {
    let left = parseUnary();
    for (;;) {
      const tk = peek();
      if (tk?.t === 'op' && (tk.v === '*' || tk.v === '/')) { next(); left = { kind: 'binary', op: tk.v, left, right: parseUnary() }; }
      else return left;
    }
  };

  const parseAdd = (): ExprNode => {
    let left = parseMul();
    for (;;) {
      const tk = peek();
      if (tk?.t === 'op' && (tk.v === '+' || tk.v === '-')) { next(); left = { kind: 'binary', op: tk.v, left, right: parseMul() }; }
      else return left;
    }
  };

  const node = parseAdd();
  if (pos !== toks.length) throw new ParseError('trailing input');
  return node;
};

/** Parse an id-tokenised source. Returns the AST, or null on any syntax error. */
const parseCache = new Map<string, ExprNode | null>();
export const parseExpr = (src: string): ExprNode | null => {
  if (parseCache.has(src)) return parseCache.get(src)!;
  let out: ExprNode | null = null;
  const toks = tokenize(src);
  if (toks && toks.length > 0) {
    try { out = parseTokens(toks); } catch { out = null; }
  }
  parseCache.set(src, out);
  return out;
};

// --- Evaluation ----------------------------------------------------------

/**
 * Evaluate an AST, resolving each `@id` via `lookup`. Returns a finite number,
 * or NaN when a reference is missing, a function is unknown / mis-arity, or the
 * arithmetic is non-finite — callers treat NaN as "no usable value".
 */
export const evalExpr = (node: ExprNode, lookup: (id: string) => number | undefined): number => {
  switch (node.kind) {
    case 'num':
      return node.value;
    case 'ref': {
      const v = lookup(node.id);
      return v === undefined ? NaN : v;
    }
    case 'unary':
      return -evalExpr(node.arg, lookup);
    case 'binary': {
      const l = evalExpr(node.left, lookup);
      const r = evalExpr(node.right, lookup);
      return node.op === '+' ? l + r : node.op === '-' ? l - r : node.op === '*' ? l * r : l / r;
    }
    case 'call': {
      const spec = FUNCTIONS[node.fn];
      if (!spec) return NaN;
      if (spec.arity !== null ? node.args.length !== spec.arity : node.args.length < 1) return NaN;
      return spec.apply(node.args.map((a) => evalExpr(a, lookup)));
    }
  }
};

/** The `@id` references in an id-tokenised source (cheap, no full parse). */
export const exprRefs = (src: string): string[] => {
  const out: string[] = [];
  const re = /@([A-Za-z0-9_]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) out.push(m[1]);
  return out;
};

/** Rewrite `@id` references through `idMap` (identity for unmapped ids). */
export const remapExprRefs = (src: string, idMap: Record<string, string>): string =>
  src.replace(/@([A-Za-z0-9_]+)/g, (_, id) => `@${idMap[id] ?? id}`);

// --- Name ⇄ id (authoring) -----------------------------------------------

/**
 * Render an id-tokenised source for display: `@id` → the current name (wrapped
 * in `[...]` when the name isn't a bare identifier, so it round-trips through
 * {@link compileExpr}).
 */
export const displayExpr = (src: string, nameOf: (id: string) => string | undefined): string =>
  src.replace(/@([A-Za-z0-9_]+)/g, (_, id) => {
    const name = nameOf(id);
    if (name === undefined) return `@${id}`;
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `[${name}]`;
  });

/**
 * Compile a name-based user expression into the stored id-tokenised form,
 * resolving each bare name (not directly followed by `(`) to a reference id via
 * `resolveName`. Validates syntax, function names and arity. Returns `{ src }`
 * on success or `{ error }` with a human message.
 */
export const compileExpr = (
  input: string,
  resolveName: (name: string) => string | undefined,
): { src: string } | { error: string } => {
  const toks = tokenize(input);
  if (!toks) return { error: 'Unrecognised character in the expression.' };
  if (toks.length === 0) return { error: 'Empty expression.' };
  // Re-emit, turning name identifiers into `@id` refs (ids before `(` stay as
  // function names).
  const parts: string[] = [];
  for (let i = 0; i < toks.length; i++) {
    const tk = toks[i];
    if (tk.t === 'num') parts.push(String(tk.v));
    else if (tk.t === 'ref') parts.push(`@${tk.v}`);
    else if (tk.t === 'op') parts.push(tk.v);
    else if (tk.t === 'lp') parts.push('(');
    else if (tk.t === 'rp') parts.push(')');
    else if (tk.t === 'comma') parts.push(',');
    else {
      // identifier: a function call if the next token is '(', else a name ref.
      if (toks[i + 1]?.t === 'lp') {
        if (!FUNCTIONS[tk.v]) return { error: `Unknown function "${tk.v}".` };
        parts.push(tk.v);
      } else {
        const id = resolveName(tk.v);
        if (!id) return { error: `Unknown name "${tk.v}".` };
        parts.push(`@${id}`);
      }
    }
  }
  const src = parts.join(' ');
  const ast = parseExpr(src);
  if (!ast) return { error: 'Could not parse the expression.' };
  const arityErr = checkArity(ast);
  if (arityErr) return { error: arityErr };
  return { src };
};

/** Depth-first arity check; returns an error message or null. */
const checkArity = (node: ExprNode): string | null => {
  if (node.kind === 'call') {
    const spec = FUNCTIONS[node.fn];
    if (!spec) return `Unknown function "${node.fn}".`;
    if (spec.arity !== null && node.args.length !== spec.arity)
      return `${node.fn}() takes ${spec.arity} argument${spec.arity === 1 ? '' : 's'}.`;
    if (spec.arity === null && node.args.length < 1) return `${node.fn}() needs at least one argument.`;
    for (const a of node.args) { const e = checkArity(a); if (e) return e; }
  } else if (node.kind === 'binary') {
    return checkArity(node.left) ?? checkArity(node.right);
  } else if (node.kind === 'unary') {
    return checkArity(node.arg);
  }
  return null;
};
