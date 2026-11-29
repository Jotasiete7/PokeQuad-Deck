"use strict";

const zlib = require("node:zlib");
const { nativeImage } = require("electron");

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createAppIcon(size = 64, alertBadge = false) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const half = size >> 1;
  const gap = Math.max(1, Math.round(size * 0.06));
  const pad = Math.max(1, Math.round(size * 0.08));

  const colors = [
    [139, 92, 246], // Violeta (Q1)
    [16, 185, 129], // Esmeralda (Q2)
    [245, 158, 11], // Âmbar (Q3)
    [59, 130, 246]  // Azul (Q4)
  ];

  const badgeR = size * 0.24;
  const badgeCx = size - badgeR - 1;
  const badgeCy = badgeR + 1;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * (size * 4 + 1);
    raw[rowOffset] = 0; // filtro PNG None
    for (let x = 0; x < size; x++) {
      const px = rowOffset + 1 + x * 4;

      if (alertBadge && Math.hypot(x - badgeCx, y - badgeCy) <= badgeR) {
        raw[px] = 239;
        raw[px + 1] = 68;
        raw[px + 2] = 68;
        raw[px + 3] = 255;
        continue;
      }

      const inOuter = x >= pad && x < size - pad && y >= pad && y < size - pad;
      const inGap = Math.abs(x - half) < gap || Math.abs(y - half) < gap;

      if (!inOuter) {
        raw[px] = 15;
        raw[px + 1] = 17;
        raw[px + 2] = 26;
        raw[px + 3] = 255;
      } else if (inGap) {
        raw[px] = 24;
        raw[px + 1] = 27;
        raw[px + 2] = 38;
        raw[px + 3] = 255;
      } else {
        const q = (y >= half ? 2 : 0) + (x >= half ? 1 : 0);
        const [r, g, b] = colors[q];
        raw[px] = r;
        raw[px + 1] = g;
        raw[px + 2] = b;
        raw[px + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0))
  ]);

  return nativeImage.createFromBuffer(png);
}

module.exports = { createAppIcon };
