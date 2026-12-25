// Browser check of the images a project stores: what a file holds is what the 3D view draws.
// The unit tests replace the encoder and never decode an image, so only a browser sees these:
//   - a normal or roughness map with a colour tag (PNG gamma) keeps its numbers, at full size and reduced;
//   - a colour image out of the encoder draws in the colours of the file;
//   - an image made smaller, for the project or by the 3D view for itself, is averaged, not sampled.
//   npm run dev:stable -- --port 5197      (in another shell)
//   node scripts/stress/stored-images-check.mjs 5197
// playwright-core comes from lab/node_modules (npm run lab:install), or PW_LAB=<dir holding a
// package.json whose node_modules has playwright-core>.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(path.join(process.env.PW_LAB ?? path.join(ROOT, 'lab'), 'package.json'));
const { chromium } = require('playwright-core');
const PORT = Number(process.argv[2] ?? 5197);

/** Page side: every check as [what, measured, wanted, allowed difference]. */
const run = async () => {
  const { browserTextureMaker, levelSize } = await import('/src/render/scene3d/textureStore.ts');
  const { encodeTextureImage, DATA_MAP_QUALITY } = await import('/src/state/import3d/encodeTexture.ts');
  const { loadGlb } = await import('/src/state/import3d/loadGlb.ts');
  const { createBundle } = await import('/src/state/import3d/bundle.ts');
  const { makeGlb } = await import('/tests/helpers/glb.ts');

  const canvasOf = (w, h, paint) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    paint(c.getContext('2d'));
    return c;
  };
  const crc = (bytes) => {
    let c = ~0;
    for (const b of bytes) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return ~c >>> 0;
  };
  /** A PNG of one colour, with a gamma tag of 1.0 when asked. */
  const png = async (size, color, tagged) => {
    const c = canvasOf(size, size, (g) => {
      g.fillStyle = `rgb(${color})`;
      g.fillRect(0, 0, size, size);
    });
    const b = new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/png'))).arrayBuffer());
    if (!tagged) return b;
    const body = new Uint8Array([0x67, 0x41, 0x4d, 0x41, 0, 1, 0x86, 0xa0]); // gAMA 100000
    const chunk = new Uint8Array(16);
    const v = new DataView(chunk.buffer);
    v.setUint32(0, 4);
    chunk.set(body, 4);
    v.setUint32(12, crc(body));
    const head = 33; // the signature and the header part
    return new Uint8Array([...b.subarray(0, head), ...chunk, ...b.subarray(head)]);
  };
  /** The middle pixel of a stored image as the 3D view gets it. */
  const drawn = async (tex, level = 0) => {
    const { w, h } = browserTextureMaker.size(tex);
    const t = await browserTextureMaker.make(tex, level, w >> level, h >> level);
    const c = canvasOf(1, 1, (g) => g.drawImage(t.image, t.image.width >> 1, t.image.height >> 1, 1, 1, 0, 0, 1, 1));
    return [...c.getContext('2d').getImageData(0, 0, 1, 1).data].slice(0, 3);
  };

  const out = [];
  for (const tagged of [false, true]) {
    // Small enough that a PNG of one colour stays the smaller file: its own bytes are stored, the tag with them.
    const files = [await png(32, [128, 128, 255], tagged), await png(32, [0, 100, 0], tagged), await png(32, [200, 100, 50], tagged)];
    const { parts, textures } = await loadGlb(
      makeGlb([{ pbrMetallicRoughness: { metallicRoughnessTexture: { index: 1 }, baseColorTexture: { index: 2 } }, normalTexture: { index: 0 } }], files),
      createBundle([]),
    );
    const maps = parts[0].finish.maps;
    const tag = tagged ? ', gamma tag' : '';
    out.push([`PNG bytes kept${tag}`, [+(textures[maps.normal].mime === 'image/png')], [1], 0]);
    for (const level of [0, 1]) {
      out.push([`normal map${tag}, level ${level}`, await drawn(textures[maps.normal], level), [128, 128, 255], 2]);
      out.push([`roughness${tag}, level ${level}`, await drawn(textures[maps.metalRough], level), [0, 100, 0], 2]);
    }
    out.push([`colour image${tag}`, await drawn(textures[parts[0].texture]), [200, 100, 50], 3]);
  }

  // A colour image out of the encoder is a JPEG that names its own colours (sRGB): leaving the name unread changes nothing.
  for (const color of [[200, 100, 50], [12, 90, 160], [240, 232, 210]]) {
    const jpeg = await encodeTextureImage(canvasOf(64, 64, (g) => {
      g.fillStyle = `rgb(${color})`;
      g.fillRect(0, 0, 64, 64);
    }));
    out.push([`encoded colour image (${jpeg.mime})`, await drawn(jpeg), color, 2]);
  }

  // Noise and stripes of one pixel, against what the mean of the area each new pixel covers leaves of them.
  const stats = (c) => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0, s = 0, q = 0;
    for (let i = 0; i < d.length; i += 4) {
      n++;
      s += d[i];
      q += d[i] * d[i];
    }
    return [s / n, Math.sqrt(q / n - (s / n) ** 2)];
  };
  const grey = (size, at) =>
    canvasOf(size, size, (g) => {
      const im = g.createImageData(size, size);
      for (let i = 0; i < im.data.length; i += 4) {
        im.data[i] = im.data[i + 1] = im.data[i + 2] = at((i / 4) % size);
        im.data[i + 3] = 255;
      }
      g.putImageData(im, 0, 0);
    });
  let r = 1;
  const grain = () => 98 + (((r = (Math.imul(r, 1103515245) + 12345) >>> 0) >>> 16) % 61);
  const stripes = (x) => (x & 1 ? 255 : 0);
  const drawnOf = (image) => canvasOf(image.width, image.height, (g) => g.drawImage(image, 0, 0));
  const stored = async (c, to) => {
    const t = await encodeTextureImage(c, to, DATA_MAP_QUALITY);
    return stats(drawnOf(await createImageBitmap(await (await fetch(`data:${t.mime};base64,${t.data}`)).blob())));
  };
  /** Along one line from `from` to `to` pixels: the share of the noise that stays, and the spread of the stripes. */
  const ideal = (from, to) => {
    let kept = 0, off = 0;
    for (let i = 0; i < to; i++) {
      const [a, b] = [(i * from) / to, ((i + 1) * from) / to];
      let white = 0;
      for (let k = Math.floor(a); k < b; k++) {
        const share = ((Math.min(b, k + 1) - Math.max(a, k)) * to) / from;
        kept += share * share;
        white += share * stripes(k);
      }
      off += (white - 127.5) ** 2;
    }
    return { noise: kept / to, stripes: Math.sqrt(off / to) };
  };
  // An even size goes down by an exact half first, which leaves nothing of the stripes.
  for (const [from, to] of [[2048, 1024], [2048, 512], [2047, 1024], [2049, 1024], [1025, 512], [3000, 1024], [1500, 1024]]) {
    const noise = grey(from, grain);
    const [mean, spread] = stats(noise);
    out.push([`stored, ${from} to ${to}, noise (mean, spread)`, await stored(noise, to), [mean, spread * ideal(from, to).noise], 1.5]);
    out.push([`stored, ${from} to ${to}, stripes (mean, spread)`, await stored(grey(from, stripes), to), [127.5, from % 2 === 0 && from >= 2 * to ? 0 : ideal(from, to).stripes], 1.5]);
  }
  for (const size of [2048, 1025, 750]) {
    for (const level of [1, 2]) {
      const [w, h] = levelSize(size, size, level);
      const view = async (c) => stats(drawnOf((await browserTextureMaker.make(await encodeTextureImage(c, size, DATA_MAP_QUALITY), level, w, h)).image));
      const noise = grey(size, grain);
      const [mean, spread] = stats(noise);
      out.push([`3D view, ${size} at level ${level}, noise (mean, spread)`, await view(noise), [mean, spread * ideal(size, w).noise], 1.5]);
      out.push([`3D view, ${size} at level ${level}, stripes (mean, spread)`, await view(grey(size, stripes)), [127.5, ideal(size, w).stripes], 1.5]);
    }
  }
  return out;
};

const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
let failed = 0;
try {
  const page = await browser.newPage();
  await page.goto(`http://localhost:${PORT}/`);
  await page.waitForFunction(() => !!window.__caddStore, null, { timeout: 120_000 });
  const rows = await page.evaluate(run);
  for (const [what, got, want, off] of rows) {
    const ok = got.every((v, i) => Math.abs(v - want[i]) <= off);
    if (!ok) failed++;
    console.log(`${ok ? 'ok   ' : 'WRONG'} ${what}: ${got.map((v) => Math.round(v * 10) / 10)} (wanted ${want.map((v) => Math.round(v * 10) / 10)})`);
  }
  console.log(`${rows.length - failed} of ${rows.length} right`);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
