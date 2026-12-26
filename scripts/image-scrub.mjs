// Drops everything from a JPEG or PNG that is not the picture itself (EXIF/GPS, comments, text chunks, thumbnails),
// whatever the browser's canvas wrote. The admin page runs every picture through this before uploading, and the server
// (api/_lib/image-format.js) refuses anything that still carries such data.

const JPEG_KEEP = (m, seg) => {
  if (m === 0xdb || m === 0xc4 || m === 0xdd || m === 0xda || (m >= 0xc0 && m <= 0xcf)) return true;
  if (m === 0xe0) return String.fromCharCode(...seg.subarray(0, 5)) === 'JFIF\0';
  if (m === 0xe2) return String.fromCharCode(...seg.subarray(0, 12)) === 'ICC_PROFILE\0'; // colour only
  return m === 0xee; // Adobe colour flag
};
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs']);

export function scrubJpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error('Not a JPEG.');
  const out = [b.subarray(0, 2)]; let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) throw new Error('Damaged JPEG.');
    const start = i; while (b[i] === 0xff) i++;
    const m = b[i++];
    if (m === 0xd9) { out.push(Uint8Array.of(0xff, 0xd9)); break; } // anything after the end is dropped
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { out.push(b.subarray(start, i)); continue; }
    const len = (b[i] << 8) | b[i + 1];
    if (len < 2 || i + len > b.length) throw new Error('Damaged JPEG.');
    const end = i + len;
    if (JPEG_KEEP(m, b.subarray(i + 2, end))) out.push(b.subarray(start, end));
    i = end;
    if (m === 0xda) { // picture data runs to the next real marker
      const from = i;
      while (i < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const n = b[i + 1];
        if (n === 0x00 || (n >= 0xd0 && n <= 0xd7)) { i += 2; continue; }
        if (n === 0xff) { i++; continue; }
        break;
      }
      out.push(b.subarray(from, i));
    }
  }
  return join(out);
}

export function scrubPng(b) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (sig.some((x, k) => b[k] !== x)) throw new Error('Not a PNG.');
  const out = [b.subarray(0, 8)]; let i = 8;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  while (i + 12 <= b.length) {
    const len = dv.getUint32(i), type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
    if (i + 12 + len > b.length) throw new Error('Damaged PNG.');
    if (PNG_KEEP.has(type)) out.push(b.subarray(i, i + 12 + len));
    i += 12 + len;
    if (type === 'IEND') return join(out);
  }
  throw new Error('Damaged PNG.');
}
export const scrub = (b) => (b[0] === 0xff ? scrubJpeg(b) : scrubPng(b));

function join(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
