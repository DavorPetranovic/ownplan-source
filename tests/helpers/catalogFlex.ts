/**
 * Flex test and part table for opening catalog definitions (v81,
 * AI-authored door and window types).
 *
 * The definition is built through the store as a real hosted object Space,
 * snapshotted as an opening type, placed on a straight wall and resolved by
 * the same resolver the app draws with. Test files must start with
 * `// @vitest-environment jsdom` and import this helper first (it loads the
 * indexedDB stub before the store).
 */
import '../ui/indexedDBStub'; // must load before @state/store
import { expect } from 'vitest';
import { useStore } from '@state/store';
import { snapshotObjectType } from '@state/slices/objectSpace';
import {
  clearOpeningTypeCache,
  createOpening,
  createWall,
  emptyModel,
  hostFrameLocal,
  openingHostFrame,
  openingTypeMotion,
  openingTypePlanLocal,
  resolveOpeningObject,
  typedOpeningPlanSymbol,
  type DerivedLeaf,
  type Id,
  type MeshData,
  type OpeningObjectType,
  type OpeningKind,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import {
  defaultSill,
  evaluateDefinition,
  fitSize,
  partCopyBounds,
  partFault,
  shapeLabel,
  type Bounds,
  type EvaluatedPart,
  type OpeningTypeDefinition,
} from '@state/slices/openingCatalog/kit';
import { closedFaults, volume } from './closedMesh';
import { hosted } from './hostedOpening';

type V3 = [number, number, number];

/** The triangles of a mesh as corner triples. */
const trianglesOf = (mesh: MeshData): [V3, V3, V3][] => {
  const p = mesh.positions;
  const t = mesh.indices;
  const at = (i: number): V3 => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
  const out: [V3, V3, V3][] = [];
  for (let i = 0; i + 2 < t.length; i += 3) out.push([at(t[i]), at(t[i + 1]), at(t[i + 2])]);
  return out;
};

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A skewed ray direction, so a ray from a sample rarely grazes an edge or a face. */
const RAY: V3 = (() => {
  const d: V3 = [0.5773, 0.5821, 0.5727];
  const l = Math.hypot(...d);
  return [d[0] / l, d[1] / l, d[2] / l];
})();

/** Is `q` inside the closed mesh (ray parity, Moller-Trumbore)? */
const insideMesh = (q: V3, tris: [V3, V3, V3][]): boolean => {
  let hits = 0;
  for (const [a, b, c] of tris) {
    const e1 = sub(b, a);
    const e2 = sub(c, a);
    const h = cross(RAY, e2);
    const det = dot(e1, h);
    if (Math.abs(det) < 1e-12) continue;
    const s = sub(q, a);
    const u = dot(s, h) / det;
    if (u < 0 || u > 1) continue;
    const qv = cross(s, e1);
    const v = dot(RAY, qv) / det;
    if (v < 0 || u + v > 1) continue;
    if (dot(e2, qv) / det > 1e-9) hits++;
  }
  return hits % 2 === 1;
};

/**
 * Does some sample just inside a face of `a` (`depth` mm in from the face)
 * lie inside `b`? Samples cover every face of `a` at about 25 mm spacing, so
 * two crossing bars or a tilted blade sunk into its neighbour are found, and
 * two solids that only touch are not.
 */
const sinksInto = (a: MeshData, b: MeshData, depth: number): boolean => {
  const tb = trianglesOf(b);
  for (const [p0, p1, p2] of trianglesOf(a)) {
    const n = cross(sub(p1, p0), sub(p2, p0));
    const len = Math.hypot(...n);
    if (len < 1e-9) continue;
    const inward: V3 = [(-n[0] / len) * depth, (-n[1] / len) * depth, (-n[2] / len) * depth];
    const edge = Math.max(Math.hypot(...sub(p1, p0)), Math.hypot(...sub(p2, p1)), Math.hypot(...sub(p0, p2)));
    const k = Math.min(40, Math.max(1, Math.ceil(edge / 25)));
    for (let i = 0; i < k; i++)
      for (let j = 0; j < k - i; j++) {
        const s = (i + 1 / 3) / k;
        const t = (j + 1 / 3) / k;
        const q: V3 = [
          p0[0] + (p1[0] - p0[0]) * s + (p2[0] - p0[0]) * t + inward[0],
          p0[1] + (p1[1] - p0[1]) * s + (p2[1] - p0[1]) * t + inward[1],
          p0[2] + (p1[2] - p0[2]) * s + (p2[2] - p0[2]) * t + inward[2],
        ];
        if (insideMesh(q, tb)) return true;
      }
  }
  return false;
};

/** Do two closed meshes overlap by more than `depth` mm (their real shapes, not their bounds)? */
export const meshesOverlap = (a: MeshData, b: MeshData, depth = 0.5): boolean => {
  const ba = boundsOf(a.positions);
  const bb = boundsOf(b.positions);
  if (!overlapOf(ba, bb).every((d) => d > depth)) return false;
  return sinksInto(a, b, depth) || sinksInto(b, a, depth);
};

const s = () => useStore.getState();

/** A size to evaluate at (mm). Absent fields take the nominal. */
export interface CatalogSize {
  width?: number;
  height?: number;
  thickness?: number;
  /** Draw with the type's OpenAngle (default: closed, OpenAngle 0). */
  open?: boolean;
  /** Overrides of the type's own variables, by name. */
  values?: Record<string, number>;
}

/** One resolved part in the object frame (mm). */
export interface ResolvedCatalogPart {
  name: string;
  /** Array copy index (0 for the part itself). */
  copy: number;
  material: string;
  mesh: MeshData;
  bounds: Bounds;
}

const built = new Map<OpeningTypeDefinition, OpeningObjectType>();

/** The definition built through the store and snapshotted as an opening type (cached per definition). */
export const catalogOpeningType = (def: OpeningTypeDefinition): OpeningObjectType => {
  const hit = built.get(def);
  if (hit) return hit;
  const spaceId = s().addOpeningTypeFromDefinition(def);
  if (!spaceId) throw new Error(`${def.id}: the store refused the definition: ${s().notice ?? 'no message'}`);
  const em = spaceId === s().activeSpaceId ? s().model : s().inactiveSpaceData[spaceId]?.model;
  const snap = em ? snapshotObjectType(em, def.name) : null;
  if (!snap) throw new Error(`${def.id}: the built Space has no members to snapshot.`);
  const type: OpeningObjectType = {
    id: spaceId,
    name: def.name,
    kind: def.kind,
    rev: snap.rev,
    ...(def.kind === 'door' ? { operation: 'hinged' as const } : {}),
    def: snap.def,
  };
  built.set(def, type);
  return type;
};

const boundsOf = (positions: ArrayLike<number>): Bounds => {
  const b: Bounds = { x: [Infinity, -Infinity], y: [Infinity, -Infinity], z: [Infinity, -Infinity] };
  for (let i = 0; i < positions.length; i += 3) {
    b.x = [Math.min(b.x[0], positions[i]), Math.max(b.x[1], positions[i])];
    b.y = [Math.min(b.y[0], positions[i + 1]), Math.max(b.y[1], positions[i + 1])];
    b.z = [Math.min(b.z[0], positions[i + 2]), Math.max(b.z[1], positions[i + 2])];
  }
  return b;
};

const JAMB_AT = 2000;

/** The full size of a case: the given fields over the nominal. */
const sizeOf = (def: OpeningTypeDefinition, size: CatalogSize) => ({
  width: size.width ?? def.nominal.width,
  height: size.height ?? def.nominal.height,
  thickness: size.thickness ?? def.nominal.wallThickness,
  sill: defaultSill(def),
});

/**
 * Place the type on a centre-justified wall along +X (opening start at
 * x = 2000, wall base at z = 0) and resolve it; parts come back in the object
 * frame (origin at the hinge jamb, mid wall, sill level).
 */
export const resolveCatalogType = (def: OpeningTypeDefinition, size: CatalogSize = {}): ResolvedCatalogPart[] => {
  const { m, o, type, sill } = catalogOpeningModel(def, size);
  const parts = resolveOpeningObject(m, o, { closed: !size.open });
  if (!parts) throw new Error(`${def.id}: the opening did not resolve.`);
  return parts.map((p) => {
    const [base, copy] = p.key.split('#');
    const memberId = base.split(':')[0];
    const positions = new Float32Array(p.mesh.positions.length);
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] = p.mesh.positions[i] - JAMB_AT;
      positions[i + 1] = p.mesh.positions[i + 1];
      positions[i + 2] = p.mesh.positions[i + 2] - sill;
    }
    const mesh = { positions, indices: p.mesh.indices };
    return {
      name: type.def.extrusions[memberId]?.name ?? memberId,
      copy: copy ? Number(copy) : 0,
      material: (p.materialId && type.def.materials[p.materialId]?.name) || 'default',
      mesh,
      bounds: boundsOf(positions),
    };
  });
};

/** The part name of a resolver part key (`<member id>[:<section>][#<copy>]`). */
export const catalogPartName = (type: OpeningObjectType, key: string): string => {
  const memberId = key.split('#')[0].split(':')[0];
  return type.def.extrusions[memberId]?.name ?? memberId;
};

/**
 * The type placed on a wall along +X (opening start at x = 2000, wall base at
 * z = 0), as {@link resolveCatalogType} places it: the model, the opening and
 * the type. `justification` defaults to centre; `flipHinge` / `flipSwing` hand
 * the opening.
 */
export const catalogOpeningModel = (
  def: OpeningTypeDefinition,
  size: CatalogSize = {},
  hand: { flipHinge?: boolean; flipSwing?: boolean; justification?: 'center' | 'left' | 'right' } = {},
) => {
  const type = catalogOpeningType(def);
  const { width, height, thickness, sill } = sizeOf(def, size);
  const m = emptyModel();
  const wallId = createWall(m, [[0, 0], [width + 2 * JAMB_AT, 0]], 'Flex wall', { justification: hand.justification ?? 'center', thickness });
  m.walls[wallId].height = Math.max(3200, sill + height + 200);
  const oid = createOpening(m, {
    wallId,
    segIndex: 0,
    distance: JAMB_AT,
    width,
    kind: def.kind as OpeningKind,
    ...(sill > 0 || def.kind === 'window' ? { sillHeight: sill } : {}),
    headHeight: sill + height,
  });
  if (!oid) throw new Error(`${def.id}: the flex wall refused an opening of ${width} x ${height} at sill ${sill}.`);
  const o = hosted(m.openings![oid]);
  o.typeId = type.id;
  m.openingTypes = { [type.id]: type };
  const group = Object.values(type.def.groups)[0];
  if (size.values) {
    const byName = new Map(Object.values(group?.variables ?? {}).map((v) => [v.name, v.id]));
    const values: Record<Id, number> = {};
    for (const [name, v] of Object.entries(size.values)) {
      const id = byName.get(name);
      if (!id) throw new Error(`${def.id}: no variable "${name}" to override.`);
      values[id] = v;
    }
    o.values = values;
  }
  if (hand.flipHinge) o.flipHinge = true;
  if (hand.flipSwing) o.flipSwing = true;
  return { m, o, type, sill, width, height, thickness };
};

const f1 = (n: number): string => (Math.abs(n) < 0.05 ? '0' : n.toFixed(1));

/**
 * A plain-text table of every resolved part at a size: name, array copy,
 * material, shape ('box', 'slope', 'section x|y|z', with ' tilt <axis>
 * <deg>' when tilted) and the x, y, z extents of its real mesh in the object
 * frame (mm). For checking proportions against a photo without a screen.
 */
export const describeCatalogType = (def: OpeningTypeDefinition, size: CatalogSize = {}): string => {
  const { width, height, thickness, sill } = sizeOf(def, size);
  const parts = resolveCatalogType(def, size);
  const ev = evaluateDefinition(def, { width, height, thickness }, { closed: !size.open, values: size.values });
  const shapes = new Map(ev.parts.map((p) => [p.name, shapeLabel(p)]));
  const rows = parts.map((p) => [
    p.name,
    String(p.copy),
    p.material,
    shapes.get(p.name) ?? '?',
    f1(p.bounds.x[0]),
    f1(p.bounds.x[1]),
    f1(p.bounds.y[0]),
    f1(p.bounds.y[1]),
    f1(p.bounds.z[0]),
    f1(p.bounds.z[1]),
  ]);
  const head = ['part', 'copy', 'material', 'shape', 'x0', 'x1', 'y0', 'y1', 'z0', 'z1'];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (r: string[]) => r.map((c, i) => (i < 4 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ');
  return [
    `${def.name} (${def.kind}, ${def.id}) at ${width} x ${height}, wall ${thickness}, sill ${sill}, ${size.open ? 'open' : 'closed'}`,
    `hole: x 0..${width}, y ${f1(-thickness / 2)}..${f1(thickness / 2)} (+Y = swing side), z 0..${height}`,
    line(head),
    ...rows.map(line),
  ].join('\n');
};

export interface FlexOptions {
  /** Extra sizes to test beyond the three standard ones. */
  sizes?: { width: number; height: number }[];
  /** Wall thicknesses (default 110 and 270). */
  thicknesses?: number[];
  /** Part names allowed to overlap another part of the same material (rarely needed). */
  allowOverlap?: string[];
  /** Print a progress line per case (default true). */
  log?: boolean;
}

/** Interior overlap of two bounds (mm along each axis; any <= 0 means they only touch or are apart). */
const overlapOf = (a: Bounds, b: Bounds): [number, number, number] => [
  Math.min(a.x[1], b.x[1]) - Math.max(a.x[0], b.x[0]),
  Math.min(a.y[1], b.y[1]) - Math.max(a.y[0], b.y[0]),
  Math.min(a.z[1], b.z[1]) - Math.max(a.z[0], b.z[0]),
];

const TOL = 0.05;

/** How far (mm) the plan symbol may stray from the 3D it is derived from. */
const PLAN_TOL = 1;

const dist2 = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Distance from `p` to the boundary of the closed polygon `ring`. */
const distToRing = (p: Vec2, ring: Vec2[]): number => {
  let d = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const ab: Vec2 = [b[0] - a[0], b[1] - a[1]];
    const len2 = ab[0] * ab[0] + ab[1] * ab[1];
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / len2)) : 0;
    d = Math.min(d, dist2(p, [a[0] + ab[0] * t, a[1] + ab[1] * t]));
  }
  return d;
};

/** Point in a closed polygon (ray cast). */
const inRing = (p: Vec2, ring: Vec2[]): boolean => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** Where on its open leaf a drawn outline puts ink that no part's own footprint covers (null when none). */
export const leafOutlineStray = (leaf: DerivedLeaf): Vec2 | null => {
  const parts = Object.values(leaf.openFootprints).filter((r) => r.length >= 3);
  const covered = (p: Vec2) => parts.some((r) => inRing(p, r) || distToRing(p, r) < PLAN_TOL);
  for (const ring of leaf.outlines)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      for (let k = 0; k <= 8; k++) {
        const p: Vec2 = [a[0] + ((b[0] - a[0]) * k) / 8, a[1] + ((b[1] - a[1]) * k) / 8];
        if (!covered(p)) return p;
      }
    }
  return null;
};

/** How far (mm) the drawn leaf may be wider than its parts along most of its length. */
export const LEAF_WIDTH_SLACK = 3;

/**
 * The open leaf's width across itself at 19 stations from hinge to tip,
 * drawn (the outline) and real (the span of the parts' own footprints that
 * reach that station), at the station of median excess: `{ excess, drawn,
 * parts }` (mm). A hull across a lever draws the leaf tens of mm wider than
 * its slab along most of its length; a handle bump only widens the few
 * stations the handle reaches.
 */
export const leafOutlineWidth = (leaf: DerivedLeaf): { excess: number; drawn: number; parts: number } => {
  const u: Vec2 = [(leaf.openTip[0] - leaf.pivot[0]) / leaf.radius, (leaf.openTip[1] - leaf.pivot[1]) / leaf.radius];
  const v: Vec2 = [-u[1], u[0]];
  const along = (p: Vec2) => (p[0] - leaf.pivot[0]) * u[0] + (p[1] - leaf.pivot[1]) * u[1];
  const across = (p: Vec2) => (p[0] - leaf.pivot[0]) * v[0] + (p[1] - leaf.pivot[1]) * v[1];
  /** Span across the rings at station t (0 when no ring reaches it). */
  const spanAt = (rings: Vec2[][], t: number): number => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const ring of rings)
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const ta = along(a);
        const tb = along(b);
        if ((ta - t) * (tb - t) > 0 || ta === tb) continue;
        const s = across(a) + ((across(b) - across(a)) * (t - ta)) / (tb - ta);
        lo = Math.min(lo, s);
        hi = Math.max(hi, s);
      }
    return hi >= lo ? hi - lo : 0;
  };
  const parts = Object.values(leaf.openFootprints).filter((r) => r.length >= 3);
  const rows: { excess: number; drawn: number; parts: number }[] = [];
  for (let k = 1; k <= 19; k++) {
    const t = (leaf.radius * k) / 20;
    const drawn = spanAt(leaf.outlines, t);
    const real = spanAt(parts, t);
    rows.push({ excess: drawn - real, drawn, parts: real });
  }
  rows.sort((a, b) => a.excess - b.excess);
  return rows[Math.floor(rows.length / 2)];
};

/**
 * The moving panels a declared operation must derive from the 3D
 * (openingObjects/motion.ts), besides the door leaves: a sliding door or
 * window slides a panel along the opening with OpenSlide, a double-hung window
 * slides a sash up or down with it, an awning window hangs a sash from its top
 * and turns it with OpenAngle. Null when the operation asks nothing more.
 */
const panelRule = (operation: string | undefined): { kind: string; hung?: string; how: string } | null => {
  if (operation === 'sliding') return { kind: 'slide-x', how: "slides a panel along the opening (drive the sliding panel's x with OpenSlide)" };
  if (operation === 'double-hung') return { kind: 'slide-z', how: "slides a sash up or down (drive the operable sash's z with OpenSlide)" };
  if (operation === 'awning') return { kind: 'turn-h', hung: 'awning', how: "hangs a sash from its top (tilt it about a line along X at its head, angle 'OpenAngle')" };
  return null;
};

/** The leaf count a declared door operation must derive from the 3D. */
const LEAVES_OF: Record<string, number> = { hinged: 1, double: 2, sliding: 0, sectional: 0, none: 0 };

/**
 * The plan symbol follows the 3D (openingObjects/planSymbol.ts): at one size,
 * for all four flip combinations, the derived symbol of the placed opening
 *  (i) has the leaf count the declared operation promises (a door: hinged 1,
 *      double 2, sliding / sectional / none 0; a window never swings);
 * (ii) hangs each leaf on a hinge that lies on the closed footprint edge of
 *      one of its parts, opening toward +Y (the swing side), and closes its
 *      arc on the leaf's closed tip; a single leaf hinges in the half of the
 *      hole at x = 0, a pair one leaf in each half; the world symbol maps back
 *      onto the local one through the host frame (the flips);
 * (iii) cuts every body part inside the hole (x 0..Width, y between the wall
 *      faces) unless the part is listed in `overhang`;
 * (iv) draws each open leaf only where its parts' own footprints are (no hull
 *      across a handle), and along most of its length no wider than the
 *      parts that reach each station, within {@link LEAF_WIDTH_SLACK};
 *  (v) derives the moving panel the operation promises: a sliding type a
 *      panel sliding along X with OpenSlide, a double-hung one a sash sliding
 *      along Z, an awning one a sash hung from its top ({@link panelRule}).
 */
export const expectPlanFollows3d = (def: OpeningTypeDefinition, size: CatalogSize, at: string): void => {
  const overhang = new Set(def.overhang ?? []);
  const operation = def.kind === 'door' ? (def.operation ?? 'hinged') : null;
  // (v) the operation's moving panels (flip-free: the analysis is in the local frame).
  const rule = panelRule(def.operation);
  if (rule) {
    const { m, o, type } = catalogOpeningModel(def, size);
    const f = openingHostFrame(m, o)!;
    const motion = openingTypeMotion(type, { width: f.width, height: f.height, thickness: f.thickness }, o.values, m.parameters);
    const found = motion.panels.map((p) => p.kind + (p.hung ? ` ${p.hung}` : '')).join(', ') || 'none';
    expect(
      motion.panels.some((p) => p.kind === rule.kind && (!rule.hung || p.hung === rule.hung)),
      `${at}: a ${def.operation} ${def.kind} ${rule.how}; its 3D derives these moving panels: ${found}`,
    ).toBe(true);
  }
  for (const flipHinge of [false, true])
    for (const flipSwing of [false, true]) {
      const hand = `${at}, ${flipHinge ? 'hinge flipped' : 'hinge plain'}, ${flipSwing ? 'swing flipped' : 'swing plain'}`;
      const { m, o, type, width, thickness } = catalogOpeningModel(def, size, { flipHinge, flipSwing });
      const f = openingHostFrame(m, o)!;
      const sym = typedOpeningPlanSymbol(m, o);
      expect(sym, `${hand}: no derived plan symbol`).not.toBeNull();
      const local = openingTypePlanLocal(type, { width: f.width, height: f.height, thickness: f.thickness }, o.values, m.parameters, o.kind);
      // (i) the declared operation and the 3D agree on the leaves.
      const want = operation ? LEAVES_OF[operation] : 0;
      expect(
        local.leaves.length,
        `${hand}: the ${operation ?? 'window'} derives ${local.leaves.length} leaf group(s) from its 3D, the operation promises ${want}` +
          ' (a leaf is every part that turns with OpenAngle about one vertical hinge)',
      ).toBe(want);
      expect(sym!.swings.length, `${hand}: swings in the world symbol`).toBe(want);
      // (ii) each leaf hangs on its own hinge and swings to the swing side.
      const sides = local.leaves.map((l) => (l.pivot[0] < width / 2 ? 'start' : 'end')).sort();
      if (want === 1) expect(sides, `${hand}: a single leaf hinges in the half of the hole at x = 0 (Flip Hinge gives the other hand)`).toEqual(['start']);
      if (want === 2) expect(sides, `${hand}: a pair hinges one leaf in each half of the hole`).toEqual(['end', 'start']);
      local.leaves.forEach((leaf, k) => {
        const names = [...new Set(leaf.partKeys.map((key) => catalogPartName(type, key)))];
        const label = `${hand}: leaf ${k} (${names.slice(0, 3).join(', ')}${names.length > 3 ? ', ...' : ''})`;
        const onEdge = Math.min(...Object.values(leaf.closedFootprints).map((ring) => distToRing(leaf.pivot, ring)));
        expect(onEdge, `${label}: its hinge (${leaf.pivot.map(f1).join(', ')}) is ${f1(onEdge)} mm off every part's closed footprint edge`).toBeLessThan(PLAN_TOL);
        expect(leaf.openTip[1] - leaf.pivot[1], `${label}: opens toward -Y; a leaf opens toward +Y (the swing side): turn its hinge angle the other way`).toBeGreaterThan(leaf.radius / 2);
        const swing = sym!.swings[k];
        const back = (p: Vec2) => hostFrameLocal(f, p);
        expect(dist2(back(swing.leaf[0]), leaf.pivot), `${label}: the world hinge does not map back onto the local one`).toBeLessThan(PLAN_TOL);
        expect(dist2(back(swing.leaf[1]), leaf.openTip), `${label}: the world open tip does not map back onto the local one`).toBeLessThan(PLAN_TOL);
        expect(dist2(back(swing.arc[swing.arc.length - 1]), leaf.closedTip), `${label}: the arc does not close on the leaf's closed tip`).toBeLessThan(PLAN_TOL);
        const tipOnPart = Math.min(...Object.values(leaf.closedFootprints).map((ring) => distToRing(leaf.closedTip, ring)));
        expect(tipOnPart, `${label}: the closed tip is off the leaf's parts`).toBeLessThan(PLAN_TOL);
        // (iv) the outline draws only where the parts are, and as thick as the leaf.
        expect(leaf.outlines.length, `${label}: no open outline`).toBeGreaterThan(0);
        const stray = leafOutlineStray(leaf);
        expect(stray, `${label}: the open outline draws at (${stray?.map(f1).join(', ')}), where no part of the leaf is`).toBeNull();
        const w = leafOutlineWidth(leaf);
        expect(
          w.excess,
          `${label}: along most of its length the open leaf is drawn ${f1(w.drawn)} mm across where its parts span ${f1(w.parts)} mm`,
        ).toBeLessThan(LEAF_WIDTH_SLACK);
      });
      // (iii) the body cut stays in the hole.
      for (const b of local.body) {
        const name = catalogPartName(type, b.key);
        if (overhang.has(name)) continue;
        for (const loop of b.loops)
          for (const p of loop) {
            const where = `${hand}: body part "${name}" cut at ${f1(local.cutZ)} reaches (${f1(p[0])}, ${f1(p[1])}), outside the hole (list it in overhang if it should project)`;
            expect(p[0] > -PLAN_TOL && p[0] < width + PLAN_TOL, where).toBe(true);
            expect(Math.abs(p[1]) < thickness / 2 + PLAN_TOL, where).toBe(true);
          }
      }
    }
};

/**
 * Flex a definition through the store and the resolver at its nominal size,
 * at (0.75 W, 1.25 H), at (1.3 W, 0.9 H) and at the four corners of its
 * `range` (required; all clamped by `fitSize`), each on a 110 and a 270 mm
 * wall. First, by formulas alone, every settable variable at its min and at its
 * max (at the nominal size and at the smallest and largest range corner) must
 * leave every part real. Then assert at every case:
 *  - every formula gives a real shape (each `to` above its `from`; a section
 *    or slope polygon with area and no crossing edges);
 *  - the part count matches the definition (array copies counted);
 *  - every part mesh is a closed, finite solid of positive volume, open and closed;
 *  - closed (OpenAngle 0), the real mesh of every part stays inside the hole in
 *    X (0..W) and Z (0..H), except `overhang` parts; open, a tilt or hinge may
 *    carry a part out of the hole;
 *  - the resolved meshes match the formulas within 0.05 mm: their bounds equal
 *    the bounds of the shape's corners turned by its tilt and hinge (proof
 *    that the kit built what you wrote);
 *  - no two parts of the same material overlap: boxes by their extents, any
 *    tilted, sloped or section part by its real mesh (closed);
 *  - the plan symbol derived from the 3D agrees with the declared operation
 *    and the type, for all four flips ({@link expectPlanFollows3d}).
 * Fails with a message naming the case and the part.
 */
export const expectCatalogTypeFlexes = (def: OpeningTypeDefinition, opts: FlexOptions = {}): { cases: number; parts: number } => {
  const W = def.nominal.width;
  const H = def.nominal.height;
  const rw = def.range?.width;
  const rh = def.range?.height;
  expect(rw && rh, `${def.id}: declare range.width and range.height (the sizes the type is made in)`).toBeTruthy();
  // The four corners of the range, clamped as the demo clamps.
  const corners = rw && rh ? rw.flatMap((w) => rh.map((h) => fitSize(def, w, h))) : [];
  const sizes = [
    { width: W, height: H },
    fitSize(def, W * 0.75, H * 1.25),
    fitSize(def, W * 1.3, H * 0.9),
    ...corners,
    ...(opts.sizes ?? []),
  ];
  const thicknesses = opts.thicknesses ?? [110, 270];

  // Every setting a user can type, at its min and at its max (the limits clamp
  // any value past them), at the nominal size and at the smallest and largest
  // corner of the range: no part may invert. Formulas only, a few ms per type.
  const settable = (def.variables ?? []).filter((v) => !v.expr && !v.hidden && v.name !== 'OpenAngle' && (v.min !== undefined || v.max !== undefined));
  const extremes = [{ width: W, height: H }, ...(corners.length ? [corners[0], corners[corners.length - 1]] : [])];
  for (const sz of extremes)
    for (const thickness of thicknesses)
      for (const v of settable)
        for (const [end, value] of [['min', -1e9], ['max', 1e9]] as const) {
          if ((end === 'min' ? v.min : v.max) === undefined) continue;
          const ev = evaluateDefinition(def, { width: sz.width, height: sz.height, thickness }, { closed: true, values: { [v.name]: value } });
          for (const p of ev.parts) {
            const fault = partFault(p);
            expect(fault, `${def.id} at ${sz.width} x ${sz.height}, wall ${thickness}, ${v.name} at its ${end} (${ev.variables[v.name]}): part "${p.name}" ${fault}`).toBeNull();
          }
        }
  // The plan follows the 3D at every setting's min and max too (a Dutch door's
  // Top Open holds its top leaf at another angle on the same hinge), at the
  // nominal size on the first wall.
  for (const v of settable)
    for (const end of ['min', 'max'] as const) {
      if ((end === 'min' ? v.min : v.max) === undefined) continue;
      // A limit may be a formula: let the clamp give the value at this size.
      const host = { width: W, height: H, thickness: thicknesses[0] };
      const value = evaluateDefinition(def, host, { closed: true, values: { [v.name]: end === 'min' ? -1e9 : 1e9 } }).variables[v.name];
      expectPlanFollows3d(def, { width: W, height: H, thickness: thicknesses[0], values: { [v.name]: value } }, `${def.id} nominal, ${v.name} at its ${end} (${value})`);
    }
  const overhang = new Set(def.overhang ?? []);
  const allowOverlap = new Set(opts.allowOverlap ?? []);
  const total = sizes.length * thicknesses.length;
  const t0 = Date.now();
  let done = 0;
  let partsSeen = 0;
  clearOpeningTypeCache();
  for (const sz of sizes)
    for (const thickness of thicknesses) {
      const at = `${def.id} at ${sz.width} x ${sz.height}, wall ${thickness}`;
      const host = { width: sz.width, height: sz.height, thickness };
      const ev = evaluateDefinition(def, host, { closed: true });

      // Every formula gives a real shape.
      for (const p of ev.parts) {
        const fault = partFault(p);
        expect(fault, `${at}: part "${p.name}" ${fault}`).toBeNull();
      }

      for (const open of [false, true]) {
        const mode = open ? 'open' : 'closed';
        const parts = resolveCatalogType(def, { ...sz, thickness, open });
        if (!open) {
          // Same-material parts never overlap (boxes compared before the hinge
          // turn when both turn alike; a tilted, sloped or section part by its
          // closed mesh, which carries the same turn).
          const plain = (p: EvaluatedPart) => p.shape === 'box' && !p.tilt;
          const copies: { p: EvaluatedPart; b: Bounds; mesh?: MeshData; label: string }[] = [];
          for (const p of ev.parts)
            partCopyBounds({ ...p, angle: 0 }).forEach((b, i) =>
              copies.push({ p, b, mesh: parts.find((r) => r.name === p.name && r.copy === i)?.mesh, label: p.count > 1 ? `${p.name} copy ${i}` : p.name }),
            );
          for (let i = 0; i < copies.length; i++)
            for (let j = i + 1; j < copies.length; j++) {
              const a = copies[i];
              const b = copies[j];
              if (a.p.material !== b.p.material || allowOverlap.has(a.p.name) || allowOverlap.has(b.p.name)) continue;
              const sameTurn = Math.abs(a.p.angle - b.p.angle) < 1e-9 && (a.p.angle === 0 || (a.p.pivot[0] === b.p.pivot[0] && a.p.pivot[1] === b.p.pivot[1]));
              if (!sameTurn) continue;
              const why = `${at}: "${a.label}" and "${b.label}" (material ${a.p.material}) overlap`;
              if (plain(a.p) && plain(b.p)) {
                const o = overlapOf(a.b, b.b);
                expect(o.every((d) => d > 0.5), `${why} by ${o.map(f1).join(' x ')} mm`).toBe(false);
              } else if (a.mesh && b.mesh) {
                expect(meshesOverlap(a.mesh, b.mesh), `${why} (real shapes)`).toBe(false);
              }
            }
        }
        const evMode = open ? evaluateDefinition(def, host) : ev;
        const expected = evMode.parts.reduce((n, p) => n + p.count, 0);
        expect(parts.length, `${at} (${mode}): part count`).toBe(expected);
        for (const p of parts) {
          const where = `${at} (${mode}): part "${p.name}"${p.copy ? ` copy ${p.copy}` : ''}`;
          expect(Array.from(p.mesh.positions).every(Number.isFinite), `${where}: non-finite vertex`).toBe(true);
          expect(closedFaults(p.mesh, true), `${where}: mesh not closed`).toEqual([]);
          expect(volume(p.mesh), `${where}: volume`).toBeGreaterThan(0);
        }
        // The kit built what the formulas say.
        for (const e of evMode.parts) {
          const want = partCopyBounds(e);
          want.forEach((b, copy) => {
            const got = parts.find((p) => p.name === e.name && p.copy === copy);
            const where = `${at} (${mode}): part "${e.name}"${copy ? ` copy ${copy}` : ''}`;
            expect(got, `${where}: missing from the resolved type`).toBeDefined();
            for (const axis of ['x', 'y', 'z'] as const)
              for (const k of [0, 1])
                expect(Math.abs(got!.bounds[axis][k] - b[axis][k]), `${where}: ${axis}${k} resolved ${f1(got!.bounds[axis][k])}, formula ${f1(b[axis][k])}`).toBeLessThan(TOL);
          });
        }
        if (open) continue;
        // Inside the hole along the opening and sill to head.
        for (const p of parts) {
          if (overhang.has(p.name)) continue;
          const where = `${at}: part "${p.name}"${p.copy ? ` copy ${p.copy}` : ''} (list it in overhang if it should project)`;
          expect(p.bounds.x[0], `${where}: x0 left of the hole`).toBeGreaterThan(-TOL);
          expect(p.bounds.x[1], `${where}: x1 right of the hole`).toBeLessThan(sz.width + TOL);
          expect(p.bounds.z[0], `${where}: z0 below the sill`).toBeGreaterThan(-TOL);
          expect(p.bounds.z[1], `${where}: z1 above the head`).toBeLessThan(sz.height + TOL);
        }
        partsSeen += parts.length;
      }
      expectPlanFollows3d(def, { ...sz, thickness }, at);
      done++;
      if (opts.log !== false)
        console.log(`flex ${def.id}: ${done} / ${total} (${Math.round((100 * done) / total)} %) ${Date.now() - t0} ms, ${sz.width} x ${sz.height} wall ${thickness}`);
    }
  return { cases: done, parts: partsSeen };
};
