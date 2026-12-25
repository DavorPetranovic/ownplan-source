"""Mesh readers for the bake: OBJ, and ASCII FBX 7.x with baked transforms.

Both return triangle soup in file units and file axes:
  P (T,3,3) positions, N (T,3,3) normals (0 where missing), UV (T,3,2),
  M (T,) material index, mats [{name, texture path or None, color}].
Texture paths are resolved by base name, ignoring case.
"""
import os
import re

import numpy as np


def _find(dirs, name):
    if not name:
        return None
    base = os.path.basename(name.replace('\\', '/')).lower()
    for d in dirs:
        if not os.path.isdir(d):
            continue
        for f in os.listdir(d):
            if f.lower() == base:
                return os.path.join(d, f)
    return None


def _fan(first, sizes):
    """Triangle corner slots for polygons stored as consecutive corner runs."""
    n = np.maximum(sizes - 2, 0)
    poly = np.repeat(np.arange(len(sizes)), n)
    k = np.arange(n.sum()) - np.repeat(np.cumsum(n) - n, n)
    f = first[poly]
    return poly, np.stack([f, f + k + 1, f + k + 2], 1)


def read_obj(path, tex_dirs):
    V, T, VN, names, corners, sizes, mat = [], [], [], [], [], [], []
    cur = 0
    for line in open(path, errors='replace'):
        c = line[:2]
        if c == 'v ':
            V.append(line.split()[1:4])
        elif c == 'vt':
            T.append(line.split()[1:3])
        elif c == 'vn':
            VN.append(line.split()[1:4])
        elif c == 'us':
            n = line.split()[1]
            if n not in names:
                names.append(n)
            cur = names.index(n)
        elif c == 'f ':
            s = line.split()[1:]
            corners.extend(s)
            sizes.append(len(s))
            mat.append(cur)
    V, T, VN = (np.array(a, float) if a else np.zeros((1, k)) for a, k in ((V, 3), (T, 2), (VN, 3)))
    idx = np.zeros((len(corners), 3), np.int64)
    for i, c in enumerate(corners):
        p = c.split('/')
        idx[i, 0] = int(p[0])
        if len(p) > 1 and p[1]:
            idx[i, 1] = int(p[1])
        if len(p) > 2 and p[2]:
            idx[i, 2] = int(p[2])
    out = []
    for k, arr in enumerate((V, T, VN)):
        i = idx[:, k]
        v = arr[np.clip(np.where(i < 0, i + len(arr), i - 1), 0, len(arr) - 1)]
        v[i == 0] = 0
        out.append(v)
    sizes = np.array(sizes)
    poly, tri = _fan(np.cumsum(sizes) - sizes, sizes)
    tex, kd, m = {}, {}, None
    mtl = os.path.splitext(path)[0] + '.mtl'
    for line in open(mtl, errors='replace') if os.path.exists(mtl) else []:
        s = line.split()
        if len(s) < 2:
            continue
        if s[0] == 'newmtl':
            m = s[1]
        elif s[0] == 'map_Kd':
            tex[m] = line.split(None, 1)[1].strip()
        elif s[0] == 'Kd':
            kd[m] = [float(x) for x in s[1:4]]
    mats = [dict(name=n, texture=_find(tex_dirs, tex.get(n)), color=kd.get(n, [.5] * 3)) for n in names or ['default']]
    return dict(P=out[0][tri], N=out[2][tri], UV=out[1][tri], M=np.array(mat)[poly], mats=mats)


def _parse_fbx(path):
    """Node tree of (name, props, children); number arrays arrive as an 'a' child."""
    root = ('root', [], [])
    stack = [root]
    arr = None
    for line in open(path, encoding='utf8', errors='replace'):
        s = line.strip()
        if not s or s[0] == ';':
            continue
        if arr is not None:
            if s == '}':
                stack[-1][2].append(('a', np.array(''.join(arr).split(','), dtype='f8'), []))
                arr = None
                stack.pop()
            else:
                arr.append(s)
            continue
        if s == '}':
            stack.pop()
            continue
        k, _, v = s.partition(':')
        v = v.strip()
        if k == 'a':
            arr = [v]
            continue
        op = v.endswith('{')
        if op:
            v = v[:-1].strip()
        props = [p[1:-1] if p[:1] == '"' else p for p in (x.strip() for x in re.findall(r'"[^"]*"|[^,]+', v)) if p]
        node = (k, props, [])
        stack[-1][2].append(node)
        if op:
            stack.append(node)
    return root


def _kid(n, k):
    return next((c for c in n[2] if c[0] == k), None)


def _arr(n, k):
    c = _kid(n, k)
    return c[2][0][1] if c and c[2] else np.zeros(0)


def _layer(geo, name, data, index):
    layer = _kid(geo, name)
    if not layer:
        return None, None, ''
    by = _kid(layer, 'MappingInformationType')[1][0]
    ref = _kid(layer, 'ReferenceInformationType')[1][0]
    return _arr(layer, data), _arr(layer, index).astype(int) if ref == 'IndexToDirect' else None, by


def read_fbx(path, tex_dirs):
    root = _parse_fbx(path)
    geo, mats, texs, order = {}, {}, {}, []
    for o in _kid(root, 'Objects')[2]:
        i = o[1][0]
        if o[0] == 'Geometry':
            geo[i] = o
        elif o[0] == 'Model':
            for p in _kid(o, 'Properties70')[2]:
                if p[1][0].startswith(('Lcl', 'Geometric', 'PreRot')):
                    raise ValueError('FBX model with its own transform is not supported: ' + path)
        elif o[0] == 'Material':
            P = {p[1][0]: p[1] for p in _kid(o, 'Properties70')[2]}
            col = [float(x) for x in P['DiffuseColor'][-3:]] if 'DiffuseColor' in P else [.5] * 3
            mats[i] = dict(name=o[1][1].split('::')[-1], texture=None, color=col)
            order.append(i)
        elif o[0] == 'Texture':
            texs[i] = _kid(o, 'FileName')[1][0]
    by_model, geo_of = {}, {}
    for c in _kid(root, 'Connections')[2]:
        a, b = c[1][1:3]
        if a in texs and b in mats:
            mats[b]['texture'] = _find(tex_dirs, texs[a])
        elif a in mats:
            by_model.setdefault(b, []).append(a)
        elif a in geo:
            geo_of[b] = a
    P, N, UV, M = [], [], [], []
    for model, gid in geo_of.items():
        g = geo[gid]
        v = _arr(g, 'Vertices').reshape(-1, 3)
        pvi = _arr(g, 'PolygonVertexIndex').astype(int)
        if not len(pvi):
            continue
        loops = np.where(pvi < 0, -pvi - 1, pvi)
        end = np.where(pvi < 0)[0]
        first = np.concatenate([[0], end[:-1] + 1])
        sizes = end - first + 1
        d, ix, by = _layer(g, 'LayerElementNormal', 'Normals', 'NormalsIndex')
        if d is None:
            n = np.zeros((len(loops), 3))
        else:
            n = d.reshape(-1, 3)
            n = n if ix is None else n[ix]
            n = n[loops] if by.startswith('ByVert') else n
        d, ix, by = _layer(g, 'LayerElementUV', 'UV', 'UVIndex')
        uv = np.zeros((len(loops), 2)) if d is None else d.reshape(-1, 2)
        uv = uv if ix is None else uv[ix]
        uv = uv[loops] if by.startswith('ByVert') else uv
        d, _, _ = _layer(g, 'LayerElementMaterial', 'Materials', 'Materials')
        mi = np.zeros(1, int) if d is None or not len(d) else d.astype(int)
        mi = np.full(len(sizes), mi[0]) if len(mi) != len(sizes) else mi
        lut = np.array([order.index(x) for x in by_model.get(model, order[:1])])
        poly, tri = _fan(first, sizes)
        P.append(v[loops][tri])
        N.append(n[tri])
        UV.append(uv[tri])
        M.append(lut[np.clip(mi, 0, len(lut) - 1)][poly])
    return dict(P=np.concatenate(P), N=np.concatenate(N), UV=np.concatenate(UV), M=np.concatenate(M),
                mats=[mats[i] for i in order])


READERS = {'obj': read_obj, 'fbx-ascii': read_fbx}
