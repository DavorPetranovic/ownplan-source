// Texture store browser check (imported-model textures, lane T).
// A synthetic model of 64 imported defs carrying 256 distinct canvas-made textures (no external
// model data), 128 placements, viewed in 3D on a running dev server. Checks that every part draws its
// own texture, nothing drawn is disposed, the budget steps textures down (nearest sharper, the
// selected placement full, the plan within budget), raising it brings every texture back to full,
// and LOD classes draw the quarter level.
//   npm run dev:stable -- --port 5197      (in another shell)
//   node scripts/stress/texture-check.mjs 5197 [out dir, default stress/results/texture-check]
// playwright-core comes from lab/node_modules (npm run lab:install), or PW_LAB=<dir holding a
// package.json whose node_modules has playwright-core>.
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HERE = path.resolve(process.argv[3] ?? path.join(ROOT, 'stress', 'results', 'texture-check'));
fs.mkdirSync(HERE, { recursive: true });
const require = createRequire(path.join(process.env.PW_LAB ?? path.join(ROOT, 'lab'), 'package.json'));
const { chromium } = require('playwright-core');
const PORT = Number(process.argv[2] ?? 5197);
const t0 = Date.now();
const say = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)} s] ${s}`);

const N_DEFS = 64;
const PARTS = 4;
const PER_DEF = 2;
const TEX = 512;

/** Page side: build and load the model (plain JS, run in the page). */
const buildModel = async ({ nDefs, parts, perDef, tex, heavy }) => {
  const st = window.__caddStore.getState();
  const b64 = (u8) => {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  };
  // A bumpy plate of n x n quads, 800 mm square, UVs 0..1, shifted along x by `dx` (the LOD scenario).
  const plate = (dx, n) => {
    const P = [];
    const UV = [];
    const I = [];
    for (let j = 0; j <= n; j++)
      for (let i = 0; i <= n; i++) {
        P.push(dx + (i * 800) / n, (j * 800) / n, 400 + 30 * Math.sin(i / 3) * Math.cos(j / 4));
        UV.push(i / n, j / n);
      }
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const a = j * (n + 1) + i;
        I.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
      }
    const enc = (a) => b64(new Uint8Array(a.buffer));
    return { positions: enc(new Float32Array(P)), indices: enc(new Uint32Array(I)), uvs: enc(new Float32Array(UV)) };
  };
  // A box of 800 mm with UVs 0..1 on each face, shifted along x by `dx`.
  const box = (dx) => {
    const P = [];
    const UV = [];
    const I = [];
    const s = 800;
    const faces = [
      [[0, 0, 0], [s, 0, 0], [s, 0, s], [0, 0, s]],
      [[s, s, 0], [0, s, 0], [0, s, s], [s, s, s]],
      [[0, s, 0], [0, 0, 0], [0, 0, s], [0, s, s]],
      [[s, 0, 0], [s, s, 0], [s, s, s], [s, 0, s]],
      [[0, 0, s], [s, 0, s], [s, s, s], [0, s, s]],
      [[0, s, 0], [s, s, 0], [s, 0, 0], [0, 0, 0]],
    ];
    for (const f of faces) {
      const b = P.length / 3;
      f.forEach(([x, y, z], k) => {
        P.push(x + dx, y, z);
        UV.push(k === 1 || k === 2 ? 1 : 0, k >= 2 ? 1 : 0);
      });
      I.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    const enc = (a) => b64(new Uint8Array(a.buffer));
    return { positions: enc(new Float32Array(P)), indices: enc(new Uint32Array(I)), uvs: enc(new Float32Array(UV)) };
  };
  // Texture k: solid rgb(k, 128, 64) inside, a checker border, the number in the corner.
  const canvas = document.createElement('canvas');
  canvas.width = tex;
  canvas.height = tex;
  const ctx = canvas.getContext('2d');
  const makeTex = async (k) => {
    ctx.fillStyle = `rgb(${k},128,64)`;
    ctx.fillRect(0, 0, tex, tex);
    const c = tex / 16;
    for (let i = 0; i < 16; i++)
      for (let j = 0; j < 16; j++) {
        if (i > 1 && i < 14 && j > 1 && j < 14) continue;
        if ((i + j) % 2) continue;
        ctx.fillStyle = `hsl(${(k * 137.5) % 360},80%,40%)`;
        ctx.fillRect(i * c, j * c, c, c);
      }
    ctx.fillStyle = '#fff';
    ctx.font = `${tex / 8}px sans-serif`;
    ctx.fillText(String(k), c * 2.2, c * 4);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    return { mime: 'image/png', data: b64(new Uint8Array(await blob.arrayBuffer())) };
  };
  const defs = {};
  const models = {};
  const expect = {};
  let k = 0;
  for (let d = 0; d < nDefs; d++) {
    const textures = [];
    const ps = [];
    for (let p = 0; p < parts; p++) {
      textures.push(await makeTex(k));
      ps.push({ mesh: heavy ? plate(p * 900, 45) : box(p * 900), texture: p });
      k++;
    }
    const id = `imdef-t${d}`;
    defs[id] = { id, fileName: `t${d}.glb`, format: 'glb', parts: ps, textures, rev: `rev-tex-${d}` };
    for (let c = 0; c < perDef; c++) {
      const n = d * perDef + c;
      const mid = `imodel-t${n}`;
      const position = [(n % 16) * 4500, Math.floor(n / 16) * 3000];
      models[mid] = { id: mid, name: `T${n}`, defId: id, position, rotation: 0 };
      expect[mid] = { position, textures: Array.from({ length: parts }, (_, p) => d * parts + p) };
    }
  }
  const save = st.exportSaveObject();
  // The active model inside the save: the object holding `importedModels`.
  const find = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 4) return null;
    if ('importedModels' in o && 'importedModelDefs' in o) return o;
    for (const v of Object.values(o)) {
      const r = find(v, depth + 1);
      if (r) return r;
    }
    return null;
  };
  // The dev build freezes the model: replace the active model in a copy of the save.
  const sid = save.activeSpaceId;
  if (!save.models?.[sid]) throw new Error("no active model in the save");
  save.models = { ...save.models, [sid]: { ...save.models[sid], importedModelDefs: defs, importedModels: models } };
  st.loadSaveObject(save);
  if (Object.keys(window.__caddStore.getState().model.importedModels).length !== Object.keys(models).length) throw new Error("the load dropped the imported models");
  window.__texExpect = expect;
  return { textures: k, placements: Object.keys(models).length };
};

/** Page side: wait until the store has nothing loading, then report every textured part mesh. */
const inspect = async () => {
  const D = window.__cadd3dDebug;
  const store = window.__caddTextures;
  const expect = window.__texExpect;
  const cv = document.createElement('canvas');
  cv.width = 1;
  cv.height = 1;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const rows = [];
  const v = new D.THREE.Vector3();
  D.scene.updateMatrixWorld(true);
  D.scene.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.uv) return;
    o.getWorldPosition(v);
    const hit = Object.entries(expect).find(([, e]) => Math.abs(e.position[0] - v.x) < 1 && Math.abs(e.position[1] - v.y) < 1);
    if (!hit) return;
    const map = o.material?.map ?? null;
    let centre = null;
    let w = 0;
    let closed = false;
    if (map?.image) {
      w = map.image.width;
      closed = w === 0;
      if (!closed) {
        // The centre of the part's first face in UV space: the image centre.
        ctx.drawImage(map.image, Math.floor(w / 2), Math.floor(map.image.height / 2), 1, 1, 0, 0, 1, 1);
        const px = ctx.getImageData(0, 0, 1, 1).data;
        centre = [px[0], px[1], px[2]];
      }
    }
    rows.push({ id: hit[0], expected: hit[1].textures, verts: o.geometry.attributes.position.count, mat: o.material?.type, instanced: !!o.isInstancedMesh, hasMap: !!map, width: w, closed, centre, x: v.x, y: v.y });
  });
  return { rows, stats: store.stats() };
};

const settle = async (page, what) => {
  const startedAt = Date.now();
  let last = '';
  let same = 0;
  for (let i = 0; i < (process.env.QUICK ? 21 : 240); i++) {
    const s = await page.evaluate(() => (window.__caddTextures ? window.__caddTextures.stats() : null));
    const sig = s ? `${s.loading}|${s.alive.full}|${s.alive.half}|${s.alive.quarter}|${s.references}` : 'none';
    if (s && s.loading === 0 && s.references > 0 && sig === last) same++;
    else same = 0;
    last = sig;
    if (i % 10 === 0) {
      const diag = await page.evaluate(() => {
        const st = window.__caddStore.getState();
        let meshes = 0;
        let uv = 0;
        window.__cadd3dDebug?.scene.traverse((o) => {
          if (o.isMesh) meshes++;
          if (o.isMesh && o.geometry?.attributes?.uv) uv++;
        });
        return { imported: Object.keys(st.model.importedModels).length, layout: st.viewportLayout, has3d: !!window.__cadd3dDebug, meshes, uv, lod: window.__caddImportedLod?.plan };
      });
      say(`${what}: waiting ${i}/240 (${Math.round((Date.now() - startedAt) / 1000)} s): ${sig} ${JSON.stringify(diag)}`);
    }
    if (same >= 6) return s;
    await page.waitForTimeout(500);
  }
  throw new Error(`${what}: did not settle (${last})`);
};

const judge = (name, r, opts) => {
  const problems = [];
  // The part bodies: 36 creased box vertices, a standard material (not a ground, an overlay or a selection highlight).
  const parts = r.rows.filter((x) => !x.instanced && x.verts === (opts.verts ?? 36) && x.mat === "MeshStandardMaterial");
  const other = r.rows.filter((x) => !parts.includes(x));
  if (other.length) say(`${name}: not part bodies: ${JSON.stringify(other.map((x) => [x.id, x.verts, x.mat, x.hasMap]))}`);
  if (opts.parts !== null && parts.length !== opts.parts) problems.push(`${parts.length} part meshes, expected ${opts.parts}`);
  let wrong = 0;
  let blank = 0;
  let closed = 0;
  const widths = {};
  for (const x of parts) {
    if (!x.hasMap) blank++;
    if (x.closed) closed++;
    widths[x.width] = (widths[x.width] ?? 0) + 1;
    if (x.centre && (!x.expected.includes(x.centre[0]) || Math.abs(x.centre[1] - 128) > 2 || Math.abs(x.centre[2] - 64) > 2)) wrong++;
  }
  if (blank) problems.push(`${blank} parts without a texture`);
  if (closed) problems.push(`${closed} parts drawing a disposed texture`);
  if (wrong) problems.push(`${wrong} parts drawing another def's texture`);
  // Every part of a placement draws a different texture of its own def.
  const byId = new Map();
  for (const x of parts) {
    if (!byId.has(x.id)) byId.set(x.id, new Set());
    if (x.centre) byId.get(x.id).add(x.centre[0]);
  }
  const short = [...byId.values()].filter((s) => s.size !== 4).length;
  if (short) problems.push(`${short} placements without 4 distinct textures`);
  say(`${name}: ${parts.length} part meshes, widths ${JSON.stringify(widths)}, stats ${JSON.stringify(r.stats)}`);
  return { name, problems, widths, stats: r.stats };
};

const main = async () => {
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const results = [];
  try {
    for (const [budget, label] of [
      [null, 'default budget'],
      [200, '200 MB budget'],
      [40, '40 MB budget'],
    ]) {
      const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      const url = `http://localhost:${PORT}/${budget === null ? '' : `?texBudget=${budget}`}`;
      say(`${label}: open ${url}`);
      await page.goto(url);
      await page.waitForFunction(() => !!window.__caddStore, null, { timeout: 120_000 });
      await page.waitForTimeout(3000);
      const explore = page.getByText('Explore the demo');
      if (await explore.count()) await explore.first().click().catch(() => {});
      const built = await page.evaluate(buildModel, { nDefs: N_DEFS, parts: PARTS, perDef: PER_DEF, tex: TEX });
      say(`${label}: built ${built.textures} textures, ${built.placements} placements`);
      await page.evaluate(() => {
        window.__caddStore.getState().setViewportLayout('3d');
        window.__caddStore.setState({ pendingCamera3d: { position: [-9000, -14000, 46000], target: [34000, 11000, 31000] } });
      });
      await page.waitForFunction(() => !!window.__cadd3dDebug && !!window.__caddTextures, null, { timeout: 60_000 });
      await settle(page, label);
      const r1 = await page.evaluate(inspect);
      const j1 = judge(label, r1, { parts: built.placements * PARTS });
      await page.screenshot({ path: path.join(HERE, `${budget === null ? 'default' : `budget-${budget}`}.png`) });
      if (budget !== null) {
        // Over budget: nearest placements keep full, the farthest step down; the plan fits.
        const parts = r1.rows.filter((x) => !x.instanced && x.verts === 36 && x.mat === "MeshStandardMaterial").map((x) => ({ ...x, d: Math.hypot(x.x + 12000, x.y + 16000) }));
        parts.sort((a, b) => a.d - b.d);
        const nearW = parts[0].width;
        const farW = parts[parts.length - 1].width;
        say(`${label}: nearest part width ${nearW}, farthest ${farW}`);
        if (!(nearW > farW)) j1.problems.push(`nearest (${nearW}) not sharper than farthest (${farW})`);
        if (r1.stats.plannedBytes > r1.stats.budget) j1.problems.push(`planned ${r1.stats.plannedBytes} over budget ${r1.stats.budget}`);
        if (r1.stats.stepDowns.half + r1.stats.stepDowns.quarter === 0) j1.problems.push('no step-downs');
        // The selected placement (the farthest) is drawn full.
        const far = parts[parts.length - 1].id;
        await page.evaluate((id) => window.__caddStore.getState().selectImportedModel(id), far);
        await settle(page, `${label}, ${far} selected`);
        const r2 = await page.evaluate(inspect);
        const sel = r2.rows.filter((x) => x.id === far && !x.instanced && x.verts === 36 && x.mat === "MeshStandardMaterial").map((x) => x.width);
        say(`${label}: selected ${far} widths ${JSON.stringify(sel)}`);
        if (!sel.every((w) => w === TEX)) j1.problems.push(`selected placement not full: ${JSON.stringify(sel)}`);
        const j2 = judge(`${label}, selected`, r2, { parts: built.placements * PARTS });
        j1.problems.push(...j2.problems);
        await page.screenshot({ path: path.join(HERE, `budget-${budget}-selected.png`) });
        // Raise the budget live: everything back to full, nothing drawn is disposed on the way.
        await page.evaluate(() => {
          window.__caddStore.getState().selectImportedModel(null);
          window.__caddTextures.setBudget(1024 * 1024 * 1024);
        });
        await settle(page, `${label} raised to 1024 MB`);
        await page.waitForTimeout(2500);
        const r3 = await page.evaluate(inspect);
        const j3 = judge(`${label} raised to 1024 MB`, r3, { parts: built.placements * PARTS });
        j1.problems.push(...j3.problems);
        if (Object.keys(j3.widths).join() !== String(TEX)) j1.problems.push(`after raising, widths ${JSON.stringify(j3.widths)}`);
        results.push(j3);
      }
      if (errors.length) j1.problems.push(...errors.slice(0, 3));
      results.push(j1);
      await page.close();
    }
    // LOD: plates of 4050 triangles put 2.07 M triangles in view, past the 2 M full budget. The nearest
    // placements stay full (own parts, full textures); the rest draw simplified, instanced, with the quarter level.
    {
      const label = 'LOD (2.07 M triangles)';
      const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(`http://localhost:${PORT}/`);
      await page.waitForFunction(() => !!window.__caddStore, null, { timeout: 120_000 });
      await page.waitForTimeout(3000);
      const explore = page.getByText('Explore the demo');
      if (await explore.count()) await explore.first().click().catch(() => {});
      const built = await page.evaluate(buildModel, { nDefs: N_DEFS, parts: PARTS, perDef: PER_DEF, tex: TEX, heavy: true });
      say(`${label}: built ${built.textures} textures, ${built.placements} placements`);
      await page.evaluate(() => {
        window.__caddStore.getState().setViewportLayout('3d');
        window.__caddStore.setState({ pendingCamera3d: { position: [-9000, -14000, 46000], target: [34000, 11000, 31000] } });
      });
      await page.waitForFunction(() => !!window.__caddImportedLod && window.__caddImportedLod.plan.simplified > 0, null, { timeout: 180_000 });
      await settle(page, label);
      const r = await page.evaluate(inspect);
      const j = judge(label, r, { parts: null, verts: 45 * 45 * 2 * 3 });
      const lodInfo = await page.evaluate(() => {
        const out = [];
        window.__cadd3dDebug.scene.traverse((o) => {
          if (!o.isInstancedMesh || o.userData?.batch !== 'importedLod') return;
          out.push({ count: o.count, uv: !!o.geometry.attributes.uv, mapW: o.material?.map?.image?.width ?? null });
        });
        return { classes: out, plan: window.__caddImportedLod.plan };
      });
      const textured = lodInfo.classes.filter((c) => c.uv);
      const widths = {};
      for (const c of textured) widths[c.mapW] = (widths[c.mapW] ?? 0) + c.count;
      say(`${label}: plan ${JSON.stringify(lodInfo.plan)}, LOD classes ${lodInfo.classes.length}, instance widths ${JSON.stringify(widths)}, full part widths ${JSON.stringify(j.widths)}`);
      const fullParts = Object.values(j.widths).reduce((a, b) => a + b, 0);
      if (fullParts !== lodInfo.plan.full * PARTS) j.problems.push(`${fullParts} full part meshes for ${lodInfo.plan.full} full placements`);
      if (textured.length === 0) j.problems.push('no textured LOD class');
      if (textured.some((c) => c.mapW !== TEX / 4)) j.problems.push(`LOD classes not at quarter: ${JSON.stringify(widths)}`);
      if (Object.keys(j.widths).join() !== String(TEX)) j.problems.push(`full placements not at full: ${JSON.stringify(j.widths)}`);
      await page.screenshot({ path: path.join(HERE, 'lod.png') });
      if (errors.length) j.problems.push(...errors.slice(0, 3));
      results.push({ ...j, lod: lodInfo.plan, lodWidths: widths });
      await page.close();
    }
  } finally {
    await browser.close();
  }
  fs.writeFileSync(path.join(HERE, 'browser-check.json'), JSON.stringify(results, null, 2));
  const bad = results.filter((r) => r.problems.length);
  for (const r of results) say(`${r.name}: ${r.problems.length ? r.problems.join('; ') : 'OK'}`);
  process.exit(bad.length ? 1 : 0);
};

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
