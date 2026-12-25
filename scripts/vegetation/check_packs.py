"""Reads finished packs back from disk and checks them against the format in engine/types.ts.

  python scripts/vegetation/check_packs.py [id ...] [--packs DIR] [--pictures DIR]

With --pictures it also draws each plant from its files alone (mesh 0, mesh 1, a close crop of mesh 0).
"""
import argparse
import json
import os
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bake import LEVELS, PACKS, VERTEX, VOXEL, Scene, Soup, unit, view  # noqa: E402
import textures  # noqa: E402


def check(folder, pictures):
    m = json.load(open(os.path.join(folder, 'manifest.json')))
    bad = []
    want = lambda ok, what: ok or bad.append(what)
    want(m['id'] == os.path.basename(folder), 'id is not the folder name')
    lo, hi = np.array(m['boundsMm']['min']), np.array(m['boundsMm']['max'])
    want(abs(lo[2]) < 1e-6 and abs(hi[2] - m['heightMm']) < 1, 'ground or height')
    want((lo[:2] < 0).all() and (hi[:2] > 0).all(), 'origin outside the plant')
    tex = []
    # alpha of bare twigs is a plain mean: they fade with distance
    fades = {a['texture'] for a in m['materials'] if a['role'] != 'wood' and a['translucency'] <= 0}
    for j, t in enumerate(m['textures']):
        im = np.asarray(Image.open(os.path.join(folder, t['file'])).convert('RGBA'), np.float32) / 255
        want(im.shape[:2] == (t['height'], t['width']), t['file'] + ' size')
        want(sum(x['height'] for x in t['levels']) == t['height'], t['file'] + ' strip height')
        w, h = t['levels'][0]['width'], t['levels'][0]['height']
        for x in t['levels']:
            want((x['width'], x['height']) == (w, h), t['file'] + ' level size')
            w, h = max(1, w // 2), max(1, h // 2)
        want(w == h == 1 and max(t['levels'][0].values()) <= 1024, t['file'] + ' chain')
        if t['hasAlpha'] and j not in fades:
            y, cov = 0, []
            for x in t['levels']:
                cov.append(float((im[y:y + x['height'], :x['width'], 3] >= .5).mean()))
                y += x['height']
            want(all(abs(c / cov[0] - 1) < .2 for c, x in zip(cov, t['levels']) if min(x.values()) >= 16), t['file'] + ' coverage')
        n = t['levels'][0]
        tex.append(np.dstack([textures.to_linear(im[:n['height'], :n['width'], :3]), im[:n['height'], :n['width'], 3]]))
    meta, flat, off = [], [], 0
    for mat in m['materials']:
        i = mat['texture']
        want(-1 <= i < len(tex) and mat['role'] in ('wood', 'leaf', 'flower'), 'material')
        px = tex[i] if i >= 0 else np.ones((2, 2, 4), np.float32)
        meta.append((off, px.shape[1], px.shape[0], int(i >= 0 and m['textures'][i]['hasAlpha']), int(mat['role'] == 'wood')))
        flat.append(px.reshape(-1, 4))
        off += px.shape[0] * px.shape[1]
    scenes, info = [], []
    for x in m['meshes']:
        raw = open(os.path.join(folder, x['file']), 'rb').read()
        nb = x['vertexCount'] * VERTEX.itemsize
        want(len(raw) == nb + 4 * x['indexCount'], x['file'] + ' size')
        V, I = np.frombuffer(raw[:nb], VERTEX), np.frombuffer(raw[nb:], '<u4')
        want(I.max() < len(V) and len(np.unique(I)) == len(V), x['file'] + ' indices')
        want(sum(g['indexCount'] for g in x['groups']) == len(I), x['file'] + ' groups')
        want(all(b['indexStart'] == a['indexStart'] + a['indexCount'] for a, b in zip(x['groups'], x['groups'][1:])), x['file'] + ' group order')
        bark = np.zeros(len(V), bool)
        for g in x['groups']:
            if m['materials'][g['material']]['role'] == 'wood':
                bark[I[g['indexStart']:g['indexStart'] + g['indexCount']]] = True
        for n, k in (('n', slice(None)), ('cn', ~bark if m.get('woodRadius') else slice(None))):
            L = np.linalg.norm(V[n][k] / 127., axis=1)
            want((np.abs(L - 1) < .05).all(), f"{x['file']} {n} not unit")
        want(np.isfinite(V['uv']).all(), x['file'] + ' uv')
        P = V['pos'] / 65535. * (hi - lo) + lo
        want(V['flex'][P[:, 2] < 1e-3 * m['heightMm']].max(initial=0) <= 2, x['file'] + ' moves at the ground')
        info.append(len(I) // 3)
        c = V[I].reshape(-1, 3)
        M = np.concatenate([np.full(g['indexCount'] // 3, g['material']) for g in x['groups']])
        ctr = (lo + hi) / 2
        scenes.append(Scene(Soup(P[I].reshape(-1, 3, 3), unit(c['n'] / 127.), c['uv'].astype(float), M),
                            np.concatenate([c['cn'] / 127., c['ao'][..., None] / 65535.], 2),
                            np.array([a['translucency'] for a in m['materials']], np.float32),
                            np.array([a['color'] for a in m['materials']], np.float32),
                            np.concatenate(flat), np.array(meta, np.int64), ctr, float(np.linalg.norm(hi - lo)) * 1.05))
    raw = open(os.path.join(folder, m['voxels']['file']), 'rb').read()
    off = 0
    origin = np.array(m['voxelOriginMm'])
    for lv, n in zip(m['voxels']['levels'], LEVELS):
        want(lv['res'] == n and lv['byteOffset'] == off and lv['count'] > 0, f'voxel level {n}')
        v = np.frombuffer(raw, VOXEL, lv['count'], off)
        off += v.nbytes
        want(v['cell'].max() < n, f'voxel level {n} cells')
        want(len(np.unique(v['cell'], axis=0)) == len(v), f'voxel level {n} repeats a cell')
        want((np.abs(np.linalg.norm(v['n'] / 127., axis=1) - 1) < .05).all(), f'voxel level {n} normals')
        c = (v['cell'] + .5) * lv['cellMm'] + origin
        want((c.min(0) > lo - lv['cellMm']).all() and (c.max(0) < hi + lv['cellMm']).all(), f'voxel level {n} outside the plant')
    want(off == len(raw) and len(m['voxels']['levels']) == len(LEVELS), 'voxels.bin size')
    if pictures:
        os.makedirs(pictures, exist_ok=True)
        V, out = view(.3, .1), []
        for s in (*scenes, None):
            R, box = 3600, None
            if s is None:
                s = scenes[0]
                crop = Scene(s.s, s.A, s.trans, s.color, s.tx, s.meta, np.array([0, 0, m['heightMm'] * .6]), s.dia / 5)
                s = crop
            hit, im = s.draw(V, R)
            im = np.where(hit[..., None], im * 1.1, .6).reshape(900, 4, 900, 4, 3).mean((1, 3))
            out.append(textures.to_srgb(im))
        Image.fromarray(np.round(np.concatenate(out, 1) * 255).astype(np.uint8)).save(os.path.join(pictures, 'pack_' + m['id'] + '.png'))
    return m, info, bad


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('ids', nargs='*')
    ap.add_argument('--packs', default=PACKS)
    ap.add_argument('--pictures')
    a = ap.parse_args()
    ids = a.ids or [p['id'] for p in json.load(open(os.path.join(a.packs, 'packs.json')))]
    wrong = 0
    for i, x in enumerate(ids, 1):
        m, tri, bad = check(os.path.join(a.packs, x), a.pictures)
        wrong += bool(bad)
        print(f'{i}/{len(ids)} {x} {m["kind"]:6s} {m["heightMm"]:8.0f} mm  mesh {tri}  {"; ".join(bad) or "ok"}', flush=True)
    sys.exit(1 if wrong else 0)


if __name__ == '__main__':
    main()
