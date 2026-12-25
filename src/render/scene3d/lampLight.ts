/**
 * What the light of the lamps in the model reaches. No React.
 *
 * When a lamp or something that casts shadows changes, how far the light of
 * each lamp gets is drawn once, every way round it. The strongest lamps keep
 * that picture, and a frame looks it up, so a wall, a slab or a roof ends
 * their light. From the same pictures come the patches of ceiling, wall and
 * floor the light falls on; what those patches give on, and the lamps beyond
 * the fixed number, is gathered in a coarse grid of points that see them
 * (`lampGrid.ts`). Lamps far apart light spaces of their own (`lampSpaces`).
 *
 * All of it lies in one texture that reaches the shaders as the shadow map of
 * a fourth black directional light (`lampShader.ts`). A drawn frame only reads
 * it: no noise, nothing that settles, nothing that changes with the view.
 */
import * as THREE from 'three';
import type { Quality3D } from '@state/realLight';
import { CASTER_LAYER, createCasterDepth, keepRenderer } from './casterDepth';
import { LAMP_LINE, beamShare, lampPatches, lampSpaces, type LampEntry, type LampPatch, type LampSample } from './lampEntries';
import { ROUND, createLampGrid, fitLampGrid, type LampGrid } from './lampGrid';
import { LAMP_GUARD, LAMP_HEAD, LAMP_SLOTS, LAMP_SPACES, LAMP_TEXELS, OCTA } from './lampShader';

/** By quality: lights with a shadow of their own, the side of their picture and of one of the six views it is folded from, patches of a space that give light on, and the part of the texture its grid fills. */
const COST: Record<Quality3D, { slots: number; tile: number; face: number; patches: number; grid: [number, number] }> = {
  high: { slots: LAMP_SLOTS, tile: 384, face: 768, patches: 32, grid: [1536, 1344] },
  laptop: { slots: 6, tile: 256, face: 384, patches: 16, grid: [1024, 384] },
};

/** The longest part of a line lamp with a shadow of its own, mm, and the light (lux) below which a lamp has ended. */
export const LAMP_REACH_OF: Record<Quality3D, { piece: number; dark: number }> = { high: { piece: 2000, dark: 0.6 }, laptop: { piece: 2400, dark: 3 } };

/** Lamps past the ones with a shadow of their own that still count, strongest first. */
const MOST = 48;
/** Side of the folded picture the patches are read from. */
const COARSE = 24;
/** A lamp's own housing, nearer than this (mm), does not shade it. */
const NEAR = 30;
/** Where nothing stands in the way, m. */
const NOTHING = 1000;

/** Light a surface gives on, and what is added for the light that has gone round more than once. */
const ALBEDO = 0.55;
const AGAIN = 1.6;

/** The six views: the way each looks and the two ways across it. */
const FACES = (
  [
    [[1, 0, 0], [0, 1, 0]],
    [[-1, 0, 0], [0, 1, 0]],
    [[0, 1, 0], [0, 0, 1]],
    [[0, -1, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0]],
    [[0, 0, -1], [1, 0, 0]],
  ] as const
).map(([d, u]) => {
  const dir = new THREE.Vector3(...d);
  const up = new THREE.Vector3(...u);
  return { dir, up, right: new THREE.Vector3().crossVectors(dir, up) };
});

const half = (v: number): number => THREE.DataUtils.fromHalfFloat(THREE.DataUtils.toHalfFloat(v));

const VERTEX = 'void main() { gl_Position = vec4( position.xy, 0.0, 1.0 ); }';

/**
 * Six views of depth folded into one square, in metres from the lamp. The
 * texels round the edge repeat what lies past it. A texel that holds an edge
 * keeps both sides of it: r what is near, g what lies past it, b how much of
 * the texel sees past. So the edge of a shadow has no steps.
 */
const foldFragment = (face: number): string => /* glsl */ `
precision highp float;
#include <packing>
uniform highp sampler2D uDepth;
uniform vec2 uAt;
uniform float uSide;
uniform float uGuard;
uniform vec2 uRange;
uniform vec3 uDir[ 6 ];
uniform vec3 uRight[ 6 ];
uniform vec3 uUp[ 6 ];
${OCTA}
float away( vec2 px ) {
	vec2 o = 2.0 * ( px - uAt - uGuard ) / ( uSide - 2.0 * uGuard ) - 1.0;
	if ( abs( o.x ) > 1.0 ) o = vec2( sign( o.x ) * 2.0 - o.x, - o.y );
	if ( abs( o.y ) > 1.0 ) o = vec2( - o.x, sign( o.y ) * 2.0 - o.y );
	vec3 d = lampUnfold( o );
	vec3 a = abs( d );
	int face = a.x >= a.y && a.x >= a.z ? ( d.x > 0.0 ? 0 : 1 ) : a.y >= a.z ? ( d.y > 0.0 ? 2 : 3 ) : ( d.z > 0.0 ? 4 : 5 );
	float along = dot( d, uDir[ face ] );
	vec2 uv = 0.5 + 0.5 * vec2( dot( d, uRight[ face ] ), dot( d, uUp[ face ] ) ) / along;
	ivec2 at = ivec2( clamp( uv, 0.0, 0.9999 ) * ${face.toFixed(1)} ) + ivec2( face % 3, face / 3 ) * ${face};
	float z = unpackRGBAToDepth( texelFetch( uDepth, at, 0 ) );
	return z >= 0.99999 ? ${NOTHING.toFixed(1)} : 0.001 * uRange.x * uRange.y / ( uRange.y - z * ( uRange.y - uRange.x ) ) / along;
}
void main() {
	float middle = away( gl_FragCoord.xy );
	gl_FragColor = vec4( middle, middle, 1.0, 1.0 );
	float m[ 16 ];
	float low = middle;
	float high = middle;
	for ( int i = 0; i < 16; i ++ ) {
		m[ i ] = away( gl_FragCoord.xy + ( vec2( i % 4, i / 4 ) - 1.5 ) * 0.25 );
		low = min( low, m[ i ] );
		high = max( high, m[ i ] );
	}
	if ( high < 1.3 * low ) return;
	float part = sqrt( low * high );
	vec2 near = vec2( 0.0 );
	vec2 past = vec2( 0.0 );
	for ( int i = 0; i < 16; i ++ ) {
		if ( m[ i ] < part ) near += vec2( m[ i ], 1.0 );
		else past += vec2( m[ i ], 1.0 );
	}
	gl_FragColor = vec4( near.x / near.y, past.x / past.y, past.y / 16.0, 1.0 );
}`;

const copyFragment = /* glsl */ `
precision highp float;
uniform highp sampler2D uFrom;
void main() { gl_FragColor = texelFetch( uFrom, ivec2( gl_FragCoord.xy ), 0 ); }`;

/** Where the light of each lamp fell, read from the coarse pictures: `far` holds COARSE by COARSE distances a lamp, side by side (pure). */
export const litSamples = (entries: readonly LampEntry[], far: Float32Array, channels = 4): LampSample[] => {
  const out: LampSample[] = [];
  const n = COARSE;
  const inner = n - 2;
  const row = n * entries.length;
  const dirs: { d: THREE.Vector3; omega: number }[] = [];
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = (2 * (x - 0.5)) / inner - 1;
      const v = (2 * (y - 0.5)) / inner - 1;
      const z = 1 - Math.abs(u) - Math.abs(v);
      const d = z >= 0 ? new THREE.Vector3(u, v, z) : new THREE.Vector3((1 - Math.abs(v)) * (u >= 0 ? 1 : -1), (1 - Math.abs(u)) * (v >= 0 ? 1 : -1), z);
      const len = d.length();
      dirs.push({ d: d.divideScalar(len), omega: 4 / (inner * inner) / len ** 3 });
    }
  entries.forEach((e, k) => {
    const at = (x: number, y: number): { p: THREE.Vector3; m: number } => {
      const m = far[(y * row + k * n + x) * channels];
      return { m, p: e.at.clone().addScaledVector(dirs[y * n + x].d, m * 1000) };
    };
    // A line gives as much as all its length does.
    const whole = e.kind === LAMP_LINE ? 2 * e.cut : 1;
    for (let y = 1; y <= inner; y++)
      for (let x = 1; x <= inner; x++) {
        const { d, omega } = dirs[y * n + x];
        const here = at(x, y);
        if (!(here.m < Math.min(e.range, NOTHING / 2))) continue;
        const share = beamShare(e, d) * omega * whole;
        if (share <= 0) continue;
        // The way the surface faces, from the nearer neighbour on each side: across an edge the other one lies far off.
        const side = (a: { p: THREE.Vector3; m: number }, b: { p: THREE.Vector3; m: number }): THREE.Vector3 =>
          Math.abs(a.m - here.m) < Math.abs(b.m - here.m) ? a.p.sub(here.p) : here.p.clone().sub(b.p);
        const normal = side(at(x + 1, y), at(x - 1, y)).cross(side(at(x, y + 1), at(x, y - 1)));
        if (normal.lengthSq() < 1e-6) continue;
        normal.normalize();
        if (normal.dot(d) > 0) normal.negate();
        out.push({ at: here.p, normal, light: [e.light[0] * share, e.light[1] * share, e.light[2] * share] });
      }
  });
  return out;
};

export interface LampLight {
  /** Draw everything anew for these lights and casters (world matrices up to date), and hand it to the light. */
  update(light: THREE.DirectionalLight, entries: readonly LampEntry[], casters: readonly THREE.Mesh[], built: THREE.Box3): void;
  dispose(): void;
}

export const createLampLight = (gl: THREE.WebGLRenderer, quality: Quality3D): LampLight => {
  const {
    slots,
    tile,
    face,
    patches: most,
    grid: [width, gridRows],
  } = COST[quality];
  const perRow = Math.floor(width / tile);
  const gridRow = 1 + Math.ceil(slots / perRow) * tile;
  /** With room for so many spaces; made anew when more are needed. */
  let room = 0;
  let atlas: THREE.WebGLRenderTarget | null = null;
  const atlasFor = (spaces: number): THREE.WebGLRenderTarget => {
    if (atlas && spaces <= room) return atlas;
    atlas?.dispose();
    room = spaces;
    atlas = new THREE.WebGLRenderTarget(width, gridRow + spaces * gridRows, { type: THREE.HalfFloatType, depthBuffer: false });
    return atlas;
  };
  const head = new THREE.DataTexture(new Float32Array((LAMP_HEAD + LAMP_TEXELS * LAMP_SLOTS) * 4), LAMP_HEAD + LAMP_TEXELS * LAMP_SLOTS, 1, THREE.RGBAFormat, THREE.FloatType);
  const depth = createCasterDepth();
  const flat = { depthTest: false, depthWrite: false, toneMapped: false, vertexShader: VERTEX };
  const fold = new THREE.ShaderMaterial({
    ...flat,
    fragmentShader: foldFragment(face),
    uniforms: {
      uDepth: { value: null },
      uAt: { value: new THREE.Vector2() },
      uSide: { value: tile },
      uGuard: { value: 1 },
      uRange: { value: new THREE.Vector2() },
      uDir: { value: FACES.map((f) => f.dir) },
      uRight: { value: FACES.map((f) => f.right) },
      uUp: { value: FACES.map((f) => f.up) },
    },
  });
  const copy = new THREE.ShaderMaterial({ ...flat, fragmentShader: copyFragment, uniforms: { uFrom: { value: head } } });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), copy);
  quad.frustumCulled = false;
  const flatScene = new THREE.Scene().add(quad);
  const flatCamera = new THREE.Camera();
  const cam = new THREE.PerspectiveCamera(90, 1, NEAR, 20000);
  cam.matrixAutoUpdate = false;
  cam.layers.set(CASTER_LAYER);

  /** A full picture of `material` into part of `target`. */
  const paint = (material: THREE.Material, target: THREE.WebGLRenderTarget, x: number, y: number, w: number, h: number): void => {
    quad.material = material as THREE.ShaderMaterial;
    target.viewport.set(x, y, w, h);
    target.scissor.copy(target.viewport);
    target.scissorTest = true;
    gl.setRenderTarget(target);
    gl.render(flatScene, flatCamera);
  };
  const gridOf = createLampGrid(gl, paint);

  return {
    update(light, entries, casters, built) {
      const { shadow } = light;
      shadow.autoUpdate = false;
      shadow.needsUpdate = false;
      shadow.normalBias = 0;
      const strongest = entries.slice(0, slots + MOST);
      const spaces = lampSpaces(strongest, built, LAMP_SPACES);
      const atlas = atlasFor(Math.max(1, spaces.length));
      shadow.map = atlas;
      shadow.mapSize.set(width, atlas.height);
      if (!spaces.length) {
        shadow.radius = 0;
        return;
      }
      // What the texture holds is rounded; the world is cut to the same numbers.
      const whole = spaces.reduce((b, s) => b.union(s.box), new THREE.Box3());
      const round3 = (v: THREE.Vector3): THREE.Vector3 => v.set(half(v.x), half(v.y), half(v.z));
      const inMetres = (v: THREE.Vector3): THREE.Vector3 => v.clone().sub(whole.min).divideScalar(1000);
      const total = round3(inMetres(whole.max)).multiplyScalar(1.002);
      round3(total);
      const own = new Set(strongest.slice(0, slots));
      const grids = spaces.map((space, i) => {
        const low = round3(inMetres(space.box.min));
        const size = round3(inMetres(space.box.max).sub(low));
        const corner = low.clone().multiplyScalar(1000).add(whole.min);
        const box = new THREE.Box3(corner, size.clone().multiplyScalar(1000).add(corner));
        const n = fitLampGrid(box, [width, gridRows]);
        const grid: LampGrid = { low, size, n, across: Math.floor(width / n[0]), row: gridRow + i * gridRows };
        const lights = space.entries.map((e) => {
          const rel = round3(e.at.clone().sub(corner).divideScalar(1000));
          return { ...e, rel, at: rel.clone().multiplyScalar(1000).add(corner), own: own.has(e) };
        });
        // The ones with a shadow of their own first, as the frame counts them.
        return { grid, box, lights: [...lights.filter((l) => l.own), ...lights.filter((l) => !l.own)] };
      });

      const faces = new THREE.WebGLRenderTarget(face * 3, face * 2, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      const round = new THREE.WebGLRenderTarget(ROUND, ROUND, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      const coarse = new THREE.WebGLRenderTarget(COARSE * strongest.length, COARSE, { type: THREE.FloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      const boxes = casters.map((m) => {
        const b = (m.userData.shadowBox as THREE.Box3 | undefined) ?? (m as THREE.InstancedMesh).boundingBox ?? m.geometry.boundingBox;
        return b ? b.clone().applyMatrix4(m.matrixWorld) : null;
      });

      /** Everything round `at`, as depth in six views; `ahead` leaves out the views that look wholly the other way. */
      const look = (at: THREE.Vector3, range: number, ahead?: THREE.Vector3): void => {
        cam.far = range * 1000;
        cam.updateProjectionMatrix();
        (fold.uniforms.uRange.value as THREE.Vector2).set(cam.near, cam.far);
        const inReach = casters.filter((_, i) => !boxes[i] || boxes[i].distanceToPoint(at) < cam.far);
        gl.setClearColor(0xffffff, 1);
        gl.autoClear = true;
        faces.scissorTest = true;
        depth.borrow(inReach, (stage) =>
          FACES.forEach((f, i) => {
            faces.viewport.set((i % 3) * face, Math.floor(i / 3) * face, face, face);
            faces.scissor.copy(faces.viewport);
            gl.setRenderTarget(faces);
            if (ahead && ahead.dot(f.dir) < -0.99) {
              gl.clear();
              return;
            }
            cam.matrix.makeBasis(f.right, f.up, f.dir.clone().negate()).setPosition(at);
            cam.matrixWorld.copy(cam.matrix);
            cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
            gl.render(stage, cam);
          }),
        );
        fold.uniforms.uDepth.value = faces.texture;
      };
      const foldTo = (target: THREE.WebGLRenderTarget, x: number, y: number, side: number, guard = 1): void => {
        (fold.uniforms.uAt.value as THREE.Vector2).set(x, y);
        fold.uniforms.uSide.value = side;
        fold.uniforms.uGuard.value = guard;
        paint(fold, target, x, y, side, side);
      };
      keepRenderer(gl, () => {
        try {
          gl.setClearColor(0x000000, 0);
          atlas.viewport.set(0, 0, width, atlas.height);
          atlas.scissorTest = false;
          gl.setRenderTarget(atlas);
          gl.clear();

          const d = head.image.data as unknown as Float32Array;
          d.fill(0);
          d.set([grids.length, tile, perRow, gridRow, total.x, total.y, total.z, gridRows]);
          let slot = 0;
          grids.forEach(({ grid: { low, size, n, across }, lights }, i) => {
            const mine = lights.filter((l) => l.own);
            d.set([low.x, low.y, low.z, slot, size.x, size.y, size.z, mine.length, n[0], n[1], n[2], across], (2 + 3 * i) * 4);
            for (const e of mine) d.set([e.rel.x, e.rel.y, e.rel.z, e.range, ...e.light, e.kind, e.aim.x, e.aim.y, e.aim.z, e.cut], (LAMP_HEAD + LAMP_TEXELS * slot++) * 4);
          });
          head.needsUpdate = true;
          gl.autoClear = false;
          paint(copy, atlas, 0, 0, head.image.width, 1);

          slot = 0;
          for (const { grid, box, lights } of grids) {
            const near = casters.filter((_, i) => !boxes[i] || boxes[i].intersectsBox(box));
            const walls = gridOf.cut(grid, box, near, depth, atlas);
            try {
              gl.setClearColor(0x000000, 0);
              lights.forEach((e, i) => {
                look(e.at, e.range);
                gl.autoClear = false;
                if (e.own) {
                  foldTo(atlas, (slot % perRow) * tile, 1 + Math.floor(slot / perRow) * tile, tile, LAMP_GUARD);
                  slot++;
                }
                foldTo(coarse, i * COARSE, 0, COARSE);
                if (e.own) return;
                foldTo(round, 0, 0, ROUND);
                gridOf.add(grid, { ...e, at: e.rel }, round.texture, walls.texture, atlas);
              });
              const far = new Float32Array(COARSE * lights.length * COARSE * 4);
              gl.readRenderTargetPixels(coarse, 0, 0, COARSE * lights.length, COARSE, far);
              const give: LampPatch[] = lampPatches(litSamples(lights, far), most);
              for (const p of give) {
                const at = p.at.clone().addScaledVector(p.normal, 60);
                look(at, 20, p.normal);
                gl.autoClear = false;
                foldTo(round, 0, 0, ROUND);
                const on = (ALBEDO * AGAIN) / Math.PI;
                const light = [p.light[0] * on, p.light[1] * on, p.light[2] * on] as const;
                gridOf.add(grid, { at: at.sub(box.min).divideScalar(1000), range: 20, light, kind: 3, aim: p.normal, cut: p.spread }, round.texture, walls.texture, atlas);
              }
            } finally {
              walls.dispose();
            }
          }
        } finally {
          fold.uniforms.uDepth.value = null;
          faces.dispose();
          round.dispose();
          coarse.dispose();
        }
      });

      // World to the box's own 0 to 1, where a frame looks up.
      total.multiplyScalar(1000);
      shadow.matrix.makeScale(1 / total.x, 1 / total.y, 1 / total.z).setPosition(-whole.min.x / total.x, -whole.min.y / total.y, -whole.min.z / total.z);
      shadow.radius = 1;
    },
    dispose() {
      atlas?.dispose();
      head.dispose();
      fold.dispose();
      gridOf.dispose();
      copy.dispose();
      quad.geometry.dispose();
      depth.dispose();
    },
  };
};
