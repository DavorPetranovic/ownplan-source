/**
 * What the bytes of an image file say: whether they may be stored as they are.
 * The 3D view draws the pixels of a stored image as numbers, without looking
 * at a colour profile, a gamma tag or a turned-camera note in the file, so a
 * colour image that carries one has to go through the encoder.
 */

const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47];
/** Where the parts of a PNG begin. */
const PNG_PARTS = 8;
const starts = (b: Uint8Array, with_: readonly number[]): boolean => with_.every((v, i) => b[i] === v);
const textAt = (b: Uint8Array, at: number, n: number): string => String.fromCharCode(...b.subarray(at, at + n));

/** The type of image bytes a project may hold; null for any other. */
export const imageMime = (b: Uint8Array): 'image/jpeg' | 'image/png' | null => (starts(b, JPEG) ? 'image/jpeg' : starts(b, PNG) ? 'image/png' : null);

/** Parts of a PNG that change its colours or its place when a browser shows it. */
const PNG_TAGS = ['gAMA', 'cHRM', 'iCCP', 'cICP', 'eXIf'];

/** Whether a JPEG or PNG shows exactly its pixels: no colour profile or gamma, no camera orientation. False when the file does not read. */
export const isPlainImage = (b: Uint8Array): boolean => {
  const mime = imageMime(b);
  if (!mime) return false;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (mime === 'image/png') {
    for (let at = PNG_PARTS; at + 12 <= b.length; at += 12 + v.getUint32(at)) {
      const type = textAt(b, at + 4, 4);
      if (type === 'IDAT') return true;
      if (PNG_TAGS.includes(type)) return false;
    }
    return false;
  }
  for (let at = 2; at + 4 <= b.length && b[at] === 0xff; at += 2 + v.getUint16(at + 2)) {
    const marker = b[at + 1];
    if (marker === 0xda) return true;
    const said = textAt(b, at + 4, 11);
    if ((marker === 0xe1 && said.startsWith('Exif')) || (marker === 0xe2 && said === 'ICC_PROFILE')) return false;
    // Four inks instead of red, green and blue.
    if (marker >= 0xc0 && marker <= 0xc2 && b[at + 9] === 4) return false;
  }
  return false;
};
