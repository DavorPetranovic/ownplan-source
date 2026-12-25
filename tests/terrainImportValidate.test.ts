/**
 * Opt-in validation for a terrain injected into a save file (e.g. by
 * scripts/dxf-terrain-import.mjs). Skipped unless TERRAIN_VALIDATE_SAVE is set.
 *
 *   TERRAIN_VALIDATE_SAVE=dev-saves/save-0034.json npx vitest run tests/terrainImportValidate.test.ts
 *
 * Optional env:
 *   TERRAIN_VALIDATE_NAME  terrain to validate (default "Survey (DXF auto)")
 *   TERRAIN_VALIDATE_REF   reference terrain to compare surfaces against (default "Site";
 *                          set to "" to skip the comparison)
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { deserializeProject } from '../src/core/persistence/serialize';
import { terrainMesh, sampleTerrainElevation } from '../src/core/terrain/triangulate';

const SAVE = process.env.TERRAIN_VALIDATE_SAVE;
const NAME = process.env.TERRAIN_VALIDATE_NAME ?? 'Survey (DXF auto)';
const REF = process.env.TERRAIN_VALIDATE_REF ?? 'Site';

describe.skipIf(!SAVE)(`terrain import validation (${SAVE ?? 'skipped — set TERRAIN_VALIDATE_SAVE'})`, () => {
  const load = () => {
    const project = deserializeProject(readFileSync(SAVE!, 'utf8'));
    if (!project) throw new Error(`could not deserialize ${SAVE}`);
    const model = project.models[project.activeSpaceId];
    const terrain = Object.values(model.terrains).find(t => t.name === NAME);
    return { project, model, terrain };
  };

  it('deserializes and contains the terrain with its layer', () => {
    const { model, terrain } = load();
    expect(terrain, `terrain "${NAME}" missing from ${SAVE}`).toBeDefined();
    expect(terrain!.boundary.length).toBeGreaterThanOrEqual(3);
    expect(Object.keys(terrain!.contours).length).toBeGreaterThan(0);
    if (terrain!.layerId) expect(model.layers[terrain!.layerId]).toBeDefined();
  });

  it('triangulates into a valid TIN whose elevations stay within the input range', () => {
    const { terrain } = load();
    const mesh = terrainMesh(terrain!);
    if (!mesh) throw new Error('terrainMesh returned null');
    expect(mesh.indices.length).toBeGreaterThan(0);
    const inputZ = [
      ...terrain!.boundary.map(v => v[2]),
      ...Object.values(terrain!.points).map(p => p.position[2]),
      ...Object.values(terrain!.contours).flatMap(c => c.points.map(p => p[2])),
    ];
    const lo = Math.min(...inputZ), hi = Math.max(...inputZ);
    for (let i = 2; i < mesh.positions.length; i += 3) {
      expect(mesh.positions[i]).toBeGreaterThanOrEqual(lo - 1);
      expect(mesh.positions[i]).toBeLessThanOrEqual(hi + 1);
    }
  });

  it.skipIf(!REF)('surface roughly agrees with the reference terrain', () => {
    const { model, terrain } = load();
    const ref = Object.values(model.terrains).find(t => t.name === REF);
    expect(ref, `reference terrain "${REF}" missing — set TERRAIN_VALIDATE_REF`).toBeDefined();
    const xs = terrain!.boundary.map(v => v[0]), ys = terrain!.boundary.map(v => v[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const step = Math.max(500, Math.round(Math.max(x1 - x0, y1 - y0) / 30));
    let n = 0, sumAbs = 0, worst = 0;
    for (let x = x0; x <= x1; x += step) {
      for (let y = y0; y <= y1; y += step) {
        const za = sampleTerrainElevation(terrain!, [x, y]);
        const zm = sampleTerrainElevation(ref!, [x, y]);
        if (za == null || zm == null) continue;
        n++; sumAbs += Math.abs(za - zm); worst = Math.max(worst, Math.abs(za - zm));
      }
    }
    // eslint-disable-next-line no-console
    console.log(`overlap ${n} samples: mean |dz| = ${(sumAbs / n).toFixed(0)}mm, worst = ${worst.toFixed(0)}mm`);
    expect(n).toBeGreaterThan(30);
    expect(sumAbs / n).toBeLessThan(300); // same survey -> surfaces must be close
  });
});
