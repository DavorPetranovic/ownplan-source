/**
 * Closed panes and single sheets of glass in one mesh (scene3d/mirrorSheets.ts),
 * and water that cannot be seen (scene3d/waterSight.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SHEET_ATTRIBUTE, markSheets, sheetVertices } from '../src/render/scene3d/mirrorSheets';
import { markMirrored } from '../src/render/scene3d/mirrorHooks';
import { emptySlot, mirrorCandidates, stepSlots, type MirrorPlane } from '../src/render/scene3d/mirrorPlanes';
import { openProgramGate } from '../src/render/scene3d/programGate';
import { WaterSight } from '../src/render/scene3d/waterSight';

const box = (x: number, y: number, z: number, at: [number, number, number]) => new THREE.BoxGeometry(x, y, z).translate(...at);
const sheet = (x: number, z: number, at: [number, number, number], turn = 0) => new THREE.PlaneGeometry(x, z).rotateX(Math.PI / 2 + turn).translate(...at);
/** The answer per part of one mesh: 0, 1, or -1 when it is not one answer. */
const answers = (parts: THREE.BufferGeometry[], flat = false): number[] => {
  const g = flat ? mergeGeometries(parts).toNonIndexed() : mergeGeometries(parts);
  const out = sheetVertices(g.getAttribute('position') as THREE.BufferAttribute, g.index);
  const used = g.index && new Set<number>(g.index.array);
  let from = 0;
  return parts.map((p) => {
    const n = flat ? p.toNonIndexed().getAttribute('position').count : p.getAttribute('position').count;
    // Corners that no face uses have no answer.
    const own = new Set([...out.slice(from, from + n)].filter((_, i) => !used || used.has(from + i)));
    from += n;
    return own.size === 1 ? [...own][0] : -1;
  });
};

describe('single sheets and closed panes', () => {
  it('are told apart body by body in one mesh', () => {
    const parts = [box(2000, 20, 2000, [0, 0, 0]), box(3000, 5000, 3000, [9000, 0, 0]), sheet(1500, 1500, [20000, 0, 0]), box(2000, 20, 2000, [2500, 0, 0])];
    expect(answers(parts)).toEqual([0, 1, 1, 0]);
    expect(answers(parts, true)).toEqual([0, 1, 1, 0]);
  });

  /** A body with upright sides over an outline, anticlockwise, its floor as deep as `depth` says there. */
  const basin = (outline: [number, number][], depth: (x: number) => number) => {
    const flat = new THREE.ShapeGeometry(new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y))));
    const at = flat.getAttribute('position');
    const p: number[] = [];
    const corner = (i: number, down: boolean) => p.push(at.getX(i), at.getY(i), down ? -depth(at.getX(i)) : 0);
    const index = [...flat.index!.array];
    for (let t = 0; t < index.length; t += 3) {
      const [a, b, c] = index.slice(t, t + 3);
      for (const i of [a, b, c]) corner(i, false);
      for (const i of [a, c, b]) corner(i, true);
    }
    outline.forEach(([x, y], i) => {
      const [x2, y2] = outline[(i + 1) % outline.length];
      const [d, d2] = [-depth(x), -depth(x2)];
      p.push(x, y, d, x2, y2, d2, x2, y2, 0, x, y, d, x2, y2, 0, x, y, 0);
    });
    return new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(p), 3));
  };
  const answer = (g: THREE.BufferGeometry): number => {
    const position = g.getAttribute('position') as THREE.BufferAttribute;
    const out = sheetVertices(position, g.index);
    const own = new Set(g.index ? [...g.index.array].map((i) => out[i]) : out);
    return own.size === 1 ? [...own][0] : -1;
  };
  /** A river of 60 m that winds. */
  const river = Array.from({ length: 41 }, (_, i): [number, number] => [1500 * i, 4000 * Math.sin(i / 5)]);
  const banks: [number, number][] = [...river, ...[...river].reverse().map(([x, y]): [number, number] => [x, y + 6000])];

  // Deep in something solid only the near face shows: each face then keeps all of the opacity it is given.
  it.each<[string, THREE.BufferGeometry, number]>([
    ['a pool 1.5 m deep', box(8000, 4000, 1500, [0, 0, 0]), 1],
    ['a pool that gets deeper', basin([[0, 0], [12000, 0], [12000, 5000], [0, 5000]], (x) => 1100 + x / 12), 1],
    ['a wading pool', box(8000, 4000, 300, [0, 0, 0]), 0],
    ['an aquarium', box(1500, 600, 700, [0, 0, 0]), 1],
    ['a small aquarium', box(600, 300, 350, [0, 0, 0]), 0],
    ['a glass block', box(190, 80, 190, [0, 0, 0]), 0],
    ['a river 1.2 m deep', basin(banks, () => 1200), 1],
    ['a river with a falling bed', basin(banks, (x) => 900 + x / 100), 1],
    ['a brook 200 mm deep', basin(banks, () => 200), 0],
    ['a round spa in a floor', new THREE.CylinderGeometry(1000, 1000, 900, 48).rotateX(Math.PI / 2), 1],
    ['a pane', box(1200, 20, 1200, [0, 0, 0]), 0],
    ['a glass hall in one piece', box(40000, 30000, 12000, [0, 0, 0]), 1],
  ])('are told apart by how near the far face is: %s', (_, g, expected) => {
    expect(answer(g)).toBe(expected);
    expect(answer(g.clone().rotateX(0.4).rotateZ(0.7).translate(90000, -40000, 12000))).toBe(expected);
  });

  it('take two loose faces of one pane for a pane, and two lone sheets that face apart for sheets', () => {
    const front = sheet(2000, 2000, [0, 0, 0]);
    const back = sheet(2000, 2000, [0, 8, 0], Math.PI);
    expect([front, back].map((g) => Math.round(g.getAttribute('normal').getY(0)))).toEqual([-1, 1]);
    expect(answers([front, back])).toEqual([0, 0]);
    expect(answers([sheet(2000, 2000, [0, 0, 0]), sheet(2000, 2000, [0, 9000, 0], Math.PI)])).toEqual([1, 1]);
  });

  it('keep two elements apart that touch', () => {
    const g = mergeGeometries([box(2000, 20, 2000, [0, 0, 0]), sheet(2000, 2000, [0, -10, 0])]);
    const n = g.getAttribute('position').count;
    const slot = new THREE.BufferAttribute(new Float32Array(n).map((_, i) => (i < 24 ? 0 : 1)), 1);
    const out = sheetVertices(g.getAttribute('position') as THREE.BufferAttribute, g.index, slot);
    expect([...out.slice(0, 24)].every((v) => v === 0)).toBe(true);
  });

  /** Walls of one sheet round a ring of `n` sides, open above and below. */
  const ring = (w: number, d: number, h: number, at: [number, number, number], n = 4) => {
    const g = n === 4 ? new THREE.BoxGeometry(w, d, h) : new THREE.CylinderGeometry(w / 2, w / 2, h, n, 1, true).rotateX(Math.PI / 2);
    // The two ends of a box are the last of its six sides.
    if (n === 4) g.setIndex([...g.index!.array].slice(0, 24));
    return g.translate(...at);
  };
  /** A drinking glass of one sheet: the lower part of a ball. */
  const bowl = (r: number, at: [number, number, number], around = 24, up = 12) => new THREE.SphereGeometry(r, around, up, 0, 2 * Math.PI, 0.4 * Math.PI, 0.6 * Math.PI).rotateX(Math.PI / 2).translate(...at);

  it('take a ring of sheets without floor and roof for sheets, round or not, large or small', () => {
    const parts = [ring(8000, 5000, 3000, [0, 0, 0]), ring(4000, 4000, 1000, [20000, 0, 0]), ring(1200, 1200, 2400, [30000, 0, 0], 32), ring(60, 60, 400, [40000, 0, 0], 24), bowl(45, [50000, 0, 0])];
    expect(answers(parts)).toEqual([1, 1, 1, 1, 1]);
    expect(answers(parts, true)).toEqual([1, 1, 1, 1, 1]);
    // Leaning, its sides look along no axis.
    expect(answers([ring(60, 60, 1500, [0, 0, 0], 24).rotateX(0.7).rotateZ(0.4)])).toEqual([1]);
  });

  it('take a bent pane without rims for a pane', () => {
    const inside = new THREE.CylinderGeometry(597, 597, 1000, 32, 1, true);
    inside.setIndex([...inside.index!.array].reverse());
    expect(answers([new THREE.CylinderGeometry(603, 603, 1000, 32, 1, true), inside])).toEqual([0, 0]);
  });

  it('take a body for closed when a long edge meets two short ones', () => {
    // A block whose top is cut across; the sides still run along the whole edge.
    const block = new THREE.BoxGeometry(400, 300, 200).toNonIndexed();
    const p = [...block.getAttribute('position').array];
    const top: number[] = [];
    const rest: number[] = [];
    for (let i = 0; i < p.length; i += 9) ([2, 5, 8].every((k) => p[i + k] > 0) ? top : rest).push(...p.slice(i, i + 9));
    expect(top.length).toBe(18);
    const quad = (x0: number, x1: number) => [x0, -150, 100, x1, -150, 100, x1, 150, 100, x0, -150, 100, x1, 150, 100, x0, 150, 100];
    const cut = (parts: number[]) => sheetVertices(new THREE.BufferAttribute(new Float32Array([...rest, ...parts]), 3), null);
    expect(Math.max(...cut([...quad(-200, 70), ...quad(70, 200)]))).toBe(0);
    // With half of its top it is open, and its far side is too far off to be a back.
    expect(Math.min(...cut(quad(-200, 70)))).toBe(1);
  });

  it('take a body for closed when a face is drawn the wrong way round or does not quite meet the next', () => {
    const cube = new THREE.BoxGeometry(100, 100, 100);
    const turned = cube.clone();
    const [a, b, c, ...rest] = cube.index!.array;
    const [d, e, f, ...others] = rest;
    turned.setIndex([c, b, a, f, e, d, ...others]);
    expect(answer(turned)).toBe(0);
    /** Every face moved outwards by `gap`. */
    const loose = (g: THREE.BufferGeometry, gap: number) => {
      const [p, n] = [g.getAttribute('position'), g.getAttribute('normal')];
      for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + gap * n.getX(i), p.getY(i) + gap * n.getY(i), p.getZ(i) + gap * n.getZ(i));
      return g;
    };
    for (const gap of [0.05, 0.15, 0.25]) expect(answer(loose(cube.clone(), gap))).toBe(0);
    // A glass top with its rims: one body, one answer.
    expect(answer(loose(new THREE.BoxGeometry(2000, 1000, 30), 0.1))).toBe(0);
    // The rim of a fine tube is as short from corner to corner, and stays an end.
    expect(answer(new THREE.CylinderGeometry(2, 2, 100, 48, 1, true))).toBe(1);
  });

  it('take a bent tube of one sheet for a sheet, and a bent pane of two for a pane', () => {
    for (const r of [10, 50]) for (const bend of [600, 5 * r]) expect([r, bend, answer(new THREE.TorusGeometry(bend, r, 24, 64, 1.5 * Math.PI))]).toEqual([r, bend, 1]);
    // A fold of glass 8 mm thick without its two ends.
    const arc = (r: number) => Array.from({ length: 33 }, (_, i) => new THREE.Vector2(r * Math.cos(i / 16), r * Math.sin(i / 16)));
    const fold = new THREE.ExtrudeGeometry(new THREE.Shape([...arc(150), ...arc(142).reverse()]), { depth: 900, bevelEnabled: false, steps: 6 });
    const p = [...fold.getAttribute('position').array];
    const open: number[] = [];
    for (let i = 0; i < p.length; i += 9) if (p[i + 2] !== p[i + 5] || p[i + 5] !== p[i + 8]) open.push(...p.slice(i, i + 9));
    expect(open.length).toBeLessThan(p.length);
    expect(answer(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(open), 3)))).toBe(0);
  });

  it('judge glass that only moved as before, and read what is drawn alone', () => {
    const two = mergeGeometries([sheet(2000, 2000, [0, 0, 0]), sheet(2000, 2000, [0, 8, 0], Math.PI)]);
    const at = two.getAttribute('position') as THREE.BufferAttribute;
    expect(Math.max(...sheetVertices(at, two.index))).toBe(0);
    expect([...sheetVertices(at, two.index, null, undefined, { start: 0, count: 6 })]).toEqual([1, 1, 1, 1, 0, 0, 0, 0]);
  });

  // The same workload runs in CI and in the opt-in, single-worker timing check.
  const benchmark = process.env.OWNPLAN_BENCHMARK === '1';

  it('reuses the other 299 results after editing one element of a glass batch', () => {
    const many = Array.from({ length: 300 }, (_, i) => bowl(45, [(i % 20) * 120, Math.floor(i / 20) * 120, 0], 24, 12));
    const g = mergeGeometries(many).toNonIndexed();
    const position = g.getAttribute('position') as THREE.BufferAttribute;
    const own = position.count / many.length;
    const slots = new THREE.BufferAttribute(new Float32Array(position.count).map((_, i) => Math.floor(i / own)), 1);
    const time = (batch: THREE.BufferAttribute | null, misses?: number) => {
      const work = { elements: 0, cacheMisses: 0, translations: 0 };
      const t0 = performance.now();
      const result = sheetVertices(position, null, batch, undefined, undefined, work);
      const ms = performance.now() - t0;
      expect(result.every((v) => v === 1)).toBe(true);
      if (misses !== undefined) expect(work).toMatchObject({ elements: 300, cacheMisses: misses });
      return ms;
    };
    const initial = time(null);
    const first = time(slots);
    const edit = () => {
      for (let i = 0; i < own; i++) position.setZ(i, position.getZ(i) + 10);
      return time(slots, 1);
    };
    const changed = edit();
    // A repeated read should have zero misses. Preserve the original three-call budget.
    const repeated = [time(slots, 0), time(slots, 0)];
    if (benchmark) {
      const times = [changed, ...Array.from({ length: 29 }, edit)].sort((a, b) => a - b);
      const threeCalls = changed + repeated[0] + repeated[1];
      console.info('Glass batch (ms)', { initial, first, threeCalls, median: times[14], p95: times[28] });
      expect(initial).toBeLessThan(15000);
      expect(first).toBeLessThan(15000);
      expect(threeCalls).toBeLessThan(Math.max(50, first / 2));
    }
  });

  it('recognises 4,000 translated double panes and rechecks a deformed pane', () => {
    const facade = (count: number) => {
      const parts = Array.from({ length: count }, (_, i) => {
        const [x, z] = [(i % 100) * 1250, Math.floor(i / 100) * 1250];
        return [sheet(1200, 1200, [x, 0, z]), sheet(1200, 1200, [x, 8, z], Math.PI)];
      });
      return mergeGeometries(parts.flat()).toNonIndexed().getAttribute('position') as THREE.BufferAttribute;
    };
    let moved = 0;
    const time = (count: number): number => {
      const p = facade(count);
      const runs = [1, 2, 3].map(() => {
        // Another size each time, or the answer is known.
        moved++;
        for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) * (1 + moved / 1000));
        const t0 = performance.now();
        const out = sheetVertices(p, null);
        const ms = performance.now() - t0;
        expect(out.every((v) => v === 0)).toBe(true);
        return ms;
      });
      return Math.min(...runs);
    };
    if (benchmark) time(500);
    const few = benchmark ? time(500) : 0;
    const many = benchmark ? time(4000) : 0;
    // Dragged along they are known again, as long as nothing in them changes.
    const p = facade(4000);
    sheetVertices(p, null);
    const steps = [1, 2, 3].map(() => {
      for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + 333.3, p.getY(i) - 71.7, p.getZ(i));
      const work = { elements: 0, cacheMisses: 0, translations: 0 };
      const t0 = performance.now();
      const result = sheetVertices(p, null, null, undefined, undefined, work);
      const ms = performance.now() - t0;
      expect(work.translations).toBe(1);
      expect(result.every((v) => v === 0)).toBe(true);
      return ms;
    });
    if (benchmark) {
      console.info('Double panes (ms)', { few, many, steps });
      expect(many).toBeLessThan(20 * few);
      expect(Math.min(...steps)).toBeLessThan(many / 2);
    }
    for (let i = 0; i < 6; i++) p.setY(i, p.getY(i) + 900);
    expect([...sheetVertices(p, null).subarray(0, 18)]).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
  });

  it('respects offset arrays, partial draw ranges, empty ranges and interleaved attributes', () => {
    const plane = sheet(2000, 2000, [0, 0, 0]).toNonIndexed().getAttribute('position');
    const store = new Float32Array(50);
    store.set(plane.array, 12);
    const p = new THREE.BufferAttribute(store.subarray(3, 30), 3);
    expect([...sheetVertices(p, null, null, undefined, { start: 3, count: 6 })]).toEqual([0, 0, 0, 1, 1, 1, 1, 1, 1]);
    expect(sheetVertices(p, null, null, undefined, { start: 9, count: 0 }).some(Boolean)).toBe(false);
    const data = new THREE.InterleavedBuffer(new Float32Array(6 * 4), 4);
    const attr = new THREE.InterleavedBufferAttribute(data, 3, 1);
    for (let i = 0; i < 6; i++) attr.setXYZ(i, plane.getX(i), plane.getY(i), plane.getZ(i));
    expect([...sheetVertices(attr, null)]).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it('rechecks changed slot assignments and same-size replacement positions', () => {
    const g = mergeGeometries([sheet(1000, 1000, [0, 0, 0]), sheet(1000, 1000, [0, 8, 0], Math.PI)]).toNonIndexed();
    const slots = new THREE.BufferAttribute(new Float32Array(12), 1);
    const mesh = new THREE.Mesh(g.setAttribute('batchSlot', slots));
    const check = (value: number) => {
      markSheets(mesh);
      expect(g.getAttribute(SHEET_ATTRIBUTE).array.every((v) => v === value)).toBe(true);
    };
    check(0);
    slots.array.fill(1, 6);
    slots.needsUpdate = true;
    check(1);
    g.deleteAttribute('batchSlot');
    check(0);
    const p = g.getAttribute('position').clone();
    for (let i = 0; i < 6; i++) p.setY(i, 900);
    g.setAttribute('position', p);
    check(1);
  });

  it('write the answer once, and again when the faces change', () => {
    const mesh = new THREE.Mesh(sheet(2000, 2000, [0, 0, 0]));
    markSheets(mesh);
    const first = mesh.geometry.getAttribute(SHEET_ATTRIBUTE) as THREE.BufferAttribute;
    expect(first.getX(0)).toBe(1);
    markSheets(mesh);
    expect(mesh.geometry.getAttribute(SHEET_ATTRIBUTE)).toBe(first);
    expect(first.version).toBe(0);
    mesh.geometry = box(2000, 20, 2000, [0, 0, 0]);
    markSheets(mesh);
    expect(mesh.geometry.getAttribute(SHEET_ATTRIBUTE).getX(0)).toBe(0);
  });
});

describe('water in sight', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const setup = () => {
    let seen = true;
    const live = new Set<object>();
    /** Pictures drawn, and after how many more an answer arrives. */
    const time = { now: 0, late: 0 };
    const gl = {
      ANY_SAMPLES_PASSED: 1,
      QUERY_RESULT_AVAILABLE: 2,
      QUERY_RESULT: 3,
      createQuery: () => {
        const q = { seen, born: time.now };
        live.add(q);
        return q;
      },
      beginQuery: vi.fn(),
      endQuery: vi.fn(),
      deleteQuery: (q: object) => void live.delete(q),
      getQueryParameter: (q: { seen: boolean; born: number }, what: number) => (what === 2 ? time.now >= q.born + time.late : q.seen),
    };
    /** Tiles drawn, and whether one shows. */
    const tiles: THREE.Vector3[] = [];
    let open: (p: THREE.Vector3) => boolean = () => true;
    const renderer = {
      getContext: () => gl,
      renderBufferDirect: (_camera: unknown, _scene: unknown, _geometry: unknown, _material: unknown, tile: THREE.Mesh) => {
        const at = new THREE.Vector3().setFromMatrixPosition(tile.matrixWorld);
        tiles.push(at);
        ([...live].pop() as { seen: boolean }).seen = open(at);
      },
    } as unknown as THREE.WebGLRenderer;
    const material = new THREE.MeshStandardMaterial();
    markMirrored(material);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
    const eye = new THREE.PerspectiveCamera();
    const more = vi.fn();
    const sight = new WaterSight(more);
    const draw = (camera: THREE.Camera = eye, wears: THREE.Material = material) => {
      mesh.onBeforeRender(renderer, undefined as never, camera, undefined as never, wears, undefined as never);
      mesh.onAfterRender(renderer, undefined as never, camera, undefined as never, wears, undefined as never);
    };
    const frame = () => {
      sight.watch([mesh], eye);
      const hidden = sight.hidden(mesh);
      sight.count(renderer, eye);
      draw();
      return hidden;
    };
    return { gl, time, renderer, live, mesh, eye, more, sight, draw, frame, tiles, show: (v: boolean) => void (seen = v), hide: (f: typeof open) => void (open = f) };
  };

  it('is hidden after two pictures without it, and seen with the first that shows it', () => {
    const { frame, show } = setup();
    expect([frame(), frame()]).toEqual([false, false]);
    show(false);
    expect([frame(), frame(), frame(), frame()]).toEqual([false, false, true, true]);
    show(true);
    expect([frame(), frame(), frame()]).toEqual([true, false, false]);
  });

  it('learns nothing from a picture that lacks a draw', () => {
    const { frame, show, live, renderer } = setup();
    const gate = openProgramGate(Object.assign(renderer, { domElement: { addEventListener: () => {} }, info: { programs: null }, clear: () => {}, getRenderTarget: () => null }));
    show(false);
    const lacking = () => {
      let hidden = false;
      gate.run(() => void (hidden = frame()), { lacking: true });
      return hidden;
    };
    expect([lacking(), lacking(), lacking(), lacking()]).toEqual([false, false, false, false]);
    expect(live.size).toBe(0);
    expect([frame(), frame(), frame()]).toEqual([false, false, true]);
  });

  it('asks for the frames it needs while the view rests, and then for no more', () => {
    const { frame, show, more } = setup();
    show(false);
    for (let i = 0; i < 4; i++) {
      frame();
      vi.runAllTimers();
    }
    expect(more).toHaveBeenCalledTimes(2);
  });

  it('counts the picture of the eye alone, and takes a jump of the view for another one', () => {
    const { gl, draw, frame, show, eye, sight, mesh, renderer } = setup();
    show(false);
    frame();
    expect(gl.beginQuery).toHaveBeenCalledTimes(1);
    draw(new THREE.PerspectiveCamera());
    draw(eye, new THREE.MeshNormalMaterial());
    expect(gl.beginQuery).toHaveBeenCalledTimes(1);
    frame();
    expect(frame()).toBe(true);
    eye.position.set(9000, 0, 0);
    eye.updateMatrixWorld();
    expect(frame()).toBe(false);
    // Of water 100 m away the same step shows nothing new.
    const step = () => {
      eye.position.x += 9000;
      eye.updateMatrixWorld();
      sight.watch([mesh], eye, () => 100000);
      const hidden = sight.hidden(mesh);
      sight.count(renderer, eye);
      draw();
      return hidden;
    };
    expect([step(), step(), step(), step()]).toEqual([false, true, true, true]);
  });

  it.each([1, 3, 6])('leaves the mirror as it is while the eye zooms, pans and orbits far away, answers %i pictures late', (late) => {
    const { time, renderer, sight, draw, mesh, hide } = setup();
    time.late = late;
    const water = (id: number, x0: number, y0: number, x1: number, y1: number): MirrorPlane => ({
      id,
      kind: 'water',
      normal: new THREE.Vector3(0, 0, 1),
      d: 0,
      area: (x1 - x0) * (y1 - y0),
      corners: [new THREE.Vector3(x0, y0, 0), new THREE.Vector3(x1, y0, 0), new THREE.Vector3(x1, y1, 0), new THREE.Vector3(x0, y1, 0)],
    });
    // A lake in open view, and nearer a pond that would win by its size, but a hedge leaves little of it.
    const planes = [water(1, -40000, -60000, 40000, 0), water(2, -20000, 5000, 20000, 30000)];
    hide((p) => p.y < 2000 || p.x > 14000);
    const camera = new THREE.PerspectiveCamera(45, 1.3, 10, 400000);
    camera.up.set(0, 0, 1);
    const slot = [emptySlot()];
    const log: string[] = [];
    const picture = (at: [number, number, number], to: [number, number, number]) => {
      time.now++;
      camera.position.set(...at);
      camera.lookAt(...to);
      camera.updateMatrixWorld();
      const view = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      sight.watch([mesh], camera, () => camera.position.z);
      const found = mirrorCandidates(planes, camera.position, view, (p, places, worth) => sight.share(p.id, places, worth));
      stepSlots(slot, found.filter((c) => c.plane.kind === 'water'), 16);
      sight.count(renderer, camera);
      draw(camera);
      log.push(`${slot[0].id}@${slot[0].fade.toFixed(2)}`);
    };
    for (let i = 0; i < 40; i++) picture([0, 70000, 16000], [0, -5000, 0]);
    expect(log.pop()).toBe('1@1.00');
    log.length = 0;
    // In and out again, aside and back, and round, 3 m and more in each picture.
    const there = Array.from({ length: 11 }, (_, i) => i);
    const wander = [...there, ...[...there].reverse()];
    for (const i of wander) picture([0, 70000 - 3000 * i, 16000 - 600 * i], [0, -5000, 0]);
    for (const i of wander) picture([3000 * i, 70000, 16000], [3000 * i, -5000, 0]);
    for (const i of wander) picture([75000 * Math.sin(i / 20), -5000 + 75000 * Math.cos(i / 20), 16000], [0, -5000, 0]);
    expect([...new Set(log)]).toEqual(['1@1.00']);
    sight.dispose();
  });

  it('tells how much of a water shows, place by place', () => {
    const { live, renderer, mesh, sight, frame, draw, tiles, hide, more, eye } = setup();
    const places = [-3, -1, 1, 3].map((x) => new THREE.Vector3(x * 100, 0, -1000));
    const look = () => {
      sight.watch([mesh], eye);
      const share = sight.share(7, places, [1, 1, 0.1, 0.1]);
      sight.count(renderer, eye);
      draw();
      return share;
    };
    hide((p) => p.x < 200);
    expect(look()).toBeUndefined();
    expect(tiles).toHaveLength(4);
    // A little before the water, or its own plane would hide the tile.
    expect(tiles[0].z).toBeCloseTo(-999, 6);
    vi.runAllTimers();
    // The answer may hand the mirror to another water.
    expect(more).toHaveBeenCalledTimes(1);
    expect(look()).toMatchObject({ share: expect.closeTo(2.1 / 4, 9), sure: true });
    vi.runAllTimers();
    expect(more).toHaveBeenCalledTimes(1);
    hide(() => false);
    look();
    expect(look()).toEqual({ share: 0, sure: true });
    // Out of sight for a while it is still known.
    frame();
    frame();
    expect(look()).toEqual({ share: 0, sure: true });
    vi.runAllTimers();
    // From elsewhere that is the last word until the card answers, and then another picture is due.
    more.mockClear();
    eye.position.x = 9000;
    eye.updateMatrixWorld();
    expect(look()).toEqual({ share: 0, sure: false });
    vi.runAllTimers();
    expect(more).toHaveBeenCalledTimes(1);
    expect(look()).toEqual({ share: 0, sure: true });
    sight.dispose();
    expect(live.size).toBe(0);
  });

  it.each([2, 40, 300])('comes to rest before an eye that rests, with %i waters in view', (n) => {
    const { mesh, sight, renderer, draw, more, eye, live } = setup();
    const at = [new THREE.Vector3(0, 0, -1000)];
    const picture = () => {
      sight.watch([mesh], eye);
      const shares = Array.from({ length: n }, (_, id) => sight.share(id, at, [1]));
      sight.count(renderer, eye);
      draw();
      more.mockClear();
      vi.runAllTimers();
      return { shares, again: more.mock.calls.length > 0 };
    };
    expect(picture().again).toBe(true);
    for (let i = 0; i < 3; i++) {
      const { shares, again } = picture();
      expect(shares.every((s) => s?.sure && s.share === 1)).toBe(true);
      expect(again).toBe(false);
    }
    // What left the picture is forgotten in time.
    for (let id = n; id < n + 1000; id++) {
      sight.watch([mesh], eye);
      sight.share(id, at, [1]);
      sight.count(renderer, eye);
      draw();
      vi.runAllTimers();
    }
    expect((sight as unknown as { known: Map<number, unknown> }).known.size).toBeLessThan(40);
    sight.dispose();
    expect(live.size).toBe(0);
  });

  it('leaves the mesh and the card as it found them', () => {
    const { live, mesh, frame, sight } = setup();
    frame();
    expect(live.size).toBe(1);
    sight.dispose();
    expect(live.size).toBe(0);
    expect(Object.prototype.hasOwnProperty.call(mesh, 'onBeforeRender')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(mesh, 'onAfterRender')).toBe(false);
  });
});
