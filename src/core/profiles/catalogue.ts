/**
 * The bundled section catalogue (v82): read-only Australian sizes the user
 * imports into a project's Profiles (an imported entry becomes an ordinary
 * `SectionProfile` with `catalogueKey`, so it is edited and saved like any
 * other; the catalogue itself is never saved).
 *
 * Only geometry is kept (d, b, tf, tw, t, root and corner radii), re-keyed from
 * the manufacturers' published tables; no section properties or capacities.
 * Sources, per family (read 2026-11-21):
 * - Hot rolled (UB, UC, PFC, EA, UA): InfraBuild / Liberty OneSteel, "Hot Rolled
 *   and Structural Steel Products", 9th ed. 2019, tables 9, 11, 15, 19, 22
 *   (sections to AS/NZS 3679.1). Angle thickness is the actual, not the nominal.
 * - Welded (WB, WC): BlueScope, "Welded Beams and Columns" (AS/NZS 3679.2). No root radius.
 * - Hollow (SHS, RHS, CHS): Australian Tube Mills, "Design Capacity Tables for
 *   Structural Steel Hollow Sections", Aug 2013 (AS/NZS 1163). SHS/RHS corner
 *   radii follow its rule (fig 3.2): t <= 3 mm: inner 1.0t, outer 2.0t; else
 *   inner 1.5t, outer 2.5t. Actual corners may vary.
 * - Timber: sizes from manufacturer ranges and supplier listings (MGP10 seasoned
 *   pine, Wesbeam e-beam LVL, Hyne Beam 18 glulam, F17 KD hardwood). Dressed
 *   sizes as sold; MGP12 has the same sizes as MGP10.
 */
import type { SectionDims, SectionShape } from '../types';

export interface CatalogueEntry {
  /** Stable key, saved on an imported profile ('au:200UB25.4'). */
  key: string;
  /** The designation as the trade writes it; the imported profile's name. */
  name: string;
  /** Family, for grouping in the picker ('Universal beams (UB)'). */
  family: string;
  shape: Exclude<SectionShape, 'custom'>;
  dims: SectionDims;
}

const SHS_RADII = (t: number): Pick<SectionDims, 'ro' | 'ri'> => (t <= 3 ? { ro: 2 * t, ri: t } : { ro: 2.5 * t, ri: 1.5 * t });

const ib = (family: string, rows: [string, number, number, number, number, number][]): CatalogueEntry[] =>
  rows.map(([name, d, b, tf, tw, r1]) => ({ key: `au:${name}`, name, family, shape: 'ishape', dims: { d, b, tf, tw, r1 } }));

const UB = ib('Universal beams (UB)', [
  ['150UB14.0', 150, 75, 7.0, 5.0, 8.0],
  ['150UB18.0', 155, 75, 9.5, 6.0, 8.0],
  ['180UB16.1', 173, 90, 7.0, 4.5, 8.9],
  ['180UB22.2', 179, 90, 10.0, 6.0, 8.9],
  ['200UB18.2', 198, 99, 7.0, 4.5, 11.0],
  ['200UB25.4', 203.2, 133, 7.8, 5.8, 8.9],
  ['250UB25.7', 248, 124, 8.0, 5.0, 12.0],
  ['250UB31.4', 251.6, 146, 8.6, 6.1, 8.9],
  ['310UB32.0', 298, 149, 8.0, 5.5, 13.0],
  ['310UB40.4', 304, 165, 10.2, 6.1, 11.4],
  ['360UB44.7', 352, 171, 9.7, 6.9, 11.4],
  ['410UB53.7', 402.6, 178, 10.9, 7.6, 11.4],
  ['460UB67.1', 453.8, 190, 12.7, 8.5, 11.4],
  ['530UB82.0', 528.2, 209, 13.2, 9.6, 14.0],
  ['610UB101', 602, 228, 14.8, 10.6, 14.0],
]);

const UC = ib('Universal columns (UC)', [
  ['100UC14.8', 97, 99, 7.0, 5.0, 10.0],
  ['150UC23.4', 152.4, 152, 6.8, 6.1, 8.9],
  ['200UC46.2', 203.4, 203, 11.0, 7.3, 11.4],
  ['250UC72.9', 253.8, 254, 14.2, 8.6, 14.0],
  ['310UC96.8', 308, 305, 15.4, 9.9, 16.5],
]);

const WELDED: CatalogueEntry[] = (
  [
    ['700WB115', 692, 250, 16, 10],
    ['800WB122', 792, 250, 16, 10],
    ['900WB175', 900, 300, 20, 12],
    ['350WC197', 331, 350, 28, 20],
    ['400WC144', 382, 400, 16, 16],
  ] as [string, number, number, number, number][]
).map(([name, d, b, tf, tw]) => ({
  key: `au:${name}`,
  name,
  family: name.includes('WB') ? 'Welded beams (WB)' : 'Welded columns (WC)',
  shape: 'ishape' as const,
  dims: { d, b, tf, tw },
}));

const PFC: CatalogueEntry[] = (
  [
    ['75PFC', 75, 40, 6.1, 3.8, 8.0],
    ['100PFC', 100, 50, 6.7, 4.2, 8.0],
    ['125PFC', 125, 65, 7.5, 4.7, 8.0],
    ['150PFC', 150, 75, 9.5, 6.0, 10.0],
    ['200PFC', 200, 75, 12.0, 6.0, 12.0],
    ['250PFC', 250, 90, 15.0, 8.0, 12.0],
    ['300PFC', 300, 90, 16.0, 8.0, 14.0],
    ['380PFC', 380, 100, 17.5, 10.0, 14.0],
  ] as [string, number, number, number, number, number][]
).map(([name, d, b, tf, tw, r1]) => ({ key: `au:${name}`, name, family: 'Parallel flange channels (PFC)', shape: 'channel' as const, dims: { d, b, tf, tw, r1 } }));

const ANGLES: CatalogueEntry[] = [
  ...([
    ['50x50x5EA', 50, 4.6, 6.0],
    ['75x75x6EA', 75, 6.0, 8.0],
    ['90x90x8EA', 90, 7.8, 8.0],
    ['100x100x8EA', 100, 7.8, 8.0],
  ] as [string, number, number, number][]).map(([name, b, t, r1]) => ({
    key: `au:${name}`,
    name,
    family: 'Equal angles (EA)',
    shape: 'angle' as const,
    dims: { d: b, b, t, r1 },
  })),
  ...([
    ['75x50x6UA', 75, 50, 6.0, 7.0],
    ['100x75x8UA', 100, 75, 7.8, 8.0],
    ['125x75x8UA', 125, 75, 7.8, 8.0],
    ['150x90x10UA', 150, 90, 9.5, 10.0],
  ] as [string, number, number, number, number][]).map(([name, d, b, t, r1]) => ({
    key: `au:${name}`,
    name,
    family: 'Unequal angles (UA)',
    shape: 'angle' as const,
    dims: { d, b, t, r1 },
  })),
];

const HOLLOW: CatalogueEntry[] = [
  ...([
    ['50x50x3.0SHS', 50, 3.0],
    ['75x75x4.0SHS', 75, 4.0],
    ['89x89x5.0SHS', 89, 5.0],
    ['100x100x6.0SHS', 100, 6.0],
    ['150x150x6.0SHS', 150, 6.0],
    ['200x200x6.0SHS', 200, 6.0],
  ] as [string, number, number][]).map(([name, b, t]) => ({
    key: `au:${name}`,
    name,
    family: 'Square hollow sections (SHS)',
    shape: 'rhs' as const,
    dims: { d: b, b, t, ...SHS_RADII(t) },
  })),
  ...([
    ['75x50x3.0RHS', 75, 50, 3.0],
    ['100x50x4.0RHS', 100, 50, 4.0],
    ['125x75x5.0RHS', 125, 75, 5.0],
    ['150x100x5.0RHS', 150, 100, 5.0],
    ['200x100x6.0RHS', 200, 100, 6.0],
  ] as [string, number, number, number][]).map(([name, d, b, t]) => ({
    key: `au:${name}`,
    name,
    family: 'Rectangular hollow sections (RHS)',
    shape: 'rhs' as const,
    dims: { d, b, t, ...SHS_RADII(t) },
  })),
  ...([
    ['48.3x2.9CHS', 48.3, 2.9],
    ['60.3x2.9CHS', 60.3, 2.9],
    ['76.1x3.2CHS', 76.1, 3.2],
    ['101.6x3.2CHS', 101.6, 3.2],
    ['168.3x7.1CHS', 168.3, 7.1],
  ] as [string, number, number][]).map(([name, d, t]) => ({
    key: `au:${name}`,
    name,
    family: 'Circular hollow sections (CHS)',
    shape: 'chs' as const,
    dims: { d, t },
  })),
];

const timber = (family: string, suffix: string, sizes: [number, number][]): CatalogueEntry[] =>
  sizes.map(([d, b]) => {
    const name = `${d}x${b} ${suffix}`;
    return { key: `au:${name}`, name, family, shape: 'rectangle' as const, dims: { d, b } };
  });

const TIMBER: CatalogueEntry[] = [
  ...timber('Pine MGP10 / MGP12', 'MGP10', [[70, 35], [90, 35], [70, 45], [90, 45], [120, 45], [140, 45], [190, 45], [240, 45], [290, 45]]),
  ...timber('Hardwood F17', 'F17', [[90, 45], [140, 45], [190, 45], [240, 45], [290, 45]]),
  ...timber('LVL (e-beam)', 'LVL', [[150, 45], [240, 45], [300, 63]]),
  ...timber('Glulam GL18', 'GL18', [[240, 85], [330, 85], [420, 130]]),
];

/** Every catalogue entry, grouped by family in display order. */
export const SECTION_CATALOGUE: readonly CatalogueEntry[] = [...UB, ...UC, ...WELDED, ...PFC, ...ANGLES, ...HOLLOW, ...TIMBER];

/** The catalogue entry with `key`, or undefined. */
export const catalogueEntry = (key: string): CatalogueEntry | undefined => SECTION_CATALOGUE.find((e) => e.key === key);
