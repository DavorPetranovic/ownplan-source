import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createSyntheticPlant, createVegetation, INSTANCE_STRIDE, MIRROR_QUALITY, QUALITY, WIND_GLSL } from '../src/render/vegetation/engine';

const plant = createSyntheticPlant();

/** The vertex and fragment shader of a plant object, as three would compile them. */
function shaders(o: THREE.Mesh | THREE.Points): { vertexShader: string; fragmentShader: string; uniforms: Record<string, THREE.IUniform> } {
  const { vertexShader, fragmentShader } = THREE.ShaderLib.standard;
  const shader = { vertexShader, fragmentShader, uniforms: {} };
  (o.material as THREE.Material).onBeforeCompile(shader as never, null as never);
  return shader;
}

function camera(y = -20_000): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(45, 1.6, 10, 1e7);
  c.up.set(0, 0, 1);
  c.position.set(0, y, 1700);
  c.lookAt(0, 0, 3000);
  c.updateMatrixWorld();
  return c;
}

const row = (n: number) => {
  const d = new Float32Array(n * INSTANCE_STRIDE);
  for (let i = 0; i < n; i++) d.set([(i - (n - 1) / 2) * 3000, 0, 0, 1, i, i / n, 0, 0], i * INSTANCE_STRIDE);
  return d;
};

const light = { sunDir: new THREE.Vector3(0, 0, 1) };

type Drawn = (THREE.Mesh | THREE.Points) & { geometry: THREE.InstancedBufferGeometry };
/** Every object that draws plants; the casters stand in a group of their own. */
const children = (g: THREE.Group): Drawn[] => {
  const out: Drawn[] = [];
  g.traverse((o) => void ((o as Drawn).geometry?.getAttribute('aPlace') && out.push(o as Drawn)));
  return out;
};
const colour = (g: THREE.Group) => children(g).filter((o) => o.visible && !o.castShadow);
const casters = (g: THREE.Group) => children(g).filter((o) => o.visible && o.castShadow);

it('shows the casters between its two gates and at no other time', () => {
  const v = createVegetation();
  const [open, room, close] = v.group.children as [THREE.Mesh, THREE.Group, THREE.Mesh];
  const meet = (o: THREE.Mesh): void => (o.onBeforeShadow as () => void)();
  expect(room.visible).toBe(false);
  meet(open);
  expect(room.visible).toBe(true);
  meet(close);
  expect(room.visible).toBe(false);
  v.dispose();
});

/** Run three's hooks by hand: the count an object would be drawn with in each pass. */
function passes(o: Drawn): { color: number; shadow: number } {
  const renderer = {
    getRenderTarget: () => null,
    getCurrentViewport: (v: THREE.Vector4) => v.set(0, 0, 800, 600),
    getContext: () => ({ getContextAttributes: () => ({ antialias: true }) }),
  } as unknown as THREE.WebGLRenderer;
  const none = null as never;
  o.onBeforeRender(renderer, none, none, o.geometry, none, none);
  const color = o.geometry.instanceCount;
  o.onBeforeShadow(renderer, o as never, none, none, o.geometry, o.customDepthMaterial as never, none);
  return { color, shadow: o.geometry.instanceCount };
}

describe('vegetation engine', () => {
  const make = (n = 5) => {
    const v = createVegetation();
    v.setSpecies([plant]);
    v.setInstances(row(n), n);
    return v;
  };

  it('is complete after one update', () => {
    const v = make();
    v.update(camera(), 1000, light, 0);
    const s = v.stats();
    expect(s.instances).toBe(5);
    expect(s.visible).toBe(5);
    expect(s.perLevel[0]).toBe(5);
    expect(s.triangles).toBe((5 * plant.manifest.meshes[0].indexCount) / 3);
    expect(s.drawCalls).toBe(2);
    expect(colour(v.group).length).toBe(2);
    for (const o of colour(v.group)) expect(passes(o)).toEqual({ color: 5, shadow: 0 });
    v.dispose();
  });

  it('casts with objects that the colour pass does not draw', () => {
    const v = make();
    v.update(camera(), 1000, light, 0);
    expect(casters(v.group).length).toBe(1);
    expect(passes(casters(v.group)[0])).toEqual({ color: 0, shadow: 5 });
    // The caster does not change when the camera moves away or turns round.
    const range = { ...casters(v.group)[0].geometry.drawRange };
    const far = camera(-900_000);
    v.update(far, 1000, light, 0);
    expect(casters(v.group)[0].geometry.drawRange).toEqual(range);
    far.lookAt(0, -2e6, 0);
    v.update(far, 1000, light, 0);
    expect(v.stats().visible).toBe(0);
    expect(passes(casters(v.group)[0]).shadow).toBe(5);
    v.dispose();
  });

  it('casts with the light mesh when the shadow map is fine enough, else with voxels', () => {
    const v = make();
    const sun = new THREE.DirectionalLight();
    sun.position.set(30_000, 0, 60_000);
    sun.shadow.mapSize.set(2048, 2048);
    const fit = (r: number) => {
      Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 10, far: 200_000 });
      sun.shadow.camera.updateProjectionMatrix();
      v.update(camera(), 1000, { ...light, sun }, 0);
      return casters(v.group);
    };
    expect(fit(15_000).every((o) => (o as THREE.Mesh).isMesh)).toBe(true);
    const coarse = fit(500_000);
    expect(coarse.length).toBe(1);
    expect((coarse[0] as THREE.Points).isPoints).toBe(true);
    v.dispose();
  });

  describe('a garden that the near shadow map covers as a whole', () => {
    const sunLight = (): THREE.DirectionalLight => {
      const l = new THREE.DirectionalLight();
      l.position.set(20_000, -10_000, 60_000);
      Object.assign(l.shadow.camera, { left: -25_000, right: 25_000, top: 25_000, bottom: -25_000, near: 10, far: 200_000 });
      l.shadow.camera.updateProjectionMatrix();
      l.shadow.mapSize.set(2048, 2048);
      l.shadow.autoUpdate = false;
      return l;
    };
    /** Plants that cast with a mesh, and whether the near map was asked for, after the eye went to `c`. */
    const garden = (triangleBudget: number) => {
      const v = make(9);
      v.setQuality({ ...QUALITY.high, triangleBudget });
      const lights = { ...light, sun: sunLight(), sunFar: sunLight() };
      return (c: THREE.PerspectiveCamera): { meshes: number; drawn: boolean } => {
        lights.sun.shadow.needsUpdate = false;
        v.update(c, 1000, { ...lights, eye: c, eyePx: 1000 }, 0);
        const target = { getRenderTarget: () => null } as unknown as THREE.WebGLRenderer;
        let meshes = 0;
        for (const o of casters(v.group)) {
          if (!(o as THREE.Mesh).isMesh) continue;
          o.onBeforeShadow(target, o as never, null as never, lights.sun.shadow.camera, o.geometry, o.customDepthMaterial as never, null as never);
          meshes = Math.max(meshes, o.geometry.instanceCount);
        }
        return { meshes, drawn: lights.sun.shadow.needsUpdate };
      };
    };
    const look = (x: number, y: number, toX = 0, toY = 0): THREE.PerspectiveCamera => {
      const c = camera(y);
      c.position.x = x;
      c.lookAt(toX, toY, 1_700);
      c.updateMatrixWorld();
      return c;
    };

    it('keeps its leaf meshes from afar to close by, and draws no map for a moving eye', () => {
      const see = garden(QUALITY.high.triangleBudget);
      expect(see(look(0, -250_000)).meshes).toBe(9);
      for (const c of [look(0, -27_000), look(0, -4_000), look(0, -4_000, 50_000, 0)]) expect(see(c)).toEqual({ meshes: 9, drawn: false });
    });

    it('beyond the budget, chooses again when the eye has gone elsewhere, and stays calm in between', () => {
      const light1 = plant.manifest.meshes[1].indexCount / 3;
      // Half of the budget is for shadows: three of nine.
      const see = garden(2 * 3.5 * light1);
      see(look(0, -250_000));
      expect(see(look(-9_000, -12_000, -9_000))).toEqual({ meshes: 3, drawn: true });
      // It wavers, and then turns by half a degree a frame.
      for (const x of [-8_000, -10_000, -8_500, -9_500]) expect(see(look(x, -12_000, x)).drawn).toBe(false);
      let draws = 0;
      for (let i = 1; i <= 120; i++) {
        const a = (i * Math.PI) / 360;
        if (see(look(-9_000, -12_000, -9_000 + 1e5 * Math.sin(a), -12_000 + 1e5 * Math.cos(a))).drawn) draws++;
      }
      expect(draws).toBeGreaterThan(1);
      expect(draws).toBeLessThanOrEqual(4);
    });
  });

  it('marks its objects, ignores picking and reports fixed bounds', () => {
    const v = make();
    v.update(camera(), 1000, light, 0);
    const near = new THREE.Box3().setFromObject(v.group);
    v.update(camera(-500_000), 1000, light, 0);
    expect(new THREE.Box3().setFromObject(v.group)).toEqual(near);
    expect(near.max.z).toBeGreaterThan(plant.manifest.heightMm);
    expect(near.min.x).toBeLessThan(-6000);
    const ray = new THREE.Raycaster(new THREE.Vector3(0, -20_000, 3000), new THREE.Vector3(0, 1, 0));
    expect(ray.intersectObject(v.group, true)).toEqual([]);
    v.group.traverse((o) => expect(o.userData.vegetation).toBe(true));
    v.dispose();
  });

  it('plans again only when something changed', () => {
    const v = make(50);
    const c = camera();
    v.update(c, 1000, light, 0);
    const buffers = () =>
      children(v.group).map((o) => (o.geometry.getAttribute('aPlace') as THREE.InterleavedBufferAttribute).data.version);
    const before = buffers();
    v.update(c, 1000, light, 1);
    v.update(c, 1000, light, 2);
    expect(buffers()).toEqual(before);
    c.position.x += 100;
    v.update(c, 1000, light, 3);
    expect(buffers()).not.toEqual(before);
    const moved = buffers();
    v.setQuality(QUALITY.laptop);
    v.update(c, 1000, light, 3);
    expect(buffers()).not.toEqual(moved);
    v.dispose();
  });

  it('forces levels', () => {
    const v = make();
    for (let level = 0; level < 9; level++) {
      v.forceLevel(level);
      v.update(camera(), 1000, light, 0);
      expect(v.stats().perLevel[level]).toBe(5);
    }
    v.forceLevel(null);
    v.update(camera(), 1000, light, 0);
    expect(v.stats().perLevel[0]).toBe(5);
    v.dispose();
  });

  it('takes more or fewer plants later', () => {
    const v = make(2);
    v.update(camera(), 1000, light, 0);
    v.setInstances(row(200), 200);
    v.update(camera(), 1000, light, 0);
    expect(v.stats().instances).toBe(200);
    v.setInstances(new Float32Array(0), 0);
    v.update(camera(), 1000, light, 0);
    expect(v.stats().visible).toBe(0);
    expect(colour(v.group).length).toBe(0);
    expect(() => v.setInstances(new Float32Array(8), 2)).toThrow(/2 instances need 24 floats/);
    v.dispose();
  });

  it('shows each mirror what stands before it, and then the viewer his own view again', () => {
    const v = make(1);
    // One plant before the viewer, three behind.
    const data = new Float32Array(4 * INSTANCE_STRIDE);
    [0, -60_000, -70_000, -80_000].forEach((y, i) => data.set([0, y, 0, 1, i, i / 4, 0, 0, 1, 0, 0, 0], i * INSTANCE_STRIDE));
    v.setInstances(data, 4);
    const points = { ...MIRROR_QUALITY.high, triangleBudget: 0 };
    const back = camera(-40_000);
    back.lookAt(0, -80_000, 3000);
    back.updateMatrixWorld();
    const other = camera(-40_000);
    const eye = camera();
    const seen = () => Math.max(0, ...colour(v.group).map((o) => passes(o).color));
    const rows = () => colour(v.group).map((o) => Array.from((o.geometry.getAttribute('aPlace') as THREE.InterleavedBufferAttribute).data.array.slice(0, 12)));
    v.update(eye, 1000, light, 0);
    const first = rows();
    expect(seen()).toBe(1);
    const all = () => colour(v.group).reduce((n, o) => n + passes(o).color * (o.geometry.index ? 0 : 1), 0);

    for (let frame = 0; frame < 2; frame++) {
      v.showMirror(back, 500, points);
      expect(all()).toBe(3);
      v.showMirror(other, 500, points);
      expect(all()).toBe(1);
      v.showEye();
      expect(seen()).toBe(1);
      expect(rows()).toEqual(first);
    }
    // Other plants: every view follows.
    v.setInstances(data, 1);
    v.update(eye, 1000, light, 0);
    v.showMirror(back, 500, points);
    expect(all()).toBe(0);
    v.showEye();
    expect(seen()).toBe(1);

    // A mirror that leaves frees what it had, and no more; the next one takes its place.
    const eyes = new Set(colour(v.group).map((o) => o.geometry));
    v.showMirror(other, 500, points);
    const left = new Set(colour(v.group).map((o) => o.geometry));
    for (const g of [...left]) g.addEventListener('dispose', () => left.delete(g));
    const shared = new Set<object>();
    for (const g of [...eyes]) g.addEventListener('dispose', () => shared.add(g));
    v.showEye();
    v.forgetMirror(other);
    expect(left.size).toBe(0);
    expect(shared.size).toBe(0);
    expect(rows()).toEqual(first);
    v.forgetMirror(other);

    // Objects of a mirror's own go with the rest.
    v.showMirror(other, 500, points);
    const gone = new Set(colour(v.group).map((o) => o.geometry));
    for (const g of [...gone]) g.addEventListener('dispose', () => gone.delete(g));
    v.dispose();
    expect(gone.size).toBe(0);
  });

  it('draws less in a mirror than the viewer sees, and leaves out what is only a few pixels tall', () => {
    const v = make(1);
    const c = camera();
    v.update(c, 1000, light, 0);
    expect(v.stats().perLevel[0]).toBe(1);
    v.showMirror(c, 1000, { ...MIRROR_QUALITY.high, triangleBudget: 0 });
    expect(colour(v.group).every((o) => !o.geometry.index)).toBe(true);
    v.setInstances(new Float32Array([0, 0, 0, 0.002, 0, 0, 0, 0, 1, 0, 0, 0]), 1);
    v.update(c, 1000, light, 0);
    v.showMirror(c, 1000, MIRROR_QUALITY.high);
    expect(colour(v.group)).toEqual([]);
    v.showEye();
    expect(colour(v.group).length).toBe(1);
    v.dispose();
  });

  it('frees every geometry, material and texture', () => {
    const v = make();
    v.update(camera(), 1000, light, 0);
    const alive = new Set<object>();
    for (const o of children(v.group)) {
      const m = o.material as THREE.MeshStandardMaterial;
      for (const x of [o.geometry, m, m.map, o.customDepthMaterial]) {
        if (!x) continue;
        alive.add(x);
        (x as THREE.EventDispatcher<{ dispose: object }>).addEventListener('dispose', () => alive.delete(x));
      }
    }
    expect(alive.size).toBeGreaterThan(10);
    v.dispose();
    expect(alive.size).toBe(0);
    expect(v.group.children.length).toBe(0);
  });

  it('patches every chunk it replaces in this three version', () => {
    const v = make();
    v.update(camera(), 1000, light, 0);
    for (const o of children(v.group)) {
      for (const m of [o.material as THREE.Material, o.customDepthMaterial]) {
        if (!m) continue;
        const lib = (m as THREE.MeshDepthMaterial).isMeshDepthMaterial ? THREE.ShaderLib.depth : THREE.ShaderLib.physical;
        const shader = { uniforms: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
        m.onBeforeCompile(shader as never, null as never);
        expect(shader.vertexShader).toContain('vegPlace(');
        expect(shader.vertexShader).toContain('vegWindOffset(');
        expect(Object.keys(shader.uniforms)).toContain('uVegWind');
        if (lib === THREE.ShaderLib.physical) {
          expect(shader.fragmentShader).toContain('void vegDirect(');
          expect(shader.fragmentShader).not.toContain('lights_physical');
        }
      }
    }
    v.dispose();
  });

  it('lets the shadow map go at its far end as well as at its sides', () => {
    const veg = createVegetation({ quality: QUALITY.high });
    veg.setSpecies([plant]);
    veg.setInstances(row(1), 1);
    veg.update(camera(), 600, light, 0);
    const { fragmentShader } = shaders(colour(veg.group)[0]);
    const rule = (s: string) => [...s.matchAll(/smoothstep\(\s*(0\.86|0\.93),\s*([\d.]+)/g)].map((m) => `${m[1]}-${m[2]}`);
    const fade = ['0.86-0.98', '0.93-0.99'];
    // Once where the map's shadow ends, once where the plant's own shade takes over.
    expect(rule(fragmentShader)).toEqual([...fade, ...fade]);
  });

  it('has an early way out of the wind shader for strength zero', () => {
    expect(WIND_GLSL).toContain('if ( strength <= 0.0 ) return vec3( 0.0 );');
  });
});
