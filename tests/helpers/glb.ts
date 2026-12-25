/**
 * Files for the importer's tests, built in memory.
 */

/**
 * A GLB of one square per material, each on its own height; `images` are its
 * images, as bytes or as text. `edit` may change the corners of a square (12
 * numbers, metres) before they are written.
 */
export const makeGlb = (materials: Record<string, unknown>[], images: (string | Uint8Array)[] = [], edit?: (corners: number[], square: number) => void): ArrayBuffer => {
  const chunks: Uint8Array[] = [];
  const views: object[] = [];
  let at = 0;
  const add = (data: ArrayBufferView): number => {
    const b = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const padded = new Uint8Array(Math.ceil(b.length / 4) * 4).fill(0x20);
    padded.set(b);
    chunks.push(padded);
    views.push({ buffer: 0, byteOffset: at, byteLength: b.length });
    at += padded.length;
    return views.length - 1;
  };
  const uv = add(new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]));
  const index = add(new Uint16Array([0, 1, 2, 0, 2, 3]));
  const accessors: object[] = [
    { bufferView: uv, componentType: 5126, count: 4, type: 'VEC2' },
    { bufferView: index, componentType: 5123, count: 6, type: 'SCALAR' },
  ];
  const meshes = materials.map((_, i) => {
    const z = i * 0.5;
    const corners = [0, 0, z, 1, 0, z, 1, 1, z, 0, 1, z];
    edit?.(corners, i);
    accessors.push({ bufferView: add(new Float32Array(corners)), componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, z], max: [1, 1, z] });
    return { primitives: [{ attributes: { POSITION: accessors.length - 1, TEXCOORD_0: 0 }, indices: 1, material: i }] };
  });
  const gltfImages = images.map((t) => ({ bufferView: add(typeof t === 'string' ? new TextEncoder().encode(t) : t), mimeType: 'image/png' }));
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: meshes.map((_, i) => i) }],
    nodes: meshes.map((_, i) => ({ mesh: i })),
    meshes,
    materials,
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: at }],
    ...(images.length ? { images: gltfImages, textures: images.map((_, i) => ({ source: i })) } : {}),
  };
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jb = new Uint8Array(Math.ceil(text.length / 4) * 4).fill(0x20);
  jb.set(text);
  const out = new Uint8Array(28 + jb.length + at);
  const dv = new DataView(out.buffer);
  const header = [0x46546c67, 2, out.length, jb.length, 0x4e4f534a];
  header.forEach((v, i) => dv.setUint32(i * 4, v, true));
  out.set(jb, 20);
  dv.setUint32(20 + jb.length, at, true);
  dv.setUint32(24 + jb.length, 0x004e4942, true);
  let o = 28 + jb.length;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out.buffer;
};
