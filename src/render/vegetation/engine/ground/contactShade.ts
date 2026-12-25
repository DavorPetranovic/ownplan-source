/**
 * Baked contact shade: how much sky the ground still sees under plants. Soft
 * under crowns, tight at trunks. Keeps plants seated on the ground where the
 * sun's shadow map is too coarse or absent.
 */
import * as THREE from 'three';

export interface ShadePlant {
  x: number;
  y: number;
  crownRadiusMm: number;
  trunkRadiusMm: number;
  /** 0 bare .. 1 dense crown. */
  density: number;
}

export interface ContactShadeOptions {
  /** Area to cover; default the plants' own bounds with their crowns. */
  bounds?: { minX: number; minY: number; maxX: number; maxY: number };
  /** Wanted texel, mm. Grows when the texture would pass `maxSize`. Default 40. */
  texelMm?: number;
  maxSize?: number;
}

export interface ContactShade {
  /** R = under the crown, G = at the trunk; 255 = open. */
  readonly texture: THREE.DataTexture;
  /** minX, minY, 1 / width, 1 / height. */
  readonly rect: THREE.Vector4;
  readonly texelMm: number;
  /** Whether it was baked for exactly these plants. */
  shows(plants: readonly ShadePlant[]): boolean;
  /**
   * Shows `plants` instead, at the cost of those that differ. False when that
   * takes a new bake: one stands outside `rect`, or much changed.
   */
  update(plants: readonly ShadePlant[]): boolean;
  dispose(): void;
}

const CROWN_DEPTH = 1.15;
const TRUNK_DEPTH = 1.5;
/** More differences than this are baked anew. */
const FEW = 200;

const samePlant = (a: ShadePlant, b: ShadePlant): boolean =>
  a === b || (a.x === b.x && a.y === b.y && a.crownRadiusMm === b.crownRadiusMm && a.trunkRadiusMm === b.trunkRadiusMm && a.density === b.density);
export const samePlants = (a: readonly ShadePlant[], b: readonly ShadePlant[]): boolean => a.length === b.length && a.every((p, i) => samePlant(p, b[i]));

/** What `to` has and `from` has not, each as often as it differs. */
const missing = (from: readonly ShadePlant[], to: readonly ShadePlant[]): ShadePlant[] => {
  const left = new Map<number, ShadePlant[]>();
  for (const p of from) {
    const at = left.get(p.x);
    if (at) at.push(p);
    else left.set(p.x, [p]);
  }
  return to.filter((p) => {
    const at = left.get(p.x);
    const i = at ? at.findIndex((q) => samePlant(p, q)) : -1;
    if (i >= 0) at!.splice(i, 1);
    return i < 0;
  });
};

export function bakeContactShade(plants: readonly ShadePlant[], o: ContactShadeOptions = {}): ContactShade {
  const b = o.bounds ?? plantBounds(plants);
  const w = Math.max(1, b.maxX - b.minX);
  const h = Math.max(1, b.maxY - b.minY);
  const max = o.maxSize ?? 2048;
  const texel = Math.max(o.texelMm ?? 40, w / max, h / max);
  const nx = Math.max(1, Math.ceil(w / texel));
  const ny = Math.max(1, Math.ceil(h / texel));
  const crown = new Float32Array(nx * ny);
  const trunk = new Float32Array(nx * ny);

  // A spot smaller than a texel is spread over it at the same total darkness.
  // Adds or takes away (`sign`), and writes the texels it touched when `write` is set.
  const splat = (to: Float32Array, p: ShadePlant, radius: number, depth: number, sign: number, write: boolean, tail: (t: number) => number) => {
    const r = Math.max(radius, 1.2 * texel);
    const amount = depth * (radius / r) ** 2;
    if (amount < 0.002) return;
    const x0 = Math.max(0, Math.floor((p.x - r - b.minX) / texel));
    const x1 = Math.min(nx - 1, Math.floor((p.x + r - b.minX) / texel));
    const y0 = Math.max(0, Math.floor((p.y - r - b.minY) / texel));
    const y1 = Math.min(ny - 1, Math.floor((p.y + r - b.minY) / texel));
    for (let y = y0; y <= y1; y++) {
      const dy = b.minY + (y + 0.5) * texel - p.y;
      for (let x = x0; x <= x1; x++) {
        const dx = b.minX + (x + 0.5) * texel - p.x;
        const t = (dx * dx + dy * dy) / (r * r);
        if (t < 1) to[y * nx + x] += sign * amount * tail(t);
        if (write) encode(y * nx + x);
      }
    }
  };
  const data = new Uint8Array(nx * ny * 2);
  // Taking a plant away leaves a rounding error, never light.
  const encode = (i: number): void => {
    data[2 * i] = Math.round(255 * Math.exp(-Math.max(0, crown[i])));
    data[2 * i + 1] = Math.round(255 * Math.exp(-Math.max(0, trunk[i])));
  };
  const stand = (p: ShadePlant, sign: number, write: boolean): void => {
    // Crowns let sky in from the side, so the shade fades to nothing at 1.2 radii.
    splat(crown, p, p.crownRadiusMm * 1.2, CROWN_DEPTH * p.density, sign, write, (t) => (1 - t) * (1 - t));
    splat(trunk, p, p.trunkRadiusMm * 7, TRUNK_DEPTH, sign, write, (t) => {
      const q = Math.max(0, Math.sqrt(t) * 7 - 1) / 6;
      return (1 - q) ** 4;
    });
  };
  for (const p of plants) stand(p, 1, false);
  // Open ground is most of it.
  data.fill(255);
  for (let i = 0; i < nx * ny; i++) if (crown[i] > 0 || trunk[i] > 0) encode(i);
  const texture = new THREE.DataTexture(data, nx, ny, THREE.RGFormat);
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  let shown = plants;
  return {
    texture,
    rect: new THREE.Vector4(b.minX, b.minY, 1 / (nx * texel), 1 / (ny * texel)),
    texelMm: texel,
    shows: (list) => samePlants(shown, list),
    update(next) {
      const gone = missing(next, shown);
      const come = missing(shown, next);
      if (gone.length + come.length > FEW) return false;
      const n = plantBounds(come);
      if (come.length && (n.minX < b.minX || n.minY < b.minY || n.maxX > b.maxX || n.maxY > b.maxY)) return false;
      for (const p of gone) stand(p, -1, true);
      for (const p of come) stand(p, 1, true);
      shown = next;
      if (gone.length + come.length) texture.needsUpdate = true;
      return true;
    },
    dispose: () => texture.dispose(),
  };
}

function plantBounds(plants: readonly ShadePlant[]) {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of plants) {
    const r = Math.max(p.crownRadiusMm * 1.2, p.trunkRadiusMm * 7) + 100;
    b.minX = Math.min(b.minX, p.x - r);
    b.minY = Math.min(b.minY, p.y - r);
    b.maxX = Math.max(b.maxX, p.x + r);
    b.maxY = Math.max(b.maxY, p.y + r);
  }
  return plants.length ? b : { minX: 0, minY: 0, maxX: 1, maxY: 1 };
}
