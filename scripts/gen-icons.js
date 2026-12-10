"use strict";

// D43 统一图标生成器：纯 Node、零依赖，落盘 assets/icon.png 与 assets/icon.ico。
//
// 视觉契约（瑞士暗黑印刷风）：
//   深炭实底 #0E0E0F —— 浅色/深色任务栏都不隐身；
//   纸白几何卡牌 #E8E4D9 —— 圆角卡框 + 内嵌菱形 + 一条文本横杠，不用渐变、不用描边；
//   右下朱红圆点 #D93829 —— 与卡体分离，32x32 下仍可辨。
//
// 为什么要自己写 PNG/ICO 编码器：项目红线是零新增依赖、零额外网络请求。
// PNG 用 Node 自带 zlib 压缩，CRC32 / ICO 目录自己拼，生成的图可被 nativeImage 直接读。

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const OUT_DIR = path.join(__dirname, "..", "assets");
const BG = [0x0e, 0x0e, 0x0f];
const PAPER = [0xe8, 0xe4, 0xd9];
const RED = [0xd9, 0x38, 0x29];

// 几何全部定义在 256x256 的设计坐标里，缩到 32x32 时按比例采样。
const CARD = { x0: 70, y0: 34, x1: 162, y1: 206, r: 8 };
const WINDOW = { x0: 86, y0: 54, x1: 146, y1: 130, r: 4 };
const DIAMOND = { cx: 116, cy: 92, r: 24 };
const BAR = { x0: 86, y0: 150, x1: 146, y1: 162 };
const DOT = { cx: 198, cy: 198, r: 24 };
const SS = 4; // 每边 4 倍超采样，边缘在 32x32 下也不毛

function roundedRect(x, y, r) {
  if (x < r.x0 || x > r.x1 || y < r.y0 || y > r.y1) return false;
  const cx = x < r.x0 + r.r ? r.x0 + r.r : x > r.x1 - r.r ? r.x1 - r.r : x;
  const cy = y < r.y0 + r.r ? r.y0 + r.r : y > r.y1 - r.r ? r.y1 - r.r : y;
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r.r * r.r;
}

function colorAt(x, y) {
  // 卡体内部先判，再判卡体，最后才画右下朱红点——顺序反了会把内窗和横杠盖掉。
  if (roundedRect(x, y, CARD)) {
    if (roundedRect(x, y, WINDOW)) {
      return Math.abs(x - DIAMOND.cx) + Math.abs(y - DIAMOND.cy) <= DIAMOND.r ? PAPER : BG;
    }
    if (x >= BAR.x0 && x <= BAR.x1 && y >= BAR.y0 && y <= BAR.y1) return BG;
    return PAPER;
  }
  const dx = x - DOT.cx;
  const dy = y - DOT.cy;
  if (dx * dx + dy * dy <= DOT.r * DOT.r) return RED;
  return BG;
}

function render(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const scale = 256 / size;
  let off = 0;
  for (let py = 0; py < size; py += 1) {
    raw[off++] = 0; // PNG filter: None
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(render(size), { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function makeIco(frames) {
  const dir = Buffer.alloc(6);
  dir.writeUInt16LE(0, 0); // reserved
  dir.writeUInt16LE(1, 2); // type: icon
  dir.writeUInt16LE(frames.length, 4);

  const entries = Buffer.alloc(16 * frames.length);
  let offset = 6 + 16 * frames.length;
  frames.forEach((frame, i) => {
    const at = i * 16;
    // ICO 里 256 用 0 表示，32 照写 32
    entries[at] = frame.size >= 256 ? 0 : frame.size;
    entries[at + 1] = frame.size >= 256 ? 0 : frame.size;
    entries[at + 2] = 0; // palette count
    entries[at + 3] = 0; // reserved
    entries.writeUInt16LE(1, at + 4); // planes
    entries.writeUInt16LE(32, at + 6); // bits per pixel
    entries.writeUInt32LE(frame.png.length, at + 8);
    entries.writeUInt32LE(offset, at + 12);
    offset += frame.png.length;
  });
  return Buffer.concat([dir, entries, ...frames.map((f) => f.png)]);
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const png = makePng(256);
  const small = makePng(32);
  const ico = makeIco([
    { size: 256, png },
    { size: 32, png: small },
  ]);
  fs.writeFileSync(path.join(OUT_DIR, "icon.png"), png);
  fs.writeFileSync(path.join(OUT_DIR, "icon.ico"), ico);
  console.log(
    `[gen-icons] assets/icon.png ${png.length}B (256x256) + assets/icon.ico ${ico.length}B (256+32 PNG-in-ICO)`
  );
}

main();
