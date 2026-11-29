"use strict";

const fs = require("node:fs");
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

// Gera ícone da bandeja a partir do pokequad.png real, aplicando bolinha vermelha de alerta no bitmap BGRA
function createTrayPair(pngPath) {
  if (pngPath && fs.existsSync(pngPath)) {
    try {
      const base = nativeImage.createFromPath(pngPath).resize({ width: 32, height: 32 });
      const bmp = Buffer.from(base.toBitmap()); // BGRA 32x32
      const w = 32;
      const r = 7.2;
      const cx = 24.5;
      const cy = 7.5;

      for (let y = 0; y < w; y++) {
        for (let x = 0; x < w; x++) {
          const d = Math.hypot(x - cx, y - cy);
          if (d <= r + 1.2) {
            const idx = (y * w + x) * 4;
            if (d > r - 0.8) {
              // Borda escura nítida em volta da bolinha de alerta
              bmp[idx] = 20;     // B
              bmp[idx + 1] = 16; // G
              bmp[idx + 2] = 16; // R
              bmp[idx + 3] = 255;
            } else {
              // Vermelho vivo (#ef4444 -> BGRA)
              bmp[idx] = 68;     // B
              bmp[idx + 1] = 68; // G
              bmp[idx + 2] = 239;// R
              bmp[idx + 3] = 255;
            }
          }
        }
      }

      const alertImg = nativeImage.createFromBitmap(bmp, { width: 32, height: 32 });
      return {
        normal: base.resize({ width: 16, height: 16 }),
        alert: alertImg.resize({ width: 16, height: 16 })
      };
    } catch {
      // Cai pro fallback abaixo se falhar
    }
  }

  return {
    normal: createAppIcon(32, false).resize({ width: 16, height: 16 }),
    alert: createAppIcon(32, true).resize({ width: 16, height: 16 })
  };
}

function createAppIcon(size = 64, alertBadge = false) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const half = size >> 1;
  const gap = Math.max(1, Math.round(size * 0.06));
  const pad = Math.max(1, Math.round(size * 0.08));

  const colors = [
    [139, 92, 246],
    [16, 185, 129],
    [245, 158, 11],
    [59, 130, 246]
  ];

  const badgeR = size * 0.24;
  const badgeCx = size - badgeR - 1;
  const badgeCy = badgeR + 1;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * (size * 4 + 1);
    raw[rowOffset] = 0;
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
        raw[px] = 15; raw[px + 1] = 17; raw[px + 2] = 26; raw[px + 3] = 255;
      } else if (inGap) {
        raw[px] = 24; raw[px + 1] = 27; raw[px + 2] = 38; raw[px + 3] = 255;
      } else {
        const q = (y >= half ? 2 : 0) + (x >= half ? 1 : 0);
        const [r, g, b] = colors[q];
        raw[px] = r; raw[px + 1] = g; raw[px + 2] = b; raw[px + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
  return nativeImage.createFromBuffer(png);
}

module.exports = { createAppIcon, createTrayPair };
