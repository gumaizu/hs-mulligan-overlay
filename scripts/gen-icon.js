"use strict";

// 圣光罗盘（LightCompass）图标生成器：纯 Node、零外部依赖。
// 视觉：哑光深炭灰底 #111316 + 锐利扁平古铜金 #c8a256 刻度环与罗盘指针，无渐变、无发光。
// 输出：assets/lightcompass.png (256x256) 与多尺寸 assets/lightcompass.ico (16/32/48/256)。

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const OUT_DIR = path.join(__dirname, "..", "assets");
const BG = [0x11, 0x13, 0x16];
const GOLD = [0xc8, 0xa2, 0x56];
const BRONZE = [0x7d, 0x6a, 0x46];
const SS = 4;

const CX = 128;
const CY = 128;

function inRing(x, y) {
  const dx = x - CX;
  const dy = y - CY;
  const d = Math.sqrt(dx * dx + dy * dy);
  return d >= 92 && d <= 98;
}

function inTick(x, y) {
  const dx = x - CX;
  const dy = y - CY;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (d < 78 || d > 92) return false;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < 3.2 || ay < 3.2) return true;
  // 斜向 45 度短刻度
  return Math.abs(ax - ay) < 2.6 && ax > 52 && ax < 62;
}

function inNeedle(x, y) {
  const dx = x - CX;
  const dy = y - CY;
  if (dy <= 0) {
    const t = -dy / 74;
    const half = 13 * (1 - t);
    return t <= 1 && Math.abs(dx) <= half;
  }
  const t = dy / 74;
  const half = 11 * (1 - t);
  return t <= 1 && Math.abs(dx) <= half;
}

function inHub(x, y) {
  const dx = x - CX;
  const dy = y - CY;
  return dx * dx + dy * dy <= 10 * 10;
}

function colorAt(x, y) {
  if (inHub(x, y)) return BG;
  if (inNeedle(x, y)) return y <= CY ? GOLD : BRONZE;
  if (inRing(x, y) || inTick(x, y)) return GOLD;
  return BG;
}

function render(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const scale = 256 / size;
  let off = 0;
  for (let py = 0; py < size; py += 1) {
    raw[off++] = 0;
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const x = (px + (sx + 0.5) / SS) * scale;
          const y = (py + (sy + 0.5) / SS) * scale;
          const c = colorAt(x, y);
          r += c[0];
          g += c[1];
          b += c[2];
        }
      }
      const n = SS * SS;
      raw[off++] = Math.round(r / n);
      raw[off++] = Math.round(g / n);
      raw[off++] = Math.round(b / n);
      raw[off++] = 255;
    }
  }
  return raw;
}

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function makePng(size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(render(size), { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function makeIco(frames) {
  const dir = Buffer.alloc(6);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(frames.length, 4);
  const entries = Buffer.alloc(16 * frames.length);
  let offset = 6 + 16 * frames.length;
  frames.forEach((frame, i) => {
    const at = i * 16;
    entries[at] = frame.size >= 256 ? 0 : frame.size;
    entries[at + 1] = frame.size >= 256 ? 0 : frame.size;
    entries[at + 2] = 0;
    entries[at + 3] = 0;
    entries.writeUInt16LE(1, at + 4);
    entries.writeUInt16LE(32, at + 6);
    entries.writeUInt32LE(frame.png.length, at + 8);
    entries.writeUInt32LE(offset, at + 12);
    offset += frame.png.length;
  });
  return Buffer.concat([dir, entries, ...frames.map((f) => f.png)]);
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const png = makePng(256);
  const ico = makeIco([16, 32, 48, 256].map((size) => ({ size, png: makePng(size) })));
  const pngPath = path.join(OUT_DIR, "lightcompass.png");
  const icoPath = path.join(OUT_DIR, "lightcompass.ico");
  fs.writeFileSync(pngPath, png);
  fs.writeFileSync(icoPath, ico);
  console.log(`[gen-icon] lightcompass.png ${png.length} B | lightcompass.ico ${ico.length} B`);
}

if (require.main === module) main();

module.exports = { makePng, makeIco, render };
