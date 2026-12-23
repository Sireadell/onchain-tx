// Reads the header segments of a JPEG file: picture size, EXIF, XMP and the
// quantization tables. Nothing here decodes the picture itself.

const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const SOF_NAME = { 0xc0: 'baseline', 0xc1: 'extended sequential', 0xc2: 'progressive' };

// The example luminance table in Annex K of the JPEG standard, in file (zigzag) order.
const STANDARD_LUMA = [
  16, 11, 12, 14, 12, 10, 16, 14, 13, 14, 18, 17, 16, 19, 24, 40,
  26, 24, 22, 22, 24, 49, 35, 37, 29, 40, 58, 51, 61, 60, 57, 51,
  56, 55, 64, 72, 92, 78, 64, 68, 87, 69, 55, 56, 80, 109, 81, 87,
  95, 98, 103, 104, 103, 62, 77, 113, 121, 112, 100, 120, 92, 101, 103, 99,
];

function scaledStandard(quality) {
  const scale = quality < 50 ? Math.floor(5000 / quality) : 200 - quality * 2;
  return STANDARD_LUMA.map((v) => Math.min(255, Math.max(1, Math.floor((v * scale + 50) / 100))));
}

// The quality setting whose table is exactly this one, or null for a custom table.
export function standardQuality(values) {
  for (let q = 1; q <= 100; q += 1) {
    if (scaledStandard(q).every((v, i) => v === values[i])) return q;
  }
  return null;
}

const EXIF_TAGS = { 0x010f: 'Make', 0x0110: 'Model', 0x0131: 'Software', 0x0132: 'DateTime', 0x013b: 'Artist', 0x8298: 'Copyright' };

function exifFields(tiff) {
  const order = tiff.toString('latin1', 0, 2);
  if (order !== 'II' && order !== 'MM') return {};
  const le = order === 'II';
  const u16 = (o) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  const out = {};
  try {
    const start = u32(4);
    const count = u16(start);
    for (let i = 0; i < count; i += 1) {
      const at = start + 2 + i * 12;
      const name = EXIF_TAGS[u16(at)];
      if (!name || u16(at + 2) !== 2) continue;
      const length = u32(at + 4);
      const from = length <= 4 ? at + 8 : u32(at + 8);
      const value = tiff.toString('latin1', from, from + Math.min(length, 120)).replace(/[^\x20-\x7e]/g, '').trim();
      if (value) out[name] = value;
    }
  } catch {
    // A damaged block keeps whatever was read before the damage.
  }
  return out;
}

// Returns null when the bytes are not a JPEG.
export function readJpegFacts(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const facts = {
    width: null, height: null, encoding: null, components: null,
    jfif: false, exif: false, exif_fields: {}, xmp: false, icc: false, photoshop: false, comment: null, tables: [],
  };
  let at = 2;
  while (at + 4 <= buf.length) {
    if (buf[at] !== 0xff) break;
    const marker = buf[at + 1];
    if (marker === 0xff) { at += 1; continue; }
    if (marker === 0xda || marker === 0xd9) break;
    const length = buf.readUInt16BE(at + 2);
    if (length < 2) break;
    const body = buf.subarray(at + 4, Math.min(at + 2 + length, buf.length));
    if (SOF.has(marker) && body.length >= 6) {
      facts.height = body.readUInt16BE(1);
      facts.width = body.readUInt16BE(3);
      facts.components = body[5];
      facts.encoding = SOF_NAME[marker] ?? 'other';
    } else if (marker === 0xdb) {
      let p = 0;
      while (p < body.length) {
        const wide = body[p] >> 4;
        const id = body[p] & 15;
        const size = wide ? 128 : 64;
        if (p + 1 + size > body.length) break;
        const values = Array.from({ length: 64 }, (_, i) => (wide ? body.readUInt16BE(p + 1 + i * 2) : body[p + 1 + i]));
        facts.tables.push({ id, bits: wide ? 16 : 8, values });
        p += 1 + size;
      }
    } else if (marker === 0xe0 && body.toString('latin1', 0, 4) === 'JFIF') {
      facts.jfif = true;
    } else if (marker === 0xe1 && body.toString('latin1', 0, 4) === 'Exif') {
      facts.exif = true;
      facts.exif_fields = exifFields(body.subarray(6));
    } else if (marker === 0xe1 && body.toString('latin1', 0, 28).startsWith('http://ns.adobe.com/xap/')) {
      facts.xmp = true;
    } else if (marker === 0xe2 && body.toString('latin1', 0, 11) === 'ICC_PROFILE') {
      facts.icc = true;
    } else if (marker === 0xed) {
      facts.photoshop = true;
    } else if (marker === 0xfe) {
      facts.comment = body.toString('latin1', 0, 120).replace(/[^\x20-\x7e]/g, '').trim() || null;
    }
    at += 2 + length;
  }
  const luma = facts.tables.find((t) => t.id === 0);
  facts.quality = luma ? standardQuality(luma.values) : null;
  return facts;
}

// The same facts as plain sentences.
export function describeJpeg(facts) {
  const out = [];
  if (facts.width) out.push(`Dimensions: ${facts.width} x ${facts.height} pixels (${facts.encoding} JPEG, ${facts.components} colour component${facts.components === 1 ? '' : 's'}).`);
  const fields = Object.entries(facts.exif_fields).map(([k, v]) => `${k} "${v}"`);
  out.push(facts.exif ? `EXIF: present${fields.length ? `, ${fields.join(', ')}` : ', with no camera, software or date field'}.` : 'EXIF: none.');
  out.push(facts.xmp ? 'XMP: present.' : 'XMP: none.');
  if (facts.tables.length) {
    const rows = facts.tables.map((t) => `table ${t.id} (${t.bits}-bit) starts ${t.values.slice(0, 8).join(', ')}`);
    out.push(`Quantization tables: ${facts.tables.length}; ${rows.join('; ')}. ${facts.quality ? `Table 0 is exactly the standard JPEG table at quality ${facts.quality}.` : 'Table 0 does not match the standard JPEG table at any quality from 1 to 100, so the encoder used its own.'}`);
  } else {
    out.push('Quantization tables: none found in the header.');
  }
  const other = [facts.jfif && 'JFIF header', facts.icc && 'ICC colour profile', facts.photoshop && 'Photoshop/IPTC block', facts.comment && `comment "${facts.comment}"`].filter(Boolean);
  if (other.length) out.push(`Also in the header: ${other.join(', ')}.`);
  return out.join(' ');
}
