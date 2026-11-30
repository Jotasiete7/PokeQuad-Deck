"use strict";

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

// Pastas pesadas de cache do Chromium que não precisam ir no backup (recriadas sozinhas)
const SKIP_DIRS = new Set([
  "Cache",
  "Code Cache",
  "GPUCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUPersistentCache",
  "GrShaderCache",
  "ShaderCache",
  "Shared Dictionary",
  "blob_storage",
  "CacheStorage",
  "ScriptCache",
  "Crashpad",
  "crashes",
  "logs",
  "backups"
]);

const SKIP_FILES = /^(LOCK|LOG|LOG\.old|Singleton.*|.*\.tmp|.*\.log)$/i;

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

function dosDateTime(date = new Date()) {
  const sec = Math.floor(date.getSeconds() / 2);
  const min = date.getMinutes();
  const hr = date.getHours();
  const time = (hr << 11) | (min << 5) | sec;

  const yr = Math.max(1980, date.getFullYear()) - 1980;
  const mo = date.getMonth() + 1;
  const day = date.getDate();
  const dt = (yr << 9) | (mo << 5) | day;
  return { time, date: dt };
}

function collectDataFiles(baseDir, currentDir = baseDir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return out;
  }

  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    const fullPath = path.join(currentDir, ent.name);

    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      collectDataFiles(baseDir, fullPath, out);
    } else if (ent.isFile()) {
      if (SKIP_FILES.test(ent.name)) continue;
      const relZipPath = path.relative(baseDir, fullPath).split(path.sep).join("/");
      out.push({ fullPath, relZipPath });
    }
  }
  return out;
}

// Empacota dados/ em um arquivo .zip padrão usando apenas zlib nativo (0 dependências externas)
function createLightBackupZip(dataDir, outputZipPath) {
  const files = collectDataFiles(dataDir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  let includedCount = 0;

  for (const item of files) {
    let rawData;
    let stat;
    try {
      // Alguns arquivos abertos pelo SQLite/LevelDB podem estar travados; ignora só se ilegível
      rawData = fs.readFileSync(item.fullPath);
      stat = fs.statSync(item.fullPath);
    } catch {
      continue;
    }

    const nameBuf = Buffer.from(item.relZipPath, "utf8");
    const crc = crc32(rawData);
    const compressed = zlib.deflateRawSync(rawData, { level: 6 });
    const useDeflate = compressed.length < rawData.length;
    const payload = useDeflate ? compressed : rawData;
    const method = useDeflate ? 8 : 0;
    const { time, date } = dosDateTime(stat.mtime);

    // Local File Header (30 bytes + filename)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);        // version needed
    lfh.writeUInt16LE(0x0800, 6);    // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(time, 10);
    lfh.writeUInt16LE(date, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(rawData.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, payload);

    // Central Directory Header (46 bytes + filename)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(time, 12);
    cdh.writeUInt16LE(date, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(rawData.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(cdh, nameBuf);
    offset += 30 + nameBuf.length + payload.length;
    includedCount++;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(includedCount, 8);
  eocd.writeUInt16LE(includedCount, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  const finalZip = Buffer.concat([...localParts, centralBuf, eocd]);
  fs.writeFileSync(outputZipPath, finalZip);

  return {
    filesCount: includedCount,
    sizeMb: Math.round((finalZip.length / (1024 * 1024)) * 100) / 100
  };
}

module.exports = { createLightBackupZip };
