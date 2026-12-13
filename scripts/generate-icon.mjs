import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const WIDTH = 512;
const HEIGHT = 512;

// CRC32 table & generator
const cTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  cTable[n] = c;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = cTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

// Distance to rounded box
function sdRoundedBox(px, py, bx, by, bw, bh, r) {
  const dx = Math.abs(px - (bx + bw / 2)) - (bw / 2 - r);
  const dy = Math.abs(py - (by + bh / 2)) - (bh / 2 - r);
  return Math.min(Math.max(dx, dy), 0.0) + Math.hypot(Math.max(dx, 0.0), Math.max(dy, 0.0)) - r;
}

// Distance to line segment for 'N' strokes & orbital ring
function sdSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const apx = px - ax;
  const apy = py - ay;
  let h = (apx * abx + apy * aby) / (abx * abx + aby * aby);
  h = Math.min(Math.max(h, 0.0), 1.0);
  return Math.hypot(apx - abx * h, apy - aby * h);
}

function generatePngBuffer() {
  const rawData = Buffer.alloc(WIDTH * HEIGHT * 4);
  
  // Colors (RGBA)
  // Background: #0f172a (15, 23, 42, 255)
  // Border: #06b6d4 (6, 182, 212, 255)
  // Cyan Accent: #38bdf8 (56, 189, 248, 255)
  // White: (255, 255, 255, 255)

  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const idx = (y * WIDTH + x) * 4;
      
      // Normalized coords -1 to 1
      const nx = (x / WIDTH) * 2 - 1;
      const ny = (y / HEIGHT) * 2 - 1;

      // Rounded rect tile: x=32, y=32, w=448, h=448, r=104
      const dBox = sdRoundedBox(x, y, 28, 28, 456, 456, 110);
      
      if (dBox > 1.5) {
        // Outside rounded tile (transparent)
        rawData[idx] = 0;
        rawData[idx + 1] = 0;
        rawData[idx + 2] = 0;
        rawData[idx + 3] = 0;
        continue;
      }

      // Inside tile
      // Base gradient / fill: dark slate #0f172a
      let r = 15;
      let g = 23;
      let b = 42;
      let a = 255;

      // Subtle radial highlight from center
      const distCenter = Math.hypot(nx, ny);
      const highlight = Math.max(0, 1 - distCenter * 0.8);
      r = Math.min(255, Math.round(15 + highlight * 18));
      g = Math.min(255, Math.round(23 + highlight * 32));
      b = Math.min(255, Math.round(42 + highlight * 55));

      // Border antialias (dBox between -1.5 and 1.5)
      if (dBox > -1.5) {
        const t = (1.5 - dBox) / 3.0; // 0 to 1
        // Blend towards cyan border #06b6d4
        r = Math.round(r * (1 - t) + 6 * t);
        g = Math.round(g * (1 - t) + 182 * t);
        b = Math.round(b * (1 - t) + 212 * t);
      }

      // Orbital ring (ellipse around center)
      const ringDist = Math.abs(Math.hypot(nx * 1.1, ny * 0.55) - 0.68);
      if (ringDist < 0.035) {
        const ringAlpha = Math.max(0, 1 - ringDist / 0.035) * 0.45;
        r = Math.round(r * (1 - ringAlpha) + 6 * ringAlpha);
        g = Math.round(g * (1 - ringAlpha) + 182 * ringAlpha);
        b = Math.round(b * (1 - ringAlpha) + 212 * ringAlpha);
      }

      // Stylized Letter 'N'
      // Left vertical stem: x from 175 to 215, y from 140 to 372
      // Right vertical stem: x from 297 to 337, y from 140 to 372
      // Diagonal: from (205, 155) to (307, 357)
      
      const leftStem = x >= 170 && x <= 212 && y >= 140 && y <= 372;
      const rightStem = x >= 300 && x <= 342 && y >= 140 && y <= 372;
      
      // Diagonal bar with thickness
      const dDiag = sdSegment(x, y, 196, 148, 316, 364);
      const isDiag = dDiag <= 22;

      if (leftStem || rightStem || isDiag) {
        // Shape mask AA
        let shapeAlpha = 1.0;
        if (isDiag && dDiag > 18) {
          shapeAlpha = (22 - dDiag) / 4.0;
        }

        // Gradient on N: bright cyan #38bdf8 to vibrant teal #06b6d4
        const ty = (y - 140) / (372 - 140);
        const nr = Math.round(56 * (1 - ty) + 6 * ty);
        const ng = Math.round(189 * (1 - ty) + 182 * ty);
        const nb = Math.round(248 * (1 - ty) + 212 * ty);

        r = Math.round(r * (1 - shapeAlpha) + nr * shapeAlpha);
        g = Math.round(g * (1 - shapeAlpha) + ng * shapeAlpha);
        b = Math.round(b * (1 - shapeAlpha) + nb * shapeAlpha);
      }

      // Corner accent dot / note fold top-right
      const distCorner = Math.hypot(x - 390, y - 120);
      if (distCorner < 12) {
        const dotAlpha = Math.max(0, 1 - distCorner / 12) * 0.85;
        r = Math.round(r * (1 - dotAlpha) + 56 * dotAlpha);
        g = Math.round(g * (1 - dotAlpha) + 189 * dotAlpha);
        b = Math.round(b * (1 - dotAlpha) + 248 * dotAlpha);
      }

      rawData[idx] = r;
      rawData[idx + 1] = g;
      rawData[idx + 2] = b;
      rawData[idx + 3] = a;
    }
  }

  // Build filtered scanlines (filter type 0 = None for each row)
  const stride = WIDTH * 4;
  const filteredRows = Buffer.alloc(HEIGHT * (stride + 1));
  for (let y = 0; y < HEIGHT; y++) {
    filteredRows[y * (stride + 1)] = 0; // filter: None
    rawData.copy(
      filteredRows,
      y * (stride + 1) + 1,
      y * stride,
      (y + 1) * stride
    );
  }

  const compressed = zlib.deflateSync(filteredRows, { level: 9 });

  // PNG Header
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(WIDTH, 0);
  ihdrData.writeUInt32BE(HEIGHT, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // color type: RGBA
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace
  const ihdrChunk = makeChunk('IHDR', ihdrData);

  // IDAT
  const idatChunk = makeChunk('IDAT', compressed);

  // IEND
  const iendChunk = makeChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdrChunk, idatChunk, iendChunk]);
}

function main() {
  const buildDir = path.resolve(process.cwd(), 'build');
  if (!fs.existsSync(buildDir)) {
    fs.mkdirSync(buildDir, { recursive: true });
  }
  const pngBuffer = generatePngBuffer();
  const iconPath = path.join(buildDir, 'icon.png');
  fs.writeFileSync(iconPath, pngBuffer);
  console.log(`Successfully generated NoteNotes icon at ${iconPath} (${pngBuffer.length} bytes)`);
}

main();
