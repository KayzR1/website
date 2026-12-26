'use strict';
// What the server accepts as a note image: a plain JPEG or PNG with no metadata (no EXIF/GPS, no text chunks),
// at most MAX_BYTES and MAX_SIDE pixels. The admin page re-encodes every picture in the browser, which strips
// metadata; this checks that what arrives really is that, and nothing else (no SVG, GIF, WebP, scripts).
// The same note-image pattern lives in scripts/markdown.mjs; tests keep the two in step.

const MAX_BYTES = 900000; // GitHub's contents API returns files up to 1 MB inline
const MAX_SIDE = 4096;
const MAX_PER_NOTE = 20;
const NOTE = '[a-z0-9]+(?:-[a-z0-9]+)*';
const NAME_RE = /^[a-f0-9]{16}\.(?:jpg|png)$/;
const IMG = new RegExp(`!\\[([^\\]]*)\\]\\(\\/(notes|projects)\\/img\\/(${NOTE})\\/([a-f0-9]{16}\\.(?:jpg|png))\\)`, 'g');
class ImageError extends Error {}

function jpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) throw new ImageError('Not a JPEG.');
  let i = 2, size = null, scans = 0;
  while (i < b.length) {
    if (b[i] !== 0xff) throw new ImageError('Damaged JPEG.');
    while (b[i] === 0xff) i++; // fill bytes
    const m = b[i++];
    if (m === 0xd9) { if (!scans || i !== b.length) throw new ImageError('Damaged JPEG.'); return size; } // EOI must be the very end
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) continue;
    if (i + 2 > b.length) throw new ImageError('Damaged JPEG.');
    const len = b.readUInt16BE(i);
    if (len < 2 || i + len > b.length) throw new ImageError('Damaged JPEG.');
    const seg = b.subarray(i + 2, i + len);
    if ((m >= 0xc0 && m <= 0xcf) && ![0xc4, 0xc8, 0xcc].includes(m)) { if (len < 8) throw new ImageError('Damaged JPEG.'); size = { height: seg.readUInt16BE(1), width: seg.readUInt16BE(3) }; }
    else if (m === 0xe0) { if (seg.subarray(0, 5).toString('latin1') !== 'JFIF\0') throw new ImageError('This JPEG has extra data (JFXX thumbnail).'); }
    else if (m === 0xe2 || m === 0xee) { /* colour profile / Adobe flag: no location or camera data */ }
    else if (!(m === 0xdb || m === 0xc4 || m === 0xdd || m === 0xda || (m >= 0xc0 && m <= 0xcf))) throw new ImageError('This JPEG carries metadata (EXIF, comments or similar). Add it through the admin page, which removes it.');
    i += len;
    if (m === 0xda) { // entropy-coded data until the next real marker
      scans++;
      while (i < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const n = b[i + 1];
        if (n === 0x00 || (n >= 0xd0 && n <= 0xd7)) { i += 2; continue; }
        if (n === 0xff) { i++; continue; }
        break;
      }
    }
  }
  throw new ImageError('Damaged JPEG.');
}

const PNG_OK = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs']);
function png(b) {
  if (!b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) throw new ImageError('Not a PNG.');
  let i = 8, size = null, first = true;
  while (i + 12 <= b.length) {
    const len = b.readUInt32BE(i), type = b.toString('latin1', i + 4, i + 8);
    if (len > b.length || i + 12 + len > b.length) throw new ImageError('Damaged PNG.');
    if (first && type !== 'IHDR') throw new ImageError('Damaged PNG.');
    if (!PNG_OK.has(type)) throw new ImageError(`This PNG carries extra data (${/^[A-Za-z]{4}$/.test(type) ? type : 'unknown'}), such as text, EXIF or animation. Add it through the admin page, which removes it.`);
    if (type === 'IHDR') { if (len !== 13) throw new ImageError('Damaged PNG.'); size = { width: b.readUInt32BE(i + 8), height: b.readUInt32BE(i + 12) }; }
    first = false; i += 12 + len;
    if (type === 'IEND') { if (i !== b.length) throw new ImageError('Damaged PNG.'); return size; }
  }
  throw new ImageError('Damaged PNG.');
}

// -> { ext: 'jpg' | 'png', type, width, height }, or throws ImageError
function inspect(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 64) throw new ImageError('That is not an image.');
  if (buf.length > MAX_BYTES) throw new ImageError(`That image is too big (max ${Math.round(MAX_BYTES / 1000)} KB). The admin page shrinks pictures for you.`);
  const isJpeg = buf[0] === 0xff, isPng = buf[0] === 0x89;
  if (!isJpeg && !isPng) throw new ImageError('Only JPEG and PNG pictures are accepted (no SVG, GIF or WebP).');
  const size = isJpeg ? jpeg(buf) : png(buf);
  if (!size || !size.width || !size.height) throw new ImageError('Damaged image.');
  if (size.width > MAX_SIDE || size.height > MAX_SIDE) throw new ImageError(`That image is too large (max ${MAX_SIDE} pixels on a side).`);
  return { ext: isJpeg ? 'jpg' : 'png', type: isJpeg ? 'image/jpeg' : 'image/png', ...size };
}

// every picture a page's text points at (not in code), as { space, note, name }: same rules as scripts/markdown.mjs imageRefs
function scan(md) {
  const text = []; let code = false;
  for (const line of String(md).replace(/\r\n/g, '\n').split('\n')) { // same fence rules as the renderer
    if (code) { if (/^ {0,3}```\s*$/.test(line)) code = false; continue; }
    if (/^ {0,3}```\s*([A-Za-z0-9_+#.-]*)[^`]*$/.test(line)) { code = true; continue; }
    text.push(line);
  }
  return [...text.join('\n').replace(/`[^`]+`/g, ' ').matchAll(IMG)].map((m) => ({ space: m[2], note: m[3], name: m[4] }));
}
// space is 'notes' or 'projects': a picture belongs to one page of one of them
const mine = (r, slug, space) => r.note === slug && r.space === space;
const refs = (md, slug, space) => [...new Set(scan(md).filter((r) => mine(r, slug, space)).map((r) => r.name))];
const foreign = (md, slug, space) => scan(md).filter((r) => !mine(r, slug, space)).length;
module.exports = { MAX_BYTES, MAX_SIDE, MAX_PER_NOTE, NAME_RE, ImageError, inspect, refs, foreign };
