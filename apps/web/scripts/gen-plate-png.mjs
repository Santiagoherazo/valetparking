// Genera apps/web/dist/test-plate.png con la placa sintetica usada por el
// e2e de OCR en chromium headless.
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const crcTable = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
};
const pngGray = (width, height, px) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  const raw = Buffer.alloc(height * (width + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (width + 1)] = 0;
    Buffer.from(px.buffer, px.byteOffset + y * width, width).copy(raw, y * (width + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', new Uint8Array()),
  ]);
};

const FONT = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  '1': ['01100', '00100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['11110', '00001', '00001', '01110', '10000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
};

const scale = 20;
const pad = 40;
const h = 7 * scale + pad * 2;
const w = 6 * 6 * scale + 5 * 2 * scale + pad * 2;
const px = new Uint8Array(w * h).fill(255);
'ABC123'.split('').forEach((ch, ci) => {
  const glyph = FONT[ch];
  const ox = pad + ci * (6 * scale + 2 * scale);
  glyph.forEach((row, r) => {
    for (let s = 0; s < scale; s += 1) {
      for (let c = 0; c < 5; c += 1) {
        if (row[c] === '1') {
          const y = pad + r * scale + s;
          for (let g = 0; g < scale; g += 1) px[y * w + ox + c * scale + g] = 0;
        }
      }
    }
  });
});

writeFileSync(`${process.cwd()}/dist/test-plate.png`, pngGray(w, h, px));
console.log('plate.png generada', w, 'x', h);