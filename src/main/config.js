"use strict";

const fs = require("node:fs");
const path = require("node:path");

const POKEIDLE_URL = "https://pokeidle.io/app";

const DEFAULT_SLOTS = [
  { id: 1, name: "Conta 1", color: "#8b5cf6", enabled: true, muted: true, zoom: 0.85 },
  { id: 2, name: "Conta 2", color: "#10b981", enabled: true, muted: true, zoom: 0.85 },
  { id: 3, name: "Conta 3", color: "#f59e0b", enabled: true, muted: true, zoom: 0.85 },
  { id: 4, name: "Conta 4", color: "#3b82f6", enabled: true, muted: true, zoom: 0.85 }
];

const DEFAULT_PROFILES = [
  {
    id: "quad-2x2",
    name: "4 Contas · Grade 2×2",
    activeSlots: [1, 2, 3, 4],
    layout: "grid",
    ecoMode: true
  },
  {
    id: "quad-main",
    name: "4 Contas · 1 Principal + 3 Alts",
    activeSlots: [1, 2, 3, 4],
    layout: "main",
    ecoMode: true
  },
  {
    id: "trio-main",
    name: "3 Contas · 1 Principal + 2 Alts",
    activeSlots: [1, 2, 3],
    layout: "main",
    ecoMode: true
  },
  {
    id: "duo-side",
    name: "2 Contas · Lado a Lado (Low RAM)",
    activeSlots: [1, 2],
    layout: "grid",
    ecoMode: true
  },
  {
    id: "solo-main",
    name: "1 Conta · Solo (Mínimo de RAM)",
    activeSlots: [1],
    layout: "grid",
    ecoMode: false
  }
];

const VALID_LAYOUTS = ["grid", "main", "columns", "focus"];
const VALID_TRIO = ["main-left", "top-two", "columns"];
const VALID_DUO = ["side-by-side", "stacked"];
const VALID_AUDIO = ["manual", "active-only", "mute-all"];

class ConfigStore {
  constructor(dataDir) {
    this.dir = dataDir;
    this.file = path.join(dataDir, "config.json");
    this.data = null;
    this.saveTimer = null;
  }

  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    let raw = null;
    if (fs.existsSync(this.file)) {
      try {
        raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      } catch {
        raw = null;
      }
    }
    this.data = this.sanitize(raw);
    return this.data;
  }

  sanitize(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const win = src.window && typeof src.window === "object" ? src.window : {};
    const rawSlots = Array.isArray(src.slots) ? src.slots : [];

    const slots = DEFAULT_SLOTS.map((def, idx) => {
      const s = rawSlots.find((item) => item && item.id === def.id) || rawSlots[idx] || {};
      const zoom = Number(s.zoom);
      return {
        id: def.id,
        name: typeof s.name === "string" && s.name.trim() ? s.name.trim().slice(0, 20) : def.name,
        color: def.color,
        enabled: s.enabled !== false,
        muted: s.muted !== false,
        zoom: Number.isFinite(zoom) && zoom >= 0.4 && zoom <= 1.5 ? zoom : def.zoom
      };
    });

    const focused = Number(src.focusedSlot);
    const mainSplit = Number(src.mainSplit);
    const autoTrim = Number(src.autoTrimMinutes);

    let profiles = DEFAULT_PROFILES;
    if (Array.isArray(src.profiles) && src.profiles.length > 0) {
      const cleaned = src.profiles
        .filter((p) => p && typeof p.id === "string" && typeof p.name === "string")
        .slice(0, 12)
        .map((p) => ({
          id: p.id.slice(0, 32),
          name: p.name.trim().slice(0, 32) || "Perfil",
          activeSlots: Array.isArray(p.activeSlots)
            ? p.activeSlots.filter((n) => [1, 2, 3, 4].includes(n))
            : [1, 2, 3, 4],
          layout: VALID_LAYOUTS.includes(p.layout) ? p.layout : "grid",
          ecoMode: p.ecoMode !== false
        }));
      if (cleaned.length > 0) profiles = cleaned;
    }

    return {
      url: POKEIDLE_URL,
      layout: VALID_LAYOUTS.includes(src.layout) ? src.layout : "grid",
      focusedSlot: [1, 2, 3, 4].includes(focused) ? focused : 1,
      mainSplit: [0.6, 0.68, 0.75].includes(mainSplit) ? mainSplit : 0.68,
      trioStyle: VALID_TRIO.includes(src.trioStyle) ? src.trioStyle : "main-left",
      duoStyle: VALID_DUO.includes(src.duoStyle) ? src.duoStyle : "side-by-side",
      audioMode: VALID_AUDIO.includes(src.audioMode) ? src.audioMode : "manual",
      ecoMode: src.ecoMode !== false,
      closeToTray: src.closeToTray !== false,
      autoReconnect: src.autoReconnect !== false,
      autoTrimMinutes: [0, 10, 15, 30].includes(autoTrim) ? autoTrim : 15,
      activeProfileId: typeof src.activeProfileId === "string" ? src.activeProfileId : "quad-2x2",
      window: {
        width: Number.isFinite(win.width) && win.width >= 800 ? Math.round(win.width) : 1440,
        height: Number.isFinite(win.height) && win.height >= 600 ? Math.round(win.height) : 900,
        maximized: Boolean(win.maximized)
      },
      slots,
      profiles
    };
  }

  get() {
    return this.data;
  }

  saveSoon() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 300);
    this.saveTimer.unref();
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.data) return;
    try {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
      fs.renameSync(tmp, this.file);
    } catch {
      // Ignora falha transitória de escrita
    }
  }
}

module.exports = { ConfigStore, POKEIDLE_URL };
