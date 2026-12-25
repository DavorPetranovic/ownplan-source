// @vitest-environment jsdom
import { describeCatalogType, expectCatalogTypeFlexes, meshesOverlap, resolveCatalogType } from '../helpers/catalogFlex';
import { describe, expect, it } from 'vitest';
import def from '@state/slices/openingCatalog/types/door-ledged-braced';

/** Mean x of the mesh corners within 1 mm of the given z. */
const xAtZ = (positions: ArrayLike<number>, z: number): number => {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < positions.length; i += 3) {
    if (Math.abs(positions[i + 2] - z) < 1) {
      sum += positions[i];
      count++;
    }
  }
  return sum / count;
};

describe(def.id, () => {
  it('flexes in width, height and wall thickness', () => {
    expectCatalogTypeFlexes(def);
  });

  it('is a hinged door with two true diagonal braces', () => {
    expect(def.operation).toBe('hinged');
    const braces = def.parts.filter((p) => p.name.startsWith('Brace'));
    expect(braces.map((p) => p.name)).toEqual(['Brace Lower', 'Brace Upper']);
    for (const p of braces) expect('slope' in p && p.slope).toBeTruthy();
  });

  const sizes = [
    { width: 860, height: 2040 },
    { width: 700, height: 2400 },
    { width: 1200, height: 1900 },
  ];
  for (const size of sizes) {
    it(`braces run corner to corner between the rails at ${size.width} x ${size.height}`, () => {
      const parts = resolveCatalogType(def, size);
      const one = (name: string) => {
        const hit = parts.filter((p) => p.name === name);
        expect(hit, name).toHaveLength(1);
        return hit[0];
      };
      const stileHinge = one('Stile Hinge');
      const stileLock = one('Stile Lock');
      const railPairs: [string, string, string][] = [
        ['Brace Lower', 'Rail Bottom', 'Rail Middle'],
        ['Brace Upper', 'Rail Middle', 'Rail Top'],
      ];
      for (const [braceName, belowName, aboveName] of railPairs) {
        const brace = one(braceName);
        const below = one(belowName);
        const above = one(aboveName);
        // Spans the whole panel: flat on the rail below and against the rail above.
        expect(brace.bounds.z[0]).toBeCloseTo(below.bounds.z[1], 1);
        expect(brace.bounds.z[1]).toBeCloseTo(above.bounds.z[0], 1);
        expect(brace.bounds.x[0]).toBeCloseTo(stileHinge.bounds.x[1], 1);
        expect(brace.bounds.x[1]).toBeCloseTo(stileLock.bounds.x[0], 1);
        // Low at the hinge side, high at the lock side, as in the photo.
        const lowX = xAtZ(brace.mesh.positions, brace.bounds.z[0]);
        const highX = xAtZ(brace.mesh.positions, brace.bounds.z[1]);
        expect(lowX).toBeLessThan(highX);
        // On the interior face behind the boards, flush with the rails.
        expect(brace.bounds.y[0]).toBeCloseTo(below.bounds.y[0], 1);
        expect(brace.bounds.y[1]).toBeCloseTo(below.bounds.y[1], 1);
        for (const other of [stileHinge, stileLock, below, above]) {
          expect(meshesOverlap(brace.mesh, other.mesh), `${braceName} vs ${other.name}`).toBe(false);
        }
      }
    });
  }

  it('drops both braces when Braces is 0', () => {
    const parts = resolveCatalogType(def, { values: { Braces: 0 } });
    expect(parts.filter((p) => p.name.startsWith('Brace'))).toHaveLength(0);
  });

  it('prints its parts at the nominal size', () => {
    console.log(describeCatalogType(def));
  });
});
