"""Texture preparation: alpha, colour dilation, power-of-two size, coverage-keeping mips."""
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import distance_transform_edt, gaussian_filter

CUTOFF = 0.5


def to_linear(c):
    c = np.asarray(c, np.float32)
    return np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4).astype(np.float32)


def to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= .0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - .055).astype(np.float32)


def _pot(n, limit):
    """Nearest power of two, rounding up once more than a fifth of the detail would go."""
    p = 1 << int(np.floor(np.log2(n)))
    return int(min(limit, p if n <= p * 1.2 else p * 2))


def _dilate(rgb, a):
    """Colour under transparent texels comes from the nearest solid texel; edge texels blend to it."""
    solid = a >= .9
    if solid.mean() < .002:
        solid = a >= CUTOFF
    if not solid.any():
        return rgb
    idx = distance_transform_edt(~solid, return_distances=False, return_indices=True)
    near = rgb[idx[0], idx[1]]
    k = np.clip((a - CUTOFF) / (1 - CUTOFF), 0, 1)[..., None]
    return near * (1 - k) + rgb * k


def _resize(img, w, h):
    return np.stack([np.asarray(Image.fromarray(img[..., c]).resize((w, h), Image.LANCZOS)) for c in range(img.shape[2])], -1)


def _keep_coverage(a, want):
    """Scale alpha so the share of texels over the cutoff matches level 0."""
    if want <= 0:
        return a
    s = np.sort(a.ravel())[::-1]
    k = int(round(want * len(s)))
    k = min(max(k, 1), len(s))
    # halfway between the last texel that must pass and the first that must not
    t = (s[k - 1] + (s[k] if k < len(s) else 0)) / 2 if k < len(s) else s[-1]
    return np.clip(a * (CUTOFF + .004) / max(t, 1e-4), 0, 1)


PLUME_SCALE = 4


def _plume(rgb, a):
    """A coarse seed head drawn finer: the body a little slimmer, with hairs growing up and out of its edge."""
    k = PLUME_SCALE
    h, w = a.shape
    big = np.clip(_resize(np.dstack([rgb, a]), w * k, h * k), 0, 1)
    soft = gaussian_filter(big[..., 3], k * .8)
    deep = distance_transform_edt(soft >= .5)
    body = deep > 2.2 * k
    gy, gx = np.gradient(gaussian_filter(deep, k))
    ss = 3
    im = Image.new('L', (w * k * ss, h * k * ss))
    pen = ImageDraw.Draw(im)
    rng = np.random.default_rng(5)
    y, x = np.where((deep > 1.6 * k) & (deep < 3.6 * k))
    for i in rng.choice(len(y), min(len(y), h * 7), replace=False):
        p = np.array([x[i], y[i]], float) + .5
        out = -np.array([gx[y[i], x[i]], gy[y[i], x[i]]])
        d = out / max(np.linalg.norm(out), 1e-6) * .8 + np.array([0, -1.]) + rng.normal(0, .25, 2)
        d /= np.linalg.norm(d)
        L = rng.uniform(3, 8) * k
        bend = np.array([-d[1], d[0]]) * rng.normal(0, .12) * L
        pts = [tuple((p + d * L * t + bend * t * t) * ss) for t in (0, .35, .7, 1)]
        pen.line(pts[:3], 255, round(1.5 * ss))
        pen.line(pts[2:], 255, round(.9 * ss))
    hair = np.asarray(im.resize((w * k, h * k), Image.BOX), np.float32) / 255
    # the thin stalk below the head is too slim for a body
    stalk = np.where(big[..., 3] >= .5, 1, 0) * (np.arange(h * k) > .86 * h * k)[:, None]
    alpha = gaussian_filter(np.maximum(np.maximum(body, stalk).astype(np.float32), hair), .7)
    return _dilate(big[..., :3], big[..., 3]), alpha


def prepare(path, use_alpha, limit=1024, keep=True, plume=False):
    """Returns (levels, has_alpha); each level is float32 RGBA, rgb linear.

    `keep` holds the share of texels over the cutoff from level to level; without it alpha is the plain mean.
    """
    im = Image.open(path)
    has = use_alpha and ('A' in im.getbands() or 'transparency' in im.info)
    px = np.asarray(im.convert('RGBA'), np.float32) / 255
    rgb, a = to_linear(px[..., :3]), px[..., 3] if has else np.ones(px.shape[:2], np.float32)
    if has and a.min() >= CUTOFF:
        has, a = False, np.ones_like(a)
    if has:
        rgb = _dilate(rgb, a)
        if plume:
            rgb, a = _plume(rgb, a)
    h, w = a.shape
    W, H = _pot(w, limit), _pot(h, limit)
    if (W, H) != (w, h):
        out = _resize(np.dstack([rgb, a]), W, H)
        rgb, a = np.clip(out[..., :3], 0, 1), np.clip(out[..., 3], 0, 1)
    want = float((a >= CUTOFF).mean())
    levels = [np.dstack([rgb, a])]
    raw = a
    while max(rgb.shape[:2]) > 1:
        h, w = rgb.shape[:2]
        fy, fx = (2 if h > 1 else 1), (2 if w > 1 else 1)
        box = lambda x: x.reshape(h // fy, fy, w // fx, fx, -1).mean((1, 3))
        wt = raw[..., None] + .02
        rgb = box(rgb * wt) / box(wt)
        raw = box(raw)[..., 0]
        levels.append(np.dstack([rgb, _keep_coverage(raw, want) if has and keep else raw]).astype(np.float32))
    return levels, has


def write_strip(levels, has_alpha, path, quality=90):
    """Mip levels stacked top to bottom, left aligned; the rest is mean colour so lossy blocks do not bleed."""
    W = levels[0].shape[1]
    H = sum(x.shape[0] for x in levels)
    mean = to_srgb(levels[-1][0, 0, :3])
    out = np.zeros((H, W, 4), np.float32)
    out[..., :3] = mean
    y = 0
    for x in levels:
        h, w = x.shape[:2]
        out[y:y + h, :w, :3] = to_srgb(x[..., :3])
        out[y:y + h, :w, 3] = x[..., 3]
        y += h
    px = np.round(out * 255).astype(np.uint8)
    im = Image.fromarray(px if has_alpha else px[..., :3])
    im.save(path, 'WEBP', quality=quality, method=6, exact=True, alpha_quality=100)
    return dict(width=W, height=H, levels=[dict(width=x.shape[1], height=x.shape[0]) for x in levels])
