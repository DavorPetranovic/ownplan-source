"""Bakes plant models into packs for the vegetation engine (format: src/render/vegetation/engine/types.ts).

  python scripts/vegetation/bake.py [key ...] [--jobs 4] [--out DIR] [--report DIR] [--index]

What to bake comes from <packs>/sources.json, which stays outside the repo with the packs
(CADD_VEG_PACKS, default ~/.cadd/veg-packs). One entry per plant:

  key, name, group, order      identity; the pack id is a hash of the key; group and order go to names.json
  path, reader, textures       model file, 'obj' or 'fbx-ascii', extra texture folders
  up, mmPerUnit, groundZ       'Y' or 'Z', scale to mm, ground level in mm after scaling
  kind, heightMm               plant kind; heightMm rescales the plant when given
  materials                    { regex: { drop, role, tint, gain, translucency, roughness, alpha, plume } }, first match
                               wins; plume redraws a coarse seed head texture finer, with hairs along its edge
  thin                         { radiusMm, tint }: wood tubes under this radius become their own tinted material
  strayMm                      twigs farther than this from any leaf are dropped (default 6% of the height, trees only)
  mesh1                        { wood: share of wood triangles kept, dropRadiusMm }
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor, as_completed

import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt, gaussian_filter, map_coordinates
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import ConvexHull, cKDTree

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import raster  # noqa: E402
import textures  # noqa: E402
from readers import READERS  # noqa: E402

PACKS = os.environ.get('CADD_VEG_PACKS') or os.path.join(os.path.expanduser('~'), '.cadd', 'veg-packs')
LEVELS = (128, 64, 32, 16, 8, 4, 2)
WOOD = re.compile(r'bark|trunk|stem|stalk|twig|root|brk|cap', re.I)
FLOWER = re.compile(r'flower|fruit|petal|spike', re.I)
ROLE = {
    'wood': dict(roughness=.9, translucency=0.),
    'leaf': dict(roughness=.6, translucency=.45),
    'flower': dict(roughness=.75, translucency=.3),
}
LUM = np.array([.2126, .7152, .0722], np.float32)
VERTEX = np.dtype([('pos', '<u2', 3), ('ao', '<u2'), ('n', 'i1', 3), ('flex', 'u1'), ('cn', 'i1', 3), ('rnd', 'u1'),
                   ('uv', '<f4', 2)])
VOXEL = np.dtype([('cell', 'u1', 3), ('ao', 'u1'), ('n', 'i1', 3), ('trans', 'u1'), ('rgb', 'u1', 3), ('flex', 'u1')])
assert VERTEX.itemsize == 24 and VOXEL.itemsize == 12


def unit(v, axis=-1):
    return v / np.maximum(np.linalg.norm(v, axis=axis, keepdims=True), 1e-20)


def pack_id(key):
    return hashlib.sha256(('veg:' + key).encode()).hexdigest()[:10]


# ---------------------------------------------------------------- geometry


class Soup:
    """Triangles with per-corner data: P, N, UV (T,3,k) and material M."""

    def __init__(self, P, N, UV, M):
        self.P, self.N, self.UV, self.M = P, N, UV, M

    def __len__(self):
        return len(self.P)

    def take(self, k):
        return Soup(self.P[k], self.N[k], self.UV[k], self.M[k])

    @staticmethod
    def join(parts):
        return Soup(*(np.concatenate([getattr(p, a) for p in parts]) for a in ('P', 'N', 'UV', 'M')))


def face_cross(P):
    return np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0])


def clip_plane(s, side):
    """Cuts every triangle where the per-corner distance `side` (T,3) is zero and keeps the positive part."""
    up = (side >= 0).sum(1)
    parts = [s.take(up == 3)]
    C = np.concatenate([s.P, s.N, s.UV, side[..., None]], 2)
    for n in (1, 2):
        k = np.where(up == n)[0]
        if not len(k):
            continue
        # rotate the odd corner to the front, winding kept
        odd = (side[k] >= 0) if n == 1 else (side[k] < 0)
        r = odd.argmax(1)
        c = C[k[:, None], (r[:, None] + np.arange(3)) % 3]
        a, b, d = c[:, 0], c[:, 1], c[:, 2]
        cut = lambda p, q: p + (q - p) * (p[:, 8] / (p[:, 8] - q[:, 8]))[:, None]
        ab, ad = cut(a, b), cut(a, d)
        tri = [np.stack([a, ab, ad], 1)] if n == 1 else [np.stack([ab, b, d], 1), np.stack([ab, d, ad], 1)]
        parts += [Soup(x[..., :3], x[..., 3:6], x[..., 6:8], s.M[k]) for x in tri]
    return Soup.join(parts)


def clip_ground(s):
    s = clip_plane(s, s.P[..., 2])
    s.P[..., 2] = np.maximum(s.P[..., 2], 0)
    return s


def weld(P, tol):
    """Corner -> welded point number, (T,3)."""
    q = np.round(P.reshape(-1, 3) / tol).astype(np.int64)
    _, inv = np.unique(q, axis=0, return_inverse=True)
    return inv.reshape(-1, 3)


def components(W):
    n = W.max() + 1 if len(W) else 0
    g = coo_matrix((np.ones(len(W) * 2), (np.r_[W[:, 0], W[:, 1]], np.r_[W[:, 1], W[:, 2]])), shape=(n, n))
    _, lab = connected_components(g, directed=False)
    _, c = np.unique(lab[W[:, 0]], return_inverse=True)
    return c


def clean(s, size):
    """Drops degenerate and duplicate faces. Returns the soup and what went."""
    n = len(s)
    W = weld(s.P, size * 2e-6)
    A = np.linalg.norm(face_cross(s.P), axis=1)
    ok = np.isfinite(s.P).all((1, 2)) & (W[:, 0] != W[:, 1]) & (W[:, 1] != W[:, 2]) & (W[:, 0] != W[:, 2])
    ok &= A > (size * 1e-6) ** 2
    s, W = s.take(ok), W[ok]
    _, first = np.unique(np.c_[np.sort(W, 1), s.M], axis=0, return_index=True)
    first.sort()
    return s.take(first), dict(degenerate=int(n - ok.sum()), duplicate=int(ok.sum() - len(first)))


def fix_normals(s, comp, wood):
    """Wood tubes wind outward; every normal sits on the winding side; broken ones are rebuilt."""
    F = face_cross(s.P)
    c = s.P.mean(1)
    n = comp.max() + 1
    area = np.linalg.norm(F, axis=1)
    w = np.bincount(comp, area, n)
    mid = np.stack([np.bincount(comp, area * c[:, i], n) for i in range(3)], 1) / np.maximum(w, 1e-20)[:, None]
    vol = np.bincount(comp, ((c - mid[comp]) * F).sum(1), n)
    flip = wood & (vol[comp] < 0)
    for a in (s.P, s.N, s.UV):
        a[flip] = a[flip][:, [0, 2, 1]]
    F[flip] *= -1
    f = unit(F)
    L = np.linalg.norm(s.N, axis=2)
    bad = ~np.isfinite(L) | (L < .5)
    N = np.where(bad[..., None], 0, s.N) / np.where(bad, 1, np.maximum(L, 1e-9))[..., None]
    back = (N * f[:, None]).sum(2)
    whole = back.sum(1) < 0
    N[whole] *= -1
    back[whole] *= -1
    bad |= back < (-.2 if wood.any() else 0)
    if wood.any():
        # tubes exported with face normals get round ones
        flat = np.bincount(comp, (back > .9995).all(1), n) / np.bincount(comp, minlength=n)
        bad |= (flat[comp] > .8)[:, None]
    if bad.any():
        W = weld(s.P, max(np.ptp(s.P.reshape(-1, 3), 0).max(), 1) * 2e-6)
        sm = np.zeros((W.max() + 1, 3))
        for k in range(3):
            np.add.at(sm, W[:, k], F)
        N = np.where(bad[..., None], np.where(wood[:, None, None], unit(sm)[W], f[:, None]), N)
    s.N = unit(N)
    return int(bad.sum()), int(flip.sum())


def wood_radius(s, comp):
    """Tube radius per triangle from how fast the smooth normal turns, and per component.

    The second estimate, the flux of position through the skin over its area, holds for coarse tubes and
    odd normals; it bounds the first.
    """
    n = np.bincount(comp)
    F = face_cross(s.P)
    c = s.P.mean(1)
    area = np.linalg.norm(F, axis=1)
    w = np.maximum(np.bincount(comp, area), 1e-20)
    mid = np.stack([np.bincount(comp, area * c[:, i]) for i in range(3)], 1) / w[:, None]
    tube = np.abs(np.bincount(comp, ((c - mid[comp]) * F).sum(1))) / w
    k = np.zeros(len(s))
    for a, b in ((0, 1), (1, 2), (2, 0)):
        k = np.maximum(k, np.linalg.norm(s.N[:, a] - s.N[:, b], axis=1)
                       / np.maximum(np.linalg.norm(s.P[:, a] - s.P[:, b], axis=1), 1e-9))
    r = np.minimum(1 / np.maximum(k, 1e-9), 4 * tube[comp])
    order = np.lexsort((r, comp))
    med = r[order][np.cumsum(n) - n + n // 2]
    return r, np.minimum(med, 2 * tube)


def taper_ends(s, trunk_r, height):
    """Draws the open ends of sawn stems together to a point. Ends that sit in other wood stay."""
    W = weld(s.P, max(np.ptp(s.P.reshape(-1, 3), 0).max(), 1) * 2e-6)
    n = W.max() + 1
    P = np.zeros((n, 3))
    P[W.ravel()] = s.P.reshape(-1, 3)
    comp = np.zeros(n, np.int64)
    comp[W.ravel()] = np.repeat(components(W), 3)
    E = np.sort(np.concatenate([W[:, [0, 1]], W[:, [1, 2]], W[:, [2, 0]]]), 1)
    u, c = np.unique(E, axis=0, return_counts=True)
    open_ = u[c == 1]
    if not len(open_):
        return 0
    g = coo_matrix((np.ones(len(open_)), (open_[:, 0], open_[:, 1])), shape=(n, n))
    lab = connected_components(g, directed=False)[1]
    loops = {}
    for v in np.unique(open_):
        loops.setdefault(lab[v], []).append(v)
    tree, done = cKDTree(P), 0
    for ring in loops.values():
        ring = np.array(ring)
        mid = P[ring].mean(0)
        r = np.linalg.norm(P[ring] - mid, axis=1).mean()
        if len(ring) < 3 or r < max(.06 * trunk_r, 3) or mid[2] < .03 * height:
            continue
        near = np.array(tree.query_ball_point(mid, 3 * r))
        other = near[comp[near] != comp[ring[0]]]
        # an end is joined when wood of its own size or thicker runs past it
        if len(other) and np.linalg.norm(P[other] - mid, axis=1).min() < 1.5 * r:
            continue
        next_ = np.setdiff1d(np.unique(u[np.isin(u, ring).any(1)]), ring)
        if not len(next_):
            continue
        axis = mid - P[next_].mean(0)
        L = np.linalg.norm(axis)
        P[ring] = mid + axis / max(L, 1e-9) * min(L * .5, r)
        done += 1
    s.P = P[W]
    return done


def stray_twigs(s, twig, leaf, reach):
    """Marks the twig pieces whose every point is farther than `reach` from any leaf."""
    out = np.zeros(len(s), bool)
    if not twig.any() or leaf.sum() < 50:
        return out
    comp = components(weld(s.P[twig], max(np.ptp(s.P.reshape(-1, 3), 0).max(), 1) * 2e-6))
    d = cKDTree(s.P[leaf].mean(1)).query(s.P[twig].mean(1))[0]
    near = np.full(comp.max() + 1, np.inf)
    np.minimum.at(near, comp, d)
    out[twig] = near[comp] > reach
    return out


def leaf_width(s, a):
    """Typical width of one leaf of this material, mm. `a` is its alpha picture, or None.

    Four times the mean distance to the edge is the width of a strip.
    """
    area = np.linalg.norm(face_cross(s.P), axis=1) / 2
    if a is None:
        comp = components(weld(s.P, max(np.ptp(s.P.reshape(-1, 3), 0).max(), 1) * 2e-6))
        w = np.bincount(comp, area)
        lo, hi = np.full((len(w), 3), np.inf), np.full((len(w), 3), -np.inf)
        for k in range(3):
            np.minimum.at(lo, comp, s.P[:, k])
            np.maximum.at(hi, comp, s.P[:, k])
        width = w / np.maximum(np.linalg.norm(hi - lo, axis=1), 1e-9)
    else:
        d1, d2 = s.UV[:, 1] - s.UV[:, 0], s.UV[:, 2] - s.UV[:, 0]
        texels = np.abs(d1[:, 0] * d2[:, 1] - d1[:, 1] * d2[:, 0]) / 2 * a.size
        mask = np.pad(a >= .5, 1)
        width = 4 * distance_transform_edt(mask)[mask].mean() * np.sqrt(area / np.maximum(texels, 1e-9))
        w = area
    o = np.argsort(width)
    return float(width[o][np.searchsorted(np.cumsum(w[o]), w.sum() / 2).clip(0, len(o) - 1)])


# ---------------------------------------------------------------- foliage cards


def outline(mask):
    """Convex polygon of at most 6 corners round the set cells, in unit coordinates, inside the unit square."""
    n = mask.shape[0]
    j, i = np.where(mask)
    if not len(i):
        return np.zeros((0, 2))
    c = np.concatenate([np.c_[i + a, j + b] for a in (-.5, 1.5) for b in (-.5, 1.5)]).clip(0, n) / n
    p = c[ConvexHull(c).vertices]
    cross = lambda u, v: u[0] * v[1] - u[1] * v[0]
    while len(p) > 4:
        best = None
        for k in range(len(p)):
            a, b, c0, d = (p[(k + o) % len(p)] for o in (-1, 0, 1, 2))
            u, v = b - a, c0 - d
            D = cross(u, v)
            if D >= -1e-12 and D <= 1e-12:
                continue
            t = cross(c0 - b, v) / D
            x = b + u * t
            if t < 0 or cross(c0 - b, u) / D < 0 or (x < -1e-9).any() or (x > 1 + 1e-9).any():
                continue
            g = abs(cross(b - x, c0 - x)) / 2
            if best is None or g < best[0]:
                best = (g, k, x)
        if best is None or (len(p) <= 6 and best[0] > .02):
            break
        _, k, x = best
        q = [p[o] for o in range(len(p)) if o not in (k, (k + 1) % len(p))]
        q.insert(k if k + 1 < len(p) else len(q), x)
        p = np.array(q)
    return p


def clip_strips(s, a):
    """Cuts cards of several quads, each showing the whole picture, to the outline of the picture."""
    if not len(s):
        return s, False
    comp = components(weld(s.P, max(np.ptp(s.P.reshape(-1, 3), 0).max(), 1) * 2e-6))
    n = comp.max() + 1
    lo, hi = np.full((n, 2), np.inf), np.full((n, 2), -np.inf)
    for k in range(3):
        np.minimum.at(lo, comp, s.UV[:, k])
        np.maximum.at(hi, comp, s.UV[:, k])
    base = np.floor(lo + .02)
    whole = ((hi - base < 1.02) & (hi - lo > .85)).all(1) & (np.bincount(comp) > 2)
    x = s.take(whole[comp])
    if len(x) < .2 * len(s) or len(x) < 500:
        return s, False
    h, w = a.shape
    j, i = np.where((a >= .4).reshape(64, h // 64, 64, w // 64).any((1, 3))) if min(h, w) >= 64 else np.where(a >= .4)
    size = (64, 64) if min(h, w) >= 64 else (h, w)
    mask = np.zeros((64, 64), bool)
    mask[(j * 64 // size[0]), (i * 64 // size[1])] = True
    p = outline(mask)
    p = np.c_[p[:, 0], 1 - p[:, 1]]
    if (np.roll(p, -1, 0)[:, 0] * p[:, 1] - np.roll(p, -1, 0)[:, 1] * p[:, 0]).sum() > 0:
        p = p[::-1]
    y = Soup(x.P, x.N, x.UV - base[comp[whole[comp]]][:, None], x.M)
    for k in range(len(p)):
        e = p[(k + 1) % len(p)] - p[k]
        mid = p[k] + e / 2
        if mid.min() < .004 or mid.max() > .996:
            continue
        d = e[0] * (y.UV[..., 1] - p[k, 1]) - e[1] * (y.UV[..., 0] - p[k, 0])
        d[np.abs(d) < 1e-6] = 0
        y = clip_plane(y, d)
    area = np.linalg.norm(face_cross(y.P), axis=1)
    y = y.take(area > area.mean() * 1e-4)
    # worth it only when it saves clearly more fill than it costs in triangles
    if area.sum() > .85 * np.linalg.norm(face_cross(x.P), axis=1).sum() or len(y) > 2.5 * len(x):
        return s, False
    return Soup.join([s.take(~whole[comp]), y]), True


def trim_cards(s, alpha, limit):
    """Cuts flat two-triangle cards to the outline of their alpha; drops triangles with no opaque texel.

    `alpha[m]` is the level 0 alpha of material m, or None when it is opaque. Surfaces are only cut, never
    moved, so the picture stays the same.
    """
    info = dict(cards=0, before=0., after=0., cut=set())
    area = lambda x: float(np.linalg.norm(face_cross(x.P), axis=1).sum() / 2)
    out = []
    for m in np.unique(s.M):
        x = s.take(s.M == m)
        a = alpha[m]
        if a is None:
            out.append(x)
            continue
        info['before'] += area(x)
        comp = components(weld(x.P, max(np.ptp(x.P.reshape(-1, 3), 0).max(), 1) * 2e-6))
        n = np.bincount(comp)
        pair = n[comp] == 2
        quads, rest = [], [x.take(~pair)]
        if 0 < pair.sum() // 2 <= limit:
            o = np.argsort(np.where(pair, comp, comp.max() + 1), kind='stable')[:pair.sum()].reshape(-1, 2)
            cache = {}
            for t0, t1 in o:
                P0, P1 = x.P[t0], x.P[t1]
                d = np.linalg.norm(P0[:, None] - P1[None], axis=2)
                far = d.min(1) > 1e-6 * (1 + d.max())
                lone = d.min(0) > 1e-6 * (1 + d.max())
                if far.sum() != 1 or lone.sum() != 1:
                    rest.append(x.take([t0, t1]))
                    continue
                k = int(far.argmax())
                l = int(lone.argmax())
                C = np.concatenate([x.P[t0], x.N[t0], x.UV[t0]], 1)[[k, (k + 1) % 3, (k + 2) % 3]]
                D = np.concatenate([x.P[t1], x.N[t1], x.UV[t1]], 1)[l]
                e1, e2 = C[1] - C[0], C[2] - C[0]
                gap = D - (C[1] + C[2] - C[0])
                if np.linalg.norm(gap[:3]) > .03 * np.linalg.norm(e1[:3] + e2[:3]) or abs(gap[6:]).max() > .03:
                    rest.append(x.take([t0, t1]))
                    continue
                u0 = C[0, 6:] - np.floor(C[:, 6:].min(0) + 1e-6)
                key = tuple(np.round(np.r_[u0, e1[6:], e2[6:]], 3))
                if key not in cache:
                    g = (np.arange(192) + .5) / 192
                    uv = u0 + g[None, :, None] * e1[6:] + g[:, None, None] * e2[6:]
                    h, w = a.shape
                    hit = a[((1 - uv[..., 1] % 1) * h).astype(int).clip(0, h - 1), ((uv[..., 0] % 1) * w).astype(int).clip(0, w - 1)] >= .4
                    cache[key] = outline(hit.reshape(64, 3, 64, 3).any((1, 3)))
                p = cache[key]
                if not len(p):
                    continue
                q = p[:, 0] * np.roll(p[:, 1], -1) - p[:, 1] * np.roll(p[:, 0], -1)
                if abs(q.sum()) / 2 > .85:
                    rest.append(x.take([t0, t1]))
                    continue
                if q.sum() < 0:
                    p = p[::-1]
                v = C[0] + p[:, :1] * e1 + p[:, 1:] * e2
                tri = np.stack([np.stack([v[0], v[i], v[i + 1]]) for i in range(1, len(v) - 1)])
                quads.append(Soup(tri[..., :3], tri[..., 3:6], tri[..., 6:], np.full(len(tri), m)))
                info['cards'] += 1
        else:
            rest.append(x.take(pair))
        y, done = clip_strips(Soup.join(rest), a)
        if done:
            info['cut'].add(int(m))
        h, w = a.shape
        f = max(1, w // 128), max(1, h // 128)
        coarse = (a[:h // f[1] * f[1], :w // f[0] * f[0]] >= .4).reshape(h // f[1], f[1], w // f[0], f[0]).any((1, 3))
        y = y.take(raster.uv_touches(y.UV, coarse))
        y = Soup.join(quads + [y]) if quads else y
        info['after'] += area(y)
        out.append(y)
    return Soup.join(out), info


# ---------------------------------------------------------------- the plant's own density


class Fields:
    """Crown normal, openness and wind flex, sampled from the plant's smoothed leaf area."""

    G = 72

    def __init__(self, s, role, tx, meta, height, kind, radius, trunk_r, crown_r):
        G = self.G
        lo, hi = s.P.min((0, 1)), s.P.max((0, 1))
        self.cell = cell = float((hi - lo).max()) * 1.25 / G
        self.o = (lo + hi) / 2 - cell * G / 2
        rng = np.random.default_rng(7)
        A = np.linalg.norm(face_cross(s.P), axis=1) / 2
        n = 1_500_000
        cdf = np.cumsum(A)
        t = np.searchsorted(cdf, (np.arange(n) + rng.random(n)) / n * cdf[-1]).clip(0, len(A) - 1)
        b = np.sort(rng.random((n, 2)), 1)
        w = np.c_[b[:, 0], b[:, 1] - b[:, 0], 1 - b[:, 1]]
        p = (s.P[t] * w[..., None]).sum(1)
        uv = (s.UV[t] * w[..., None]).sum(1)
        m = s.M[t]
        mt = meta[m]
        x = ((uv[:, 0] % 1) * mt[:, 1]).astype(int).clip(0, mt[:, 1] - 1)
        y = ((1 - uv[:, 1] % 1) * mt[:, 2]).astype(int).clip(0, mt[:, 2] - 1)
        ok = (mt[:, 3] == 0) | (tx[mt[:, 0] + y * mt[:, 1] + x, 3] >= .5)
        p, t, wood = p[ok], t[ok], role[m[ok]] == 0
        self.leaf_area = float((~wood).mean() * cdf[-1] * ok.mean()) if len(p) else 0.
        ijk = ((p - self.o) / cell).astype(int).clip(0, G - 1)
        flat = np.ravel_multi_index(ijk.T, (G, G, G))
        per = cdf[-1] / n
        hist = lambda k: np.bincount(flat[k], minlength=G ** 3).reshape(G, G, G) * per
        leaf, bark = hist(~wood), hist(wood)
        # optical depth of one cell: half the leaf area per cross section, less some for leaves shading leaves
        tau = (gaussian_filter(leaf, .7) * .4 + gaussian_filter(bark, .7) * .5) / cell ** 2
        k = np.arange(96) + .5
        z = 1 - 2 * k / 96
        a = np.pi * (1 + 5 ** .5) * k
        d = np.c_[np.cos(a) * np.sqrt(1 - z * z), np.sin(a) * np.sqrt(1 - z * z), z]
        wt = np.clip(.35 + .65 * z, 0, None)
        self.open = raster.openness(tau.astype(np.float32), d, wt / wt.sum(), 1.5)
        rho = leaf if (~wood).sum() > 1000 else leaf + bark
        g = np.zeros((G, G, G, 3))
        for sg, amt in ((1.6, .45), (4., 1.)):
            q = np.stack(np.gradient(gaussian_filter(rho, sg)), -1)
            L = np.linalg.norm(q, axis=3)
            ref = np.quantile(L[gaussian_filter(rho, 1.) > rho.mean() * .2], .7)
            g -= amt * q / np.maximum(L, ref)[..., None]
        c = (np.stack(np.meshgrid(*[np.arange(G)] * 3, indexing='ij'), -1) + .5) * cell + self.o
        mid = p[~wood].mean(0) if (~wood).sum() > 1000 else p.mean(0)
        ext = (hi - lo) / 2
        g += .5 * (c - mid) / ext
        self.nrm = unit(g)
        # wind: 0 at the ground, growing with height and with distance from stiff wood
        h = np.clip(c[..., 2] / height, 0, 1)
        if kind == 'tree':
            stiff = wood & (radius[t] > .35 * trunk_r)
            far = distance_transform_edt(hist(stiff) == 0) * cell if stiff.any() else np.hypot(c[..., 0], c[..., 1])
            f = .18 * h ** 1.5 + .82 * np.clip(gaussian_filter(far, 1.) / (.55 * crown_r), 0, 1) ** .8 * (.35 + .65 * h)
        else:
            f = .75 * h ** 1.5 + .25 * np.clip(np.hypot(c[..., 0], c[..., 1]) / crown_r, 0, 1)
        self.flex, self.height = f, height
        self.ref = float(np.quantile(self.ao_raw(p[:: max(1, len(p) // 200000)]), .985))

    def at(self, f, P):
        q = ((P.reshape(-1, 3) - self.o) / self.cell - .5).T
        return map_coordinates(f, q, order=1, mode='nearest').reshape(P.shape[:-1])

    def ao_raw(self, P):
        return self.at(self.open, P)

    def ao(self, P):
        return np.clip(self.ao_raw(P) / self.ref, .04, 1)

    def normal(self, P):
        return unit(np.stack([self.at(self.nrm[..., i], P) for i in range(3)], -1))

    def wind(self, P):
        up = np.clip(P[..., 2] / (.12 * self.height), 0, 1)
        return np.clip(self.at(self.flex, P), 0, 1) * up * up * (3 - 2 * up)


# ---------------------------------------------------------------- pictures


def view(yaw, pitch):
    f = np.array([np.cos(yaw) * np.cos(pitch), np.sin(yaw) * np.cos(pitch), -np.sin(pitch)])
    r = np.array([f[1], -f[0], 0])
    r /= np.linalg.norm(r)
    return np.stack([r, np.cross(r, f), f])


VIEWS = [(y, p) for p in (0., .35, .95) for y in (.3, 1.87, 3.44, 5.01)]
SUNS = unit(np.array([[.45, -.35, .75], [-.7, .3, .5], [.1, .8, .55]]))
SUN, SKY, GROUND = 3., 1.2, .5
LEAF_FACING = .35


def shade(alb, n, ao, trans, f):
    """Close to the engine's lighting (materials/shared.ts): suns, sky, light through leaves, no highlight.

    Occlusion also stands in for the shadow map. `f` is the view direction, into the picture. Good enough to
    choose voxels and draw contact sheets; calibrate.mjs measures the gains in the engine itself.
    """
    front_, thru = 0, 0
    for s in SUNS:
        d = n @ s
        arrive = SUN * np.clip(ao * 1.8, 0, 1) * (.6 + .4 * ao) / np.pi
        front = np.clip(d, 0, 1)
        into = max(float(f @ s), 0)
        front_ = front_ + arrive * front
        thru = thru + arrive * trans * (.3 + .7 * np.clip(-d, 0, 1) + 1.1 * into ** 3) * (1 - .6 * front)
    amb = ao * (GROUND + (SKY - GROUND) * (.5 + .5 * n[..., 2])) * (1 + .3 * trans) / np.pi * 2
    k = len(SUNS)
    return alb * ((front_ / k + amb)[..., None] + (thru / k)[..., None] * np.array([1.1, 1.15, .5]))


class Scene:
    """The finished mesh with everything needed to draw it."""

    def __init__(self, s, A, trans, color, tx, meta, ctr, dia):
        self.s, self.A, self.trans, self.color, self.tx, self.meta = s, A, trans, color, tx, meta
        self.ctr, self.dia = ctr, dia
        self.M = s.M.astype(np.int64)

    def draw(self, V, R, shaded=True):
        Q = (self.s.P - self.ctr) @ V.T
        X, Y = (Q[..., 0] / self.dia + .5) * R, (.5 - Q[..., 1] / self.dia) * R
        z, tri, bar, tex = raster.gbuffer(X, Y, Q[..., 2], self.s.UV, self.M, self.tx, self.meta, R, R)
        hit = tri >= 0
        if not shaded:
            return hit, None
        t, b = tri[hit], bar[hit]
        w = np.c_[1 - b.sum(1), b][..., None]
        a = (self.A[t] * w).sum(1)
        m = self.M[t]
        alb = self.tx[tex[hit], :3] * self.color[m]
        wood = self.meta[m, 4] == 1
        g = (self.s.N[t] * w).sum(1)
        g = np.where((g @ V[2] > 0)[:, None], -g, g)
        own = wood | (self.trans[m] <= 0)
        n = unit(np.where(own[:, None], g, (1 - LEAF_FACING) * a[:, :3] + LEAF_FACING * g))
        out = np.zeros((R, R, 3), np.float32)
        out[hit] = shade(alb, n, a[:, 3], self.trans[m], V[2])
        return hit, out


def draw_voxels(v, level, S, V, R, size_scale=None, gain=None):
    """`v`: structured voxels of one level."""
    cell = level['cellMm']
    p = (v['cell'] + .5) * cell + level['origin'] - S.ctr
    Q = p @ V.T
    sz = cell * (size_scale if size_scale is not None else level['sizeScale']) / S.dia * R
    idx = raster.splat((Q[:, 0] / S.dia + .5) * R, (.5 - Q[:, 1] / S.dia) * R, Q[:, 2], sz, R, R)
    alb = textures.to_linear(v['rgb'] / 255)
    c = shade(alb, unit(v['n'] / 127.), v['ao'] / 255., v['trans'] / 255., V[2]) * (gain if gain is not None else level['gain'])
    out = np.zeros((R, R, 3), np.float32)
    hit = idx >= 0
    out[hit] = c[idx[hit]]
    return hit, out


# ---------------------------------------------------------------- voxels


def morton(c, bits=7):
    k = np.zeros(len(c), np.int64)
    for b in range(bits):
        for a in range(3):
            k |= ((c[:, a].astype(np.int64) >> b) & 1) << (3 * b + a)
    return k


SOFTEN = .7


def soften(acc):
    """Colour, light and facing of leaf cells, drawn towards the mean of the leaf cells round them.

    A cell is drawn at about a pixel, so full contrast between neighbours reads as salt and pepper and
    crawls when the view moves. Wood keeps its marks.
    """
    leaf = (acc[..., 8:9] < .5 * acc[..., 3:4])
    part = acc * leaf
    wt = np.maximum(gaussian_filter(part[..., 3], .8), 1e-12)[..., None]
    near = np.stack([gaussian_filter(part[..., k], .8) for k in range(acc.shape[3])], -1) / wt
    own = acc[..., 3:4]
    return np.where(leaf & (own > 0), acc * (1 - SOFTEN) + near * own * SOFTEN, acc)


def bake_voxels(S, F, origin, B, radius, trunk_r, log):
    s = S.s
    leaf = np.c_[S.color, S.trans].astype(np.float32)
    vis = (S.A[..., 3:] ** 1.5 + .02)
    A = np.concatenate([np.where((S.meta[S.M, 4] == 1)[:, None, None], s.N, S.A[..., :3]), S.A[..., 3:], vis], 2).astype(np.float32)
    ref = [(view(*v), *S.draw(view(*v), 1400)) for v in VIEWS]
    area = np.array([h.mean() for _, h, _ in ref])
    lum = np.array([float((c[h] @ LUM).mean()) for _, h, c in ref])
    out, rows, report = [], [], []
    off = 0
    for n in LEVELS:
        cell, R = B / n, 1024
        # a trunk thinner than the voxel would come out dashed, and the crown would float
        thin = trunk_r and trunk_r < .75 * cell
        thick = radius > (.5 * trunk_r if thin else .75 * cell)
        g = (s.P - origin) / B
        acc = np.zeros((n, n, n, 10), np.float32)
        any_, wood, big = (np.zeros((3, n, n, n), np.float32) for _ in range(3))
        for ax, (a, b) in enumerate(((1, 2), (0, 2), (0, 1))):
            hit = np.zeros((n, R, R), np.uint8)
            raster.voxel_rays(g[..., a] * R, g[..., b] * R, g[..., ax] * n, s.UV, S.M, A, S.tx, S.meta, n, R, ax, hit, acc, leaf, thick)
            raster.count_hits(hit, n, R, ax, any_, wood, big)
            del hit
        c, w = any_.mean(0), wood.mean(0)
        # a wall facing one axis fills only that axis, so a nearly full face also counts as solid, and the
        # skin of a trunk wider than the voxel needs less
        solid = (w >= .35) | (wood.max(0) >= .75) | (big.max(0) >= .35)
        if thin:
            for k in range(int(np.ceil(.45 * F.height / cell))):
                layer = big[..., k].mean(0)
                solid[(*np.unravel_index(layer.argmax(), layer.shape), k)] |= layer.max() > 0
        c = np.where(solid, 1, c)
        cells = np.argwhere(c > 0)
        cells = cells[np.argsort(morton(cells), kind='stable')]
        prob = c[tuple(cells.T)].astype(np.float64)
        centre = (cells + .5) * cell + origin
        want = (centre * prob[:, None]).sum(0) / prob.sum()

        def fit(keep):
            p = centre[keep] - S.ctr
            pr = [p @ V.T for V, _, _ in ref]
            Rv = 1400
            mark = np.zeros((Rv, Rv), np.int32)
            st = [0]

            def cover(k):
                r = []
                for q in pr:
                    st[0] += 1
                    r.append(raster.splat_area((q[:, 0] / S.dia + .5) * Rv, (.5 - q[:, 1] / S.dia) * Rv,
                                               cell * k / S.dia * Rv, Rv, Rv, mark, st[0]) / Rv ** 2)
                return np.array(r)

            lo, hi = .2, 4.
            for _ in range(13):
                k = (lo * hi) ** .5
                lo, hi = (k, hi) if cover(k).mean() < area.mean() else (lo, k)
            k = (lo * hi) ** .5
            return k, cover(k) / area - 1

        best = None
        for seed in range(1 if n > 32 else 6 if n == 32 else 40):
            keep = raster.pivotal(prob, seed)
            if not keep.any():
                keep[np.argmax(prob)] = True
            k, e = fit(keep)
            score = np.sqrt((e ** 2).mean()) + 2 * np.linalg.norm(centre[keep].mean(0) - want) / B
            if best is None or score < best[0]:
                best = (score, keep, k, e)
        _, keep, scale, err = best
        sel = cells[keep]
        a = soften(acc)[tuple(sel.T)]
        wt = np.maximum(a[:, 3:4], 1e-9)
        p = centre[keep]
        share = a[:, 8:9] / wt
        crown = F.normal(p)
        # what is left of the surface normals, then the crown where they cancel
        nrm = unit(a[:, 4:7] / wt + crown * np.where(share > .5, .15, .35))
        v = np.zeros(len(sel), VOXEL)
        v['cell'] = sel
        v['ao'] = np.round(np.clip(a[:, 7] / wt[:, 0], 0, 1) * 255)
        v['n'] = np.round(nrm * 127)
        v['trans'] = np.round(np.clip(a[:, 9] / wt[:, 0], 0, 1) * 255)
        v['rgb'] = np.round(textures.to_srgb(a[:, :3] / wt) * 255)
        v['flex'] = np.round(F.wind(p) * 255)
        v = v[np.random.default_rng(n).permutation(len(v))]
        lv = dict(res=n, cellMm=cell, count=len(v), byteOffset=off, sizeScale=float(scale), gain=1., origin=origin)
        lv['gain'] = 1.
        ours = np.array([float((im[h] @ LUM).mean()) for h, im in (draw_voxels(v, lv, S, V, 1400) for V, _, _ in ref)])
        lv['gain'] = float(lum.mean() / ours.mean())
        le = ours * lv['gain'] / lum - 1
        off += v.nbytes
        out.append(v)
        rows.append(lv)
        e = err.reshape(3, 4).mean(1) * 100
        report.append(dict(res=n, count=len(v), occupied=int(len(cells)), sizeScale=round(float(scale), 3), gain=round(lv['gain'], 3),
                           areaErrorPct=dict(mean=round(float(err.mean() * 100), 2), pitch0=round(float(e[0]), 1),
                                             pitch20=round(float(e[1]), 1), pitch54=round(float(e[2]), 1),
                                             worstView=round(float(err[np.abs(err).argmax()] * 100), 1)),
                           lumErrorPct=dict(mean=round(float(le.mean() * 100), 2),
                                            worstView=round(float(le[np.abs(le).argmax()] * 100), 1))))
        log(f'voxels {n}: {len(v)} kept of {len(cells)}, size {scale:.3f}, gain {lv["gain"]:.3f}, '
            f'area worst {report[-1]["areaErrorPct"]["worstView"]}%')
    return out, rows, report


def contact_sheet(S, vox, levels, height, path):
    """Mesh left, voxels right, at the plant heights where each level takes over."""
    bg = np.array([.62, .72, .85], np.float32)
    rows = []
    for px, n in ((192, 128), (96, 64), (48, 32), (24, 16), (12, 8)):
        i = LEVELS.index(n)
        # as fine as the level is meant for: at most 1.5 px per cell
        ss = 6
        side = int(np.ceil(S.dia / height * px))
        R = side * ss
        cells = []
        for yaw, pitch in ((.3, .12), (1.87, .6)):
            V = view(yaw, pitch)
            for hit, im in (S.draw(V, R), draw_voxels(vox[i], levels[i], S, V, R)):
                im = np.where(hit[..., None], im * 1.25, bg).reshape(side, ss, side, ss, 3).mean((1, 3))
                cells.append(textures.to_srgb(im))
        row = np.concatenate(cells, 1)
        z = max(1, round(192 * 2 / px))
        rows.append(Image.fromarray(np.round(row * 255).astype(np.uint8)).resize((row.shape[1] * z, row.shape[0] * z), 0))
    W = max(r.width for r in rows)
    im = Image.new('RGB', (W, sum(r.height for r in rows)), (205, 221, 236))
    y = 0
    for r in rows:
        im.paste(r, (0, y))
        y += r.height
    im.save(path)


# ---------------------------------------------------------------- mesh files


def radius_code(s, r, wood):
    """Wood radius per corner as the engine reads it: 19 steps per doubling from 0.2 mm, -127 for unknown."""
    out = np.full((len(s), 3), -127)
    if wood.any():
        W = weld(s.P[wood], max(np.ptp(s.P.reshape(-1, 3), 0).max(), 1) * 2e-6)
        n = np.bincount(W.ravel())
        mean = np.bincount(W.ravel(), np.repeat(r[wood], 3)) / np.maximum(n, 1)
        v = mean[W]
        out[wood] = np.where(v > .05, np.clip(np.round(19 * np.log2(np.maximum(v, 1e-3) / .2)), 0, 253) - 126, -127)
    return out


def vertices(s, F, rnd, wood, lo, hi, r):
    P = np.clip((s.P - lo) / np.maximum(hi - lo, 1e-9), 0, 1)
    v = np.zeros((len(s), 3), VERTEX)
    v['pos'] = np.round(P * 65535)
    # bark sees out past its own surface
    at = s.P + s.N * np.where(wood[:, None, None], F.cell, 0)
    ao, cn = F.ao(at), F.normal(s.P)
    cn = np.where(wood[:, None, None], s.N, cn)
    v['ao'] = np.round(ao * 65535)
    v['n'] = np.round(s.N * 127)
    v['cn'] = np.round(cn * 127)
    # lighting takes the geometric normal of wood, so that slot carries the radius instead
    v['cn'][wood] = 0
    v['cn'][..., 0] = np.where(wood[:, None], radius_code(s, r, wood), v['cn'][..., 0])
    v['flex'] = np.round(F.wind(s.P) * 255)
    v['rnd'] = rnd[:, None]
    v['uv'] = s.UV
    return v, np.concatenate([cn, ao[..., None]], 2)


def index_jobs(verts, pos, jobs, tmp):
    """Runs simplify.mjs. jobs: (indices, target, error). Returns [(old vertex numbers, indices)]."""
    f = lambda *a: os.path.join(tmp, '_'.join(map(str, a))).replace('\\', '/')
    pos.astype('<f4').tofile(f('pos'))
    spec = []
    for i, (idx, target, error) in enumerate(jobs):
        idx.astype('<u4').tofile(f('in', i))
        spec.append({'in': f('in', i), 'out': f('out', i), 'remap': f('map', i), 'target': int(target), 'error': error})
    json.dump(dict(positions=f('pos'), jobs=spec), open(f('job.json'), 'w'))
    subprocess.run(['node', os.path.join(HERE, 'simplify.mjs'), f('job.json')], check=True, cwd=HERE)
    return [(np.fromfile(j['remap'], '<u4'), np.fromfile(j['out'], '<u4')) for j in spec]


def write_mesh(path, lod, verts, parts, nmat):
    """parts: [(material, old vertex numbers, indices)]; one group per material."""
    V, I, groups, base, start = [], [], [], 0, 0
    for m in range(nmat):
        n = 0
        for mat, old, idx in parts:
            if mat != m or not len(idx):
                continue
            V.append(verts[old])
            I.append(idx + base)
            base += len(old)
            n += len(idx)
        if n:
            groups.append(dict(material=m, indexStart=start, indexCount=n))
        start += n
    V, I = np.concatenate(V), np.concatenate(I).astype('<u4')
    with open(path, 'wb') as f:
        f.write(V.tobytes())
        f.write(I.tobytes())
    return dict(lod=lod, file=os.path.basename(path), vertexCount=len(V), indexCount=len(I), groups=groups), V, I


# ---------------------------------------------------------------- one plant


def rule_of(src, name):
    for rx, r in (src.get('materials') or {}).items():
        if re.search(rx, name, re.I):
            return r
    return {}


def bake(src, packs, report_dir):
    t0 = time.time()
    key = src['key']
    log = lambda m: print(f'[{key}] {time.time() - t0:6.1f}s {m}', flush=True)
    folder = os.path.dirname(src['path'])
    raw = READERS[src['reader']](src['path'], [folder] + src.get('textures', []))
    rep = dict(key=key, id=pack_id(key), sourceTriangles=len(raw['P']))
    log(f'read {len(raw["P"])} triangles')

    # materials: source names -> merged pack materials
    mats, lut = [], []
    for m in raw['mats']:
        r = rule_of(src, m['name'])
        role = r.get('role') or ('wood' if WOOD.search(m['name']) else 'flower' if FLOWER.search(m['name']) else 'leaf')
        spec = dict(role=role, texture=m['texture'], tint=[x * r.get('gain', 1.) for x in r.get('tint', [1, 1, 1])],
                    alpha=r.get('alpha', role != 'wood'), plume=r.get('plume', False), flat=m['color'],
                    roughness=r.get('roughness', ROLE[role]['roughness']), translucency=r.get('translucency', ROLE[role]['translucency']))
        if r.get('drop'):
            lut.append(-1)
            continue
        if spec not in mats:
            mats.append(spec)
        lut.append(mats.index(spec))
    s = Soup(raw['P'], raw['N'], raw['UV'], np.array(lut)[raw['M']])
    s = s.take(s.M >= 0)

    # axes, unit, ground
    if src.get('up', 'Z') == 'Y':
        for a in ('P', 'N'):
            v = getattr(s, a)
            setattr(s, a, np.stack([v[..., 0], -v[..., 2], v[..., 1]], -1))
    s.P = s.P * src['mmPerUnit']
    s.P[..., 2] -= src.get('groundZ', 0)
    is_wood = lambda M: np.array([m['role'] == 'wood' for m in mats])[M]
    size = float(np.ptp(s.P.reshape(-1, 3), 0).max())
    s, gone = clean(s, size)
    s = clip_ground(s)
    s, _ = clean(s, size)
    if src.get('heightMm'):
        s.P *= src['heightMm'] / s.P[..., 2].max()
        size = float(np.ptp(s.P.reshape(-1, 3), 0).max())
    height = float(s.P[..., 2].max())
    low = s.take(is_wood(s.M)) if is_wood(s.M).any() else s
    q = low.P.reshape(-1, 3)
    q = q[q[:, 2] < max(q[:, 2].min() + .015 * height, .02 * height)]
    base = (np.quantile(q[:, :2], .03, axis=0) + np.quantile(q[:, :2], .97, axis=0)) / 2
    s.P[..., :2] -= base
    base_r = float(np.quantile(np.linalg.norm(q[:, :2] - base, axis=1), .9))
    wood = is_wood(s.M)
    log(f'cleaned: {gone}, {len(s)} triangles, height {height:.0f} mm, base radius {base_r:.0f} mm')

    # wood: winding, normals, radius; leaves: normals
    parts, bad = [], 0
    radius = []
    for flag in (True, False):
        x = s.take(wood == flag)
        if not len(x):
            continue
        comp = components(weld(x.P, size * 2e-6))
        b, flipped = fix_normals(x, comp, np.full(len(x), flag))
        bad += b
        if flag:
            rt, med = wood_radius(x, comp)
            thin = src.get('thin')
            if thin:
                k = med[comp] < thin['radiusMm']
                for m in np.unique(x.M[k]):
                    mats.append(dict(mats[m], tint=thin['tint']))
                    x.M[k & (x.M == m)] = len(mats) - 1
            rep['endsTapered'] = taper_ends(x, base_r, height)
            rep['woodTubes'] = int(comp.max() + 1)
            rep['woodRadiusMm'] = [round(float(v), 1) for v in np.quantile(med, (0, .25, .5, .75, 1))]
            rep['woodFlipped'] = flipped
        parts.append(x)
    rep['normalsRepaired'] = bad
    s = Soup.join(parts)
    if src['kind'] == 'tree':
        # twig cards, and wood as thin as twigs
        card = np.array([m['role'] != 'wood' and m['translucency'] <= 0 for m in mats])[s.M]
        green = np.array([m['role'] != 'wood' and m['translucency'] > 0 for m in mats])[s.M]
        slim = np.zeros(len(s), bool)
        bark = is_wood(s.M)
        if bark.any():
            x = s.take(bark)
            c = components(weld(x.P, size * 2e-6))
            slim[bark] = wood_radius(x, c)[1][c] < .12 * base_r
        stray = stray_twigs(s, card | slim, green, src.get('strayMm', .06 * height))
        rep['strayTwigs'] = int(stray.sum())
        s = s.take(~stray)

    # textures
    tex_of, strips, level0 = {}, [], []
    tmp = tempfile.mkdtemp(prefix='vegbake_')
    final = os.path.join(packs, pack_id(key))
    work = final + '.tmp'
    shutil.rmtree(work, ignore_errors=True)
    os.makedirs(work)
    for m in mats:
        k = (m['texture'], m['alpha'], m['plume'])
        if m['texture'] and k not in tex_of:
            # the coverage of a bare twig is its true share of the pixel, so it fades instead of breaking up
            twig = m['role'] != 'wood' and m['translucency'] <= 0
            lv, has = textures.prepare(m['texture'], m['alpha'], keep=not twig, plume=m['plume'])
            tex_of[k] = len(strips)
            name = f'tex{len(strips)}.webp'
            strips.append(dict(file=name, **textures.write_strip(lv, has, os.path.join(work, name)), hasAlpha=bool(has)))
            level0.append(lv[0])
    meta, flat, off = [], [], 0
    color = np.zeros((len(mats), 3), np.float32)
    for i, m in enumerate(mats):
        j = tex_of.get((m['texture'], m['alpha'], m['plume']), -1) if m['texture'] else -1
        px = level0[j] if j >= 0 else np.ones((2, 2, 4), np.float32)
        color[i] = np.array(m['tint']) * (1 if j >= 0 else textures.to_linear(m['flat']))
        meta.append((off, px.shape[1], px.shape[0], int(j >= 0 and strips[j]['hasAlpha']), int(m['role'] == 'wood')))
        flat.append(px.reshape(-1, 4))
        off += px.shape[0] * px.shape[1]
        m['index'] = j
    meta, tx = np.array(meta, np.int64), np.concatenate(flat).astype(np.float32)
    trans = np.array([m['translucency'] for m in mats], np.float32)

    # foliage cards
    n0 = len(s)
    alpha = [level0[m['index']][..., 3] if meta[i, 3] else None for i, m in enumerate(mats)]
    s, trim = trim_cards(s, alpha, src.get('trimLimit', 9000))
    cut = trim['cut']
    for i, m in enumerate(mats):
        if m['role'] != 'wood' and (s.M == i).any():
            m['leafMm'] = round(leaf_width(s.take(s.M == i), alpha[i]), 2)
    height = float(s.P[..., 2].max())
    # cutting interpolates normals, and opposite ones cancel
    f, L = unit(face_cross(s.P)), np.linalg.norm(s.N, axis=2, keepdims=True)
    s.N = np.where(L < .2, f[:, None], s.N / np.maximum(L, 1e-9))
    if trim['before']:
        rep['foliageAreaKept'] = round(trim['after'] / trim['before'], 3)
    rep['cardsTrimmed'] = trim['cards']
    rep['triangles'] = len(s)
    log(f'cards: {trim["cards"]} trimmed, {n0} -> {len(s)} triangles, card area kept {rep.get("foliageAreaKept")}')

    # ordering by material keeps the groups together
    s = s.take(np.argsort(s.M, kind='stable'))
    wood = meta[s.M, 4] == 1
    comp = np.zeros(len(s), np.int64)
    r_tri = np.zeros(len(s))
    r_med = np.zeros(len(s))
    nc = 0
    for m in range(len(mats)):
        k = s.M == m
        if not k.any():
            continue
        c = components(weld(s.P[k], size * 2e-6))
        comp[k] = c + nc
        nc += c.max() + 1
        if meta[m, 4]:
            r, med = wood_radius(s.take(k), c)
            r_tri[k], r_med[k] = np.minimum(r, 4 * med[c]), med[c]
    rnd = np.random.default_rng(3).integers(0, 256, nc)[comp]
    xy = np.linalg.norm(s.P[..., :2], axis=2)
    crown_r = float(np.quantile(xy, .995))
    low = wood & (s.P[..., 2].mean(1) < .2 * height)
    trunk_r = float(np.clip(np.quantile(r_tri[low], .9) if low.any() else base_r, .4 * base_r, base_r))
    F = Fields(s, np.where(meta[:, 4] == 1, 0, 1), tx, meta, height, src['kind'], r_tri, trunk_r, crown_r)
    lo, hi = s.P.min((0, 1)), s.P.max((0, 1))
    lo[2] = 0
    v, A = vertices(s, F, rnd, wood, lo, hi, np.where(r_med > 0, r_tri, 0))
    log(f'fields done: trunk radius {trunk_r:.0f} mm, open reference {F.ref:.2f}')

    # index: vertices shared inside a material
    verts, jobs, tags = [], [], []
    idx_of = {}
    nv = 0
    for m in range(len(mats)):
        k = np.where(s.M == m)[0]
        if not len(k):
            continue
        u, inv = np.unique(v[k].reshape(-1).view('V24'), return_inverse=True)
        verts.append(u.view(VERTEX))
        idx_of[m] = (inv.reshape(-1, 3) + nv, k)
        nv += len(u)
    verts = np.concatenate(verts)
    pos = verts['pos'] / 65535. * (hi - lo) + lo
    opt = src.get('mesh1', {})
    wood_total = int(wood.sum())
    goal = opt.get('wood', .17) * wood_total
    drop_r = opt.get('dropRadiusMm', 0)
    kept_wood = int((wood & (r_med >= drop_r)).sum())
    for m, (idx, k) in idx_of.items():
        per = 0 if meta[m, 4] else len(k) / len(np.unique(comp[k]))
        # cards cut to an outline carry slivers: merge what stays within a few mm
        jobs.append((idx.ravel(), len(k) * 1.5 if per > 10 and m in cut else 10 ** 9, .0003))
        tags.append((0, m))
        if meta[m, 4]:
            # limbs keep their round section; what the eye does not resolve pays for it
            keep = r_med[k] >= drop_r
            limb = keep & (r_med[k] > .1 * trunk_r)
            fine = keep & ~limb
            # twigs lose their texture seams, which would otherwise stop the simplifier
            _, first, inv = np.unique(verts['pos'][idx[fine]].reshape(-1, 3), axis=0, return_index=True, return_inverse=True)
            twig = idx[fine].ravel()[first][inv.ravel()]
            share = min(1., goal / max(kept_wood, 1))
            n = int(limb.sum())
            jobs.append((idx[limb].ravel(), max(n * opt.get('limbs', .35), min(n, 600)) * 3, opt.get('limbError', .002)))
            tags.append((1, m))
            n = int(fine.sum())
            # small wood is already cheap
            target = n * 3 if wood_total < 3000 else max(n * share, 60) * 3
            jobs.append((twig, target, opt.get('error', .02)))
        else:
            target = len(k) * 3 * (opt.get('strips', .4) * (.6 if m in cut else 1) if per > 10 else 1)
            jobs.append((idx.ravel(), target if per > 10 else 10 ** 9, opt.get('stripError', .003)))
        tags.append((1, m))
    res = index_jobs(verts, pos, jobs, tmp)
    meshes = []
    drawn = []
    for lod in (0, 1):
        pr = [(m, *r) for (l, m), r in zip(tags, res) if l == lod]
        info, V, I = write_mesh(os.path.join(work, f'mesh{lod}.bin'), lod, verts, pr, len(mats))
        meshes.append(info)
        drawn.append((V, I))
    tri = [m['indexCount'] // 3 for m in meshes]
    w1 = sum(g['indexCount'] // 3 for g in meshes[1]['groups'] if meta[g['material'], 4])
    rep.update(mesh0Triangles=tri[0], mesh1Triangles=tri[1], woodTriangles=[wood_total, w1])
    log(f'meshes: {tri[0]} and {tri[1]} triangles, wood {wood_total} -> {w1}')

    # voxels
    B = float((hi - lo).max()) * 1.0005
    origin = np.array([(lo[0] + hi[0] - B) / 2, (lo[1] + hi[1] - B) / 2, 0.])
    ctr = (lo + hi) / 2
    dia = float(np.linalg.norm(hi - lo)) * 1.12
    S = Scene(s, A, trans, color, tx, meta, ctr, dia)
    vox, levels, rep['levels'] = bake_voxels(S, F, origin, B, r_tri, trunk_r if src['kind'] == 'tree' else 0, log)
    with open(os.path.join(work, 'voxels.bin'), 'wb') as f:
        for x in vox:
            f.write(x.tobytes())

    # both files as the engine reads them, against the source surface
    scenes = []
    for (V, I), info in zip(drawn, meshes):
        M1 = np.concatenate([np.full(g['indexCount'] // 3, g['material']) for g in info['groups']])
        c1 = V[I].reshape(-1, 3)
        S1 = Scene(Soup(c1['pos'] / 65535. * (hi - lo) + lo, unit(c1['n'] / 127.), c1['uv'].astype(float), M1),
                   np.concatenate([c1['cn'] / 127., c1['ao'][..., None] / 65535.], 2), trans, color, tx, meta, ctr, dia)
        scenes.append(S1)
        d = []
        for yp in VIEWS[:8:2]:
            (h0, i0), (h1, i1) = S.draw(view(*yp), 1400), S1.draw(view(*yp), 1400)
            d.append((h1.mean() / h0.mean() - 1, (i1[h1] @ LUM).mean() / (i0[h0] @ LUM).mean() - 1))
        d = np.array(d) * 100
        rep[f'mesh{info["lod"]}AreaErrorPct'], rep[f'mesh{info["lod"]}LumErrorPct'] = (round(float(x), 2) for x in d.mean(0))

    man = dict(version=1, id=pack_id(key), kind=src['kind'], heightMm=round(height, 1),
               boundsMm=dict(min=[round(float(x), 3) for x in lo], max=[round(float(x), 3) for x in hi]),
               voxelOriginMm=[round(float(x), 3) for x in origin], textures=strips,
               materials=[dict(role=m['role'], texture=m['index'], color=[round(float(x), 4) for x in color[i]], alphaCutoff=.5,
                               roughness=m['roughness'], translucency=m['translucency'],
                               **({'leafMm': m['leafMm']} if 'leafMm' in m else {})) for i, m in enumerate(mats)],
               woodRadius=True,
               meshes=meshes,
               voxels=dict(file='voxels.bin', levels=[{k: (round(x, 5) if isinstance(x, float) else x) for k, x in lv.items()
                                                       if k != 'origin'} for lv in levels]),
               baseRadiusMm=round(base_r, 1), crownRadiusMm=round(crown_r, 1))
    json.dump(man, open(os.path.join(work, 'manifest.json'), 'w'), indent=1)
    if report_dir:
        contact_sheet(S, vox, levels, height, os.path.join(report_dir, key + '.png'))
        big = []
        for sc in scenes:
            for yaw in (.3, 1.87):
                hit, im = sc.draw(view(yaw, .12), 2800)
                im = np.where(hit[..., None], im * 1.25, .55).reshape(700, 4, 700, 4, 3).mean((1, 3))
                big.append(textures.to_srgb(im))
        Image.fromarray(np.round(np.concatenate(big, 1) * 255).astype(np.uint8)).save(os.path.join(report_dir, key + '_mesh.png'))
    rep['bytes'] = {f: os.path.getsize(os.path.join(work, f)) for f in sorted(os.listdir(work))}
    old = final + '.old'
    shutil.rmtree(old, ignore_errors=True)
    if os.path.isdir(final):
        move(final, old)
    move(work, final)
    shutil.rmtree(old, ignore_errors=True)
    shutil.rmtree(tmp, ignore_errors=True)
    rep['seconds'] = round(time.time() - t0, 1)
    log('done')
    return rep


def move(src, dst):
    """os.replace, tried for a few seconds: Windows refuses while a dev server reads the file."""
    for i in range(21):
        try:
            return os.replace(src, dst)
        except PermissionError:
            if i == 20:
                raise
            time.sleep(.25)


def write_index(packs, sources):
    """packs.json and names.json from the packs that exist, in source order."""
    rows, names = [], {}
    for src in sources:
        f = os.path.join(packs, pack_id(src['key']), 'manifest.json')
        if not os.path.exists(f):
            continue
        m = json.load(open(f))
        rows.append(dict(id=m['id'], kind=m['kind'], heightMm=m['heightMm']))
        names[m['id']] = {k: src[k] for k in ('name', 'group', 'order') if k in src}
    for name, data in (('packs.json', rows), ('names.json', names)):
        p = os.path.join(packs, name)
        json.dump(data, open(p + '.tmp', 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
        move(p + '.tmp', p)


def _job(a):
    import numba
    numba.set_num_threads(min(4, numba.get_num_threads()))
    return bake(*a)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('keys', nargs='*')
    ap.add_argument('--out', default=PACKS)
    ap.add_argument('--sources', default=os.path.join(PACKS, 'sources.json'))
    ap.add_argument('--report', default=None, help='folder for report.json and contact sheets (outside the repo)')
    ap.add_argument('--jobs', type=int, default=1)
    ap.add_argument('--index', action='store_true', help='only rewrite packs.json and names.json')
    a = ap.parse_args()
    sources = json.load(open(a.sources, encoding='utf-8'))
    if a.report:
        os.makedirs(a.report, exist_ok=True)
    todo = [] if a.index else [s for s in sources if not a.keys or s['key'] in a.keys]
    t0, fail = time.time(), []
    with ProcessPoolExecutor(a.jobs) as ex:
        fs = {ex.submit(_job, (s, a.out, a.report)): s['key'] for s in todo}
        for i, f in enumerate(as_completed(fs), 1):
            try:
                rep = f.result()
            except Exception as e:
                fail.append(fs[f])
                print(f'[{fs[f]}] FAILED: {e!r}', flush=True)
                if a.jobs == 1:
                    import traceback
                    traceback.print_exception(e)
                rep = None
            if rep and a.report:
                p = os.path.join(a.report, 'report.json')
                old = json.load(open(p)) if os.path.exists(p) else {}
                old[rep['key']] = rep
                json.dump(old, open(p, 'w'), indent=1)
            write_index(a.out, sources)
            print(f'{i}/{len(todo)} ({100 * i // len(todo)}%) after {time.time() - t0:.0f}s: {fs[f]}', flush=True)
    write_index(a.out, sources)
    if fail:
        sys.exit('failed: ' + ', '.join(fail))


if __name__ == '__main__':
    main()
