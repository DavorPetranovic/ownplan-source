import './ui/indexedDBStub'; // must load before @state/store (Images2D imports it)
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLACEMENT,
  pdfPicturesImage,
  rotatePlacementAround,
  type EmbeddedImage,
  type Reference,
  type ReferencePlacement,
} from '@core/index';
import type { PreparedDxf } from '@state/dxf/prepareDxf';
import { COLORS } from '../src/render/edgeStyle';
import {
  UNDERLAY_FILL_RENDER_ORDER,
  UNDERLAY_PICTURES_RENDER_ORDER,
  resolveUnderlayColor,
} from '../src/render/scene2d/underlayFills';
import { bodyTint } from '../src/render/scene2d/bodyTint';

type V = [number, number];

const layers = (color = 0): PreparedDxf['layers'] =>
  ({ L: { name: 'L', color } }) as unknown as PreparedDxf['layers'];

describe('resolveUnderlayColor: true black for a PDF page', () => {
  it('draws an explicit 0 black on a PDF page (trueColor)', () => {
    expect(resolveUnderlayColor({ layers: {}, trueColor: true }, 'pdf #000000', 0)).toBe('#000000');
  });
  it('keeps the DXF rule: 0 inherits the layer, then the underlay ink', () => {
    expect(resolveUnderlayColor({ layers: {} }, 'L', 0)).toBe(COLORS.underlay);
    expect(resolveUnderlayColor({ layers: layers(0xff0000) }, 'L', 0)).toBe('#ff0000');
  });
  it('null still inherits on a PDF page', () => {
    expect(resolveUnderlayColor({ layers: {}, trueColor: true }, 'pdf', null)).toBe(COLORS.underlay);
  });
  it('other colours draw as given either way', () => {
    expect(resolveUnderlayColor({ layers: {} }, 'L', 0x123456)).toBe('#123456');
    expect(resolveUnderlayColor({ layers: {}, trueColor: true }, 'L', 0x123456)).toBe('#123456');
  });
});

describe('PDF pictures draw order', () => {
  it('sits over image references (-3) and under the page fills', () => {
    expect(UNDERLAY_PICTURES_RENDER_ORDER).toBeGreaterThan(-3);
    expect(UNDERLAY_PICTURES_RENDER_ORDER).toBeLessThan(UNDERLAY_FILL_RENDER_ORDER);
  });
});

describe('bodyTint: a picked underlay tints as a fill does', () => {
  it('selection over pre-selection, in the fill colours and opacities', () => {
    expect(bodyTint(true, true)).toEqual({ color: COLORS.selected, opacity: 0.16 });
    expect(bodyTint(false, true)).toEqual({ color: COLORS.preselect, opacity: 0.22 });
    expect(bodyTint(false, false)).toEqual({ color: COLORS.plain, opacity: 0.02 });
  });
  it('a body outside the open context washes out grey', () => {
    expect(bodyTint(false, false, true)).toEqual({ color: COLORS.gridMajor, opacity: 0.05 });
  });
});

/** A local point through a placement (scale, then rotate, then translate), as the underlay groups apply it. */
const place = (pl: ReferencePlacement, q: V): V => {
  const a = (pl.rotation * Math.PI) / 180;
  const x = q[0] * pl.scale;
  const y = q[1] * pl.scale;
  return [pl.x + x * Math.cos(a) - y * Math.sin(a), pl.y + x * Math.sin(a) + y * Math.cos(a)];
};

const image: EmbeddedImage = { mime: 'image/png', data: 'AAAA', width: 400, height: 200 } as EmbeddedImage;
const pictures = { image, rect: [20, 30, 220, 130] as [number, number, number, number] }; // 0.5 mm per px
const pdf = (placement: ReferencePlacement, clip?: Reference['clip']): Reference =>
  ({ id: 'pdf1', name: 'p.pdf', kind: 'pdf', page: 1, pageSize: [297, 210], placement, ...(clip ? { clip } : {}) }) as unknown as Reference;

/** Paper mm of a picture pixel. */
const paperOf = (u: V): V => [20 + u[0] * 0.5, 30 + u[1] * 0.5];

const close = (a: V, b: V) => {
  expect(a[0]).toBeCloseTo(b[0], 6);
  expect(a[1]).toBeCloseTo(b[1], 6);
};

describe('pdfPicturesImage placement', () => {
  const pl: ReferencePlacement = { ...DEFAULT_PLACEMENT, x: 1000, y: -500, rotation: 37, scale: 50 };
  const ref = pdf(pl);
  const pic = pdfPicturesImage(ref, pictures)!;

  it('keeps the page id (so a running Move / Rotate of the page previews it) and becomes an image', () => {
    expect(pic.id).toBe('pdf1');
    expect(pic.kind).toBe('image');
    expect(pic.image).toBe(image);
    expect(pdfPicturesImage(ref, pictures)).toBe(pic);
  });

  it('puts every pixel where the page puts its paper point (rect offset, scale, rotation)', () => {
    for (const u of [[0, 0], [400, 0], [400, 200], [123, 77]] as V[]) {
      close(place(pic.placement!, u), place(pl, paperOf(u)));
    }
  });

  it('follows a Move and a Rotate of the page exactly like its line work', () => {
    const moveDx = 340;
    const moveDy = -120;
    const pivot: V = [800, 900];
    const preview = (p: ReferencePlacement) =>
      rotatePlacementAround({ ...p, x: p.x + moveDx, y: p.y + moveDy }, pivot, -64);
    // The line work's group: the page placement previewed. The picture's group: its own placement previewed.
    const pageP = preview(pl);
    const picP = preview(pic.placement!);
    for (const u of [[0, 0], [400, 200], [10, 190]] as V[]) {
      close(place(picP, u), place(pageP, paperOf(u)));
    }
    // And the same as rebuilding the picture from the committed (moved, rotated) page.
    const committed = pdfPicturesImage(pdf(pageP), pictures)!;
    close([committed.placement!.x, committed.placement!.y], [picP.x, picP.y]);
    expect(committed.placement!.rotation).toBeCloseTo(picP.rotation, 9);
    expect(committed.placement!.scale).toBeCloseTo(picP.scale, 9);
  });

  it('converts the crop from paper mm to picture pixels', () => {
    const clip = {
      outer: [[20, 30], [120, 30], [120, 80], [20, 80]] as V[],
      holes: [[[60, 40], [70, 40], [70, 50]] as V[]],
    };
    const c = pdfPicturesImage(pdf(pl, clip), pictures)!;
    expect(c.clip!.outer).toEqual([[0, 0], [200, 0], [200, 100], [0, 100]]);
    expect(c.clip!.holes[0]).toEqual([[80, 20], [100, 20], [100, 40]]);
    // A crop point lands on the same world point through either placement.
    close(place(c.placement!, c.clip!.holes[0][2]), place(pl, clip.holes[0][2]));
  });

  it('has no crop when the page has none', () => {
    expect(pic.clip).toBeUndefined();
  });
});

describe('pdfPicturesImage crop cut to the picture', () => {
  // Picture pixels span [0, 400] x [0, 200]; paper rect [20, 220] x [30, 130] at 0.5 mm per px.
  const pl: ReferencePlacement = { ...DEFAULT_PLACEMENT, x: 1000, y: -500, rotation: 0, scale: 50 };
  const insideRect = (ring: V[]) => {
    for (const [x, y] of ring) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(400);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(200);
    }
  };
  const bbox = (ring: V[]) => [
    Math.min(...ring.map((p) => p[0])),
    Math.min(...ring.map((p) => p[1])),
    Math.max(...ring.map((p) => p[0])),
    Math.max(...ring.map((p) => p[1])),
  ];
  const area = (ring: V[]) =>
    Math.abs(ring.reduce((s, p, i) => {
      const q = ring[(i + 1) % ring.length];
      return s + p[0] * q[1] - q[0] * p[1];
    }, 0)) / 2;

  it('cuts a crop larger than the picture to its pixel rect', () => {
    const clip = { outer: [[0, 0], [297, 0], [297, 210], [0, 210]] as V[], holes: [] };
    const c = pdfPicturesImage(pdf(pl, clip), pictures)!;
    insideRect(c.clip!.outer);
    expect(bbox(c.clip!.outer)).toEqual([0, 0, 400, 200]);
    expect(area(c.clip!.outer)).toBeCloseTo(400 * 200, 6);
  });

  it('draws no pictures when the crop lies beside them', () => {
    const clip = { outer: [[230, 30], [290, 30], [290, 130], [230, 130]] as V[], holes: [] };
    expect(pdfPicturesImage(pdf(pl, clip), pictures)).toBeNull();
    // Cached like a hit: the same answer again.
    const ref = pdf(pl, clip);
    expect(pdfPicturesImage(ref, pictures)).toBeNull();
    expect(pdfPicturesImage(ref, pictures)).toBeNull();
  });

  it('cuts a partly overlapping crop and its holes; drops a hole outside the picture', () => {
    // Paper [120, 270] x [80, 180] -> pixels [200, 500] x [100, 300], cut to [200, 400] x [100, 200].
    const clip = {
      outer: [[120, 80], [270, 80], [270, 180], [120, 180]] as V[],
      holes: [
        [[200, 100], [240, 100], [240, 120], [200, 120]] as V[], // straddles the right edge
        [[250, 150], [260, 150], [260, 160]] as V[], // past the picture
      ],
    };
    const c = pdfPicturesImage(pdf(pl, clip), pictures)!;
    insideRect(c.clip!.outer);
    expect(bbox(c.clip!.outer)).toEqual([200, 100, 400, 200]);
    expect(area(c.clip!.outer)).toBeCloseTo(200 * 100, 6);
    expect(c.clip!.holes).toHaveLength(1);
    insideRect(c.clip!.holes[0]);
    expect(bbox(c.clip!.holes[0])).toEqual([360, 140, 400, 180]);
  });

  it('cuts a triangle crop across a corner (any ring, not only boxes)', () => {
    // Paper (10, 20), (60, 20), (10, 70) -> pixels (-20, -20), (80, -20), (-20, 80).
    const clip = { outer: [[10, 20], [60, 20], [10, 70]] as V[], holes: [] };
    const c = pdfPicturesImage(pdf(pl, clip), pictures)!;
    insideRect(c.clip!.outer);
    // The right triangle (0,0), (60,0), (0,60) is what lies inside.
    expect(area(c.clip!.outer)).toBeCloseTo(1800, 6);
  });

  it('still maps the cut crop through a rotated placement', () => {
    const rot: ReferencePlacement = { ...DEFAULT_PLACEMENT, x: 1000, y: -500, rotation: 37, scale: 50 };
    const clip = { outer: [[120, 80], [270, 80], [270, 180], [120, 180]] as V[], holes: [] };
    const c = pdfPicturesImage(pdf(rot, clip), pictures)!;
    insideRect(c.clip!.outer);
    // Every cut corner lands on the world point of its paper point through the page's placement.
    for (const u of c.clip!.outer) close(place(c.placement!, u), place(rot, paperOf(u)));
    // The corner (400, 200) of the picture is one of them, at paper (220, 130).
    expect(c.clip!.outer.some((u) => Math.abs(u[0] - 400) < 1e-9 && Math.abs(u[1] - 200) < 1e-9)).toBe(true);
  });
});
