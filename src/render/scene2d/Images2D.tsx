/**
 * Draws image references (embedded raster underlays — aerial photos, scanned
 * plans) as placed textured planes beneath the model and the DXF line work, so
 * the user can trace over them. The clip boundary IS the geometry: the plane
 * is triangulated from the clip region (outer ring minus holes; the full image
 * rectangle when un-cropped) with UVs mapped from local coords, so cropping
 * literally cuts the picture.
 *
 * Like the DXF underlay, images never claim pointer events: the hover pick
 * finds them (behind everything else), and the selection highlight of a picked
 * image is drawn by UnderlayHighlight2D, as for every underlay.
 */

import { useMemo, useState, useEffect } from 'react';
import * as THREE from 'three';
import { type Reference, type ReferenceClip } from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';
import { embeddedImageUrl } from '@state/imageReference';
import { UNDERLAY_BLEND } from './underlayFills'; // opaque list, still blended: drawn under PDF underlays and the model
import { useUnderlayPlacement } from './underlayPlacement';

const Z = -0.82; // behind the DXF underlay (-0.8); above the marquee back-plane (-1)
const DEG2RAD = Math.PI / 180;
const DEFAULT_IMAGE_OPACITY = 0.9;

/**
 * Triangulate the visible region of the image (clip rings, or the full pixel
 * rectangle) and map UVs from local coords — local [0..w]×[0..h] ↔ uv [0..1]².
 */
const buildImageGeometry = (
  width: number,
  height: number,
  clip: ReferenceClip | null,
): THREE.BufferGeometry => {
  const outer: Vec2[] =
    clip && clip.outer.length >= 3
      ? clip.outer
      : [
          [0, 0],
          [width, 0],
          [width, height],
          [0, height],
        ];
  const shape = new THREE.Shape(outer.map(([x, y]) => new THREE.Vector2(x, y)));
  for (const hole of clip?.holes ?? []) {
    if (hole.length >= 3) shape.holes.push(new THREE.Path(hole.map(([x, y]) => new THREE.Vector2(x, y))));
  }
  const geom = new THREE.ShapeGeometry(shape);
  // ShapeGeometry writes raw vertex coords into `uv`; normalise to the image's
  // pixel span so the texture lands 1:1 on the local frame.
  const uv = geom.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) / width, uv.getY(i) / height);
  }
  uv.needsUpdate = true;
  return geom;
};

/** Load an embedded image payload as a THREE texture (null until decoded). */
const useEmbeddedTexture = (url: string): THREE.Texture | null => {
  const [texture, setTexture] = useState<THREE.Texture | null>(null);
  useEffect(() => {
    let disposed = false;
    const tex = new THREE.TextureLoader().load(url, () => {
      // State flip after decode re-renders the demand-frameloop canvas.
      if (!disposed) setTexture(tex);
    });
    tex.colorSpace = THREE.SRGBColorSpace;
    return () => {
      disposed = true;
      tex.dispose();
      setTexture(null);
    };
  }, [url]);
  return texture;
};

/**
 * One image reference as a placed underlay. `dim` fades it while a group /
 * terrain context is open (matching the DXF underlay's rule). `z` /
 * `renderOrder` are overridable so a traced Space's images can sit behind the
 * trace wireframe (TraceReference2D) instead of at the active-Space depth.
 */
export const ImageUnderlay = ({
  reference,
  dim = false,
  z = Z,
  renderOrder = -3,
  opacity: baseOpacity,
}: {
  reference: Reference;
  dim?: boolean;
  z?: number;
  renderOrder?: number;
  /** Undimmed opacity; absent = the reference's own (0.9 default). */
  opacity?: number;
}) => {
  const image = reference.image;
  // A running Move / Rotate of this underlay previews here (render time only).
  const p = useUnderlayPlacement(reference);

  const url = useMemo(() => (image ? embeddedImageUrl(image) : null), [image]);
  const texture = useEmbeddedTexture(url ?? '');

  const clip: ReferenceClip | null = reference.clip ?? null;
  const geometry = useMemo(
    () => (image ? buildImageGeometry(image.width, image.height, clip) : null),
    [image, clip],
  );
  useEffect(() => () => geometry?.dispose(), [geometry]);

  if (!image || !texture || !geometry) return null;

  const opacity = dim ? 0.18 : baseOpacity ?? reference.opacity ?? DEFAULT_IMAGE_OPACITY;

  return (
    <group position={[p.x, p.y, z]} rotation={[0, 0, p.rotation * DEG2RAD]} scale={[p.scale, p.scale, 1]}>
      <mesh geometry={geometry} renderOrder={renderOrder} frustumCulled={false}>
        <meshBasicMaterial
          map={texture}
          {...UNDERLAY_BLEND}
          opacity={opacity}
          toneMapped={false}
          side={THREE.DoubleSide}
        />
      </mesh>
    </group>
  );
};
