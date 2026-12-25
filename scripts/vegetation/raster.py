"""Numba kernels of the bake: alpha-tested raster, voxel rays, point splats, ray openness.

Textures are one flat float32 RGBA array `tx`; `meta[m]` = offset, width, height, alpha tested, wood.
"""
import numpy as np
from numba import njit, prange


@njit(cache=True, fastmath=False)
def _texel(tx, meta, m, u, v):
    o, w, h = meta[m, 0], meta[m, 1], meta[m, 2]
    x = min(w - 1, int((u - np.floor(u)) * w))
    y = min(h - 1, int((1 - (v - np.floor(v))) * h))
    return o + y * w + x


@njit(cache=True)
def gbuffer(X, Y, Z, UV, M, tx, meta, w, h):
    """Nearest alpha-tested hit at each pixel centre: depth, triangle, barycentrics, texel."""
    z = np.full((h, w), np.float32(1e30), np.float32)
    tri = np.full((h, w), -1, np.int32)
    bar = np.zeros((h, w, 2), np.float32)
    tex = np.zeros((h, w), np.int32)
    for t in range(len(X)):
        x0, x1, x2 = X[t]
        y0, y1, y2 = Y[t]
        D = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
        if D == 0:
            continue
        a = max(0, int(np.ceil(min(x0, x1, x2) - .5)))
        b = min(w - 1, int(np.floor(max(x0, x1, x2) - .5)))
        c = max(0, int(np.ceil(min(y0, y1, y2) - .5)))
        d = min(h - 1, int(np.floor(max(y0, y1, y2) - .5)))
        test = meta[M[t], 3]
        for j in range(c, d + 1):
            for i in range(a, b + 1):
                px = i + .5 - x0
                py = j + .5 - y0
                s = (px * (y2 - y0) - (x2 - x0) * py) / D
                q = ((x1 - x0) * py - px * (y1 - y0)) / D
                if s < 0 or q < 0 or s + q > 1:
                    continue
                zz = Z[t, 0] + s * (Z[t, 1] - Z[t, 0]) + q * (Z[t, 2] - Z[t, 0])
                if zz >= z[j, i]:
                    continue
                u = UV[t, 0, 0] + s * (UV[t, 1, 0] - UV[t, 0, 0]) + q * (UV[t, 2, 0] - UV[t, 0, 0])
                v = UV[t, 0, 1] + s * (UV[t, 1, 1] - UV[t, 0, 1]) + q * (UV[t, 2, 1] - UV[t, 0, 1])
                k = _texel(tx, meta, M[t], u, v)
                if test and tx[k, 3] < .5:
                    continue
                z[j, i] = zz
                tri[j, i] = t
                bar[j, i, 0] = s
                bar[j, i, 1] = q
                tex[j, i] = k
    return z, tri, bar, tex


@njit(cache=True)
def voxel_rays(X, Y, Z, UV, M, A, tx, meta, n, R, ax, hit, acc, leaf, thick):
    """Rays one voxel long along one axis. X, Y in ray pixels (R a side), Z in cells.

    `hit[k, j, i]` gets bit 1 for any surface, 2 for wood, 4 for wood thicker than a voxel. `acc` per voxel: visible colour (3),
    weight, normal (3), occlusion, wood weight, translucency. A = per corner (normal 3, ao, visibility).
    """
    r = R // n
    for t in range(len(X)):
        x0, x1, x2 = X[t]
        y0, y1, y2 = Y[t]
        D = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
        if D == 0:
            continue
        a = max(0, int(np.ceil(min(x0, x1, x2) - .5)))
        b = min(R - 1, int(np.floor(max(x0, x1, x2) - .5)))
        c = max(0, int(np.ceil(min(y0, y1, y2) - .5)))
        d = min(R - 1, int(np.floor(max(y0, y1, y2) - .5)))
        m = M[t]
        test = meta[m, 3]
        wood = meta[m, 4]
        for j in range(c, d + 1):
            for i in range(a, b + 1):
                px = i + .5 - x0
                py = j + .5 - y0
                s = (px * (y2 - y0) - (x2 - x0) * py) / D
                q = ((x1 - x0) * py - px * (y1 - y0)) / D
                if s < 0 or q < 0 or s + q > 1:
                    continue
                zz = Z[t, 0] + s * (Z[t, 1] - Z[t, 0]) + q * (Z[t, 2] - Z[t, 0])
                k = int(np.floor(zz))
                if k < 0 or k >= n:
                    continue
                u = UV[t, 0, 0] + s * (UV[t, 1, 0] - UV[t, 0, 0]) + q * (UV[t, 2, 0] - UV[t, 0, 0])
                v = UV[t, 0, 1] + s * (UV[t, 1, 1] - UV[t, 0, 1]) + q * (UV[t, 2, 1] - UV[t, 0, 1])
                e = _texel(tx, meta, m, u, v)
                if test and tx[e, 3] < .5:
                    continue
                hit[k, j, i] |= (7 if thick[t] else 3) if wood else 1
                vi = i // r
                vj = j // r
                if ax == 0:
                    o = acc[k, vi, vj]
                elif ax == 1:
                    o = acc[vi, k, vj]
                else:
                    o = acc[vi, vj, k]
                p = 1 - s - q
                w = p * A[t, 0, 4] + s * A[t, 1, 4] + q * A[t, 2, 4]
                for g in range(3):
                    o[g] += w * tx[e, g] * leaf[m, g]
                    o[4 + g] += w * (p * A[t, 0, g] + s * A[t, 1, g] + q * A[t, 2, g])
                o[3] += w
                o[7] += w * (p * A[t, 0, 3] + s * A[t, 1, 3] + q * A[t, 2, 3])
                if wood:
                    o[8] += w
                o[9] += w * leaf[m, 3]


@njit(cache=True)
def count_hits(hit, n, R, ax, any_, wood, thick):
    """Share of rays stopped in each voxel, per axis, into any_, wood and thick."""
    r = R // n
    f = 1.0 / (r * r)
    for k in range(n):
        for j in range(R):
            for i in range(R):
                h = hit[k, j, i]
                if h == 0:
                    continue
                vi = i // r
                vj = j // r
                if ax == 0:
                    x, y, z = k, vi, vj
                elif ax == 1:
                    x, y, z = vi, k, vj
                else:
                    x, y, z = vi, vj, k
                any_[ax, x, y, z] += f
                if h & 2:
                    wood[ax, x, y, z] += f
                if h & 4:
                    thick[ax, x, y, z] += f


@njit(cache=True)
def pivotal(c, seed):
    """Keep cells with probability c, neighbours in the list balanced against each other.

    Sequential pivotal sampling: each cell keeps its exact probability, and the number kept in any run
    of the list stays within one of the sum of probabilities, so no clumps and no holes.
    """
    np.random.seed(seed)
    n = len(c)
    keep = np.zeros(n, np.bool_)
    if n == 0:
        return keep
    i, p = 0, c[0]
    for j in range(1, n):
        q = c[j]
        s = p + q
        if q >= 1:
            keep[j] = True
            continue
        if p >= 1:
            keep[i] = True
            i, p = j, q
        elif s < 1:
            if s > 0 and np.random.random() * s < q:
                i = j
            p = s
        else:
            rest = s - 1
            if np.random.random() * (2 - s) < 1 - q:
                keep[i] = True
                i = j
            else:
                keep[j] = True
            p = rest
    if np.random.random() < p:
        keep[i] = True
    return keep


@njit(cache=True)
def splat(x, y, z, size, w, h):
    """Nearest point index per pixel, for screen squares of edge `size`."""
    buf = np.full((h, w), np.float32(1e30), np.float32)
    idx = np.full((h, w), -1, np.int32)
    r = size / 2
    for i in range(len(x)):
        for j in range(max(0, int(np.ceil(y[i] - r - .5))), min(h, int(np.ceil(y[i] + r - .5)))):
            for k in range(max(0, int(np.ceil(x[i] - r - .5))), min(w, int(np.ceil(x[i] + r - .5)))):
                if z[i] < buf[j, k]:
                    buf[j, k] = z[i]
                    idx[j, k] = i
    return idx


@njit(cache=True)
def splat_area(x, y, size, w, h, mark, stamp):
    r = size / 2
    n = 0
    for i in range(len(x)):
        for j in range(max(0, int(np.ceil(y[i] - r - .5))), min(h, int(np.ceil(y[i] + r - .5)))):
            for k in range(max(0, int(np.ceil(x[i] - r - .5))), min(w, int(np.ceil(x[i] + r - .5)))):
                if mark[j, k] != stamp:
                    mark[j, k] = stamp
                    n += 1
    return n


@njit(cache=True, parallel=True)
def openness(tau, dirs, weight, start):
    """Weighted mean transmittance from each cell centre; `tau` is optical depth per cell length."""
    G = tau.shape[0]
    out = np.zeros((G, G, G), np.float32)
    for x in prange(G):
        for y in range(G):
            for z in range(G):
                s = 0.0
                for d in range(len(dirs)):
                    px = x + dirs[d, 0] * start
                    py = y + dirs[d, 1] * start
                    pz = z + dirs[d, 2] * start
                    o = 0.0
                    while o < 8:
                        i = int(px + .5)
                        j = int(py + .5)
                        k = int(pz + .5)
                        if px < -.5 or py < -.5 or pz < -.5 or i >= G or j >= G or k >= G:
                            break
                        o += tau[i, j, k]
                        px += dirs[d, 0]
                        py += dirs[d, 1]
                        pz += dirs[d, 2]
                    s += weight[d] * np.exp(-o)
                out[x, y, z] = s
    return out


@njit(cache=True)
def uv_touches(UV, mask):
    """For each triangle, whether its UV footprint (one mask cell of margin) meets a set cell."""
    h, w = mask.shape
    out = np.zeros(len(UV), np.bool_)
    for t in range(len(UV)):
        x = UV[t, :, 0] * w
        y = (1 - UV[t, :, 1]) * h
        D = (x[1] - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (y[1] - y[0])
        if abs(D) < 1e-9 or x.max() - x.min() > w * 4 or y.max() - y.min() > h * 4:
            out[t] = True
            continue
        e = np.empty(3)
        for a in range(3):
            b = (a + 1) % 3
            e[a] = abs(x[b] - x[a]) + abs(y[b] - y[a])
        done = False
        for j in range(int(np.floor(y.min() - 1)), int(np.ceil(y.max() + 1))):
            for i in range(int(np.floor(x.min() - 1)), int(np.ceil(x.max() + 1))):
                if not mask[j % h, i % w]:
                    continue
                ok = True
                for a in range(3):
                    b = (a + 1) % 3
                    f = (x[b] - x[a]) * (j + .5 - y[a]) - (y[b] - y[a]) * (i + .5 - x[a])
                    if (f if D > 0 else -f) < -1.5 * e[a]:
                        ok = False
                        break
                if ok:
                    done = True
                    break
            if done:
                break
        out[t] = done
    return out
