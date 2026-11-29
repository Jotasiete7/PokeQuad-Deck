"use strict";

const fs = require("node:fs");
const path = require("node:path");

const POKEIDLE_URL = "https://pokeidle.io/app";
const SLOT_COUNT = 4;

const DEFAULT_SLOTS = [
  { id: 1, name: "Conta 1", color: "#8b5cf6", enabled: true, muted: true, zoom: 0.85 },
  { id: 2, name: "Conta 2", color: "#10b981", enabled: true, muted: true, zoom: 0.85 },
  { id: 3, name: "Conta 3", color: "#f59e0b", enabled: true, muted: true, zoom: 0.85 },
  { id: 4, name: "Conta 4", color: "#3b82f6", enabled: true, muted: true, zoom: 0.85 }
];

const DEFAULTS = {
  url: POKEIDLE_URL,
  layout: "grid",       // "grid" (2x2) ou "focus"
  focusedSlot: 1,       // 1..4
  ecoMode: true,        // Limita FPS para economizar GPU/RAM sem pausar o jogo
  closeToTray: true,    // Minimizar para bandeja ao fechar no X
  autoTrimMinutes: 15,  // Limpeza periódica de cache de memória
  window: {
    width: 1440,
    height: 900,
    maximized: false
  },
  slots: DEFAULT_SLOTS
};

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
        zoom: Number.isFinite(zoom) && zoom >= 0.5 && zoom <= 1.5 ? zoom : def.zoom
      };
    });

    const focused = Number(src.focusedSlot);
    return {
      url: POKEIDLE_URL,
      layout: src.layout === "focus" ? "focus" : "grid",
      focusedSlot: [1, 2, 3, 4].includes(focused) ? focused : 1,
      ecoMode: src.ecoMode !== false,
      closeToTray: src.closeToTray !== false,
      autoTrimMinutes: 15,
      window: {
        width: Number.isFinite(win.width) && win.width >= 800 ? Math.round(win.width) : DEFAULTS.window.width,
        height: Number.isFinite(win.height) && win.height >= 600 ? Math.round(win.height) : DEFAULTS.window.height,
        maximized: Boolean(win.maximized)
      },
      slots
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
      // Ignora erro transitório de disco
    }
  }
}

module.exports = { ConfigStore, POKEIDLE_URL, SLOT_COUNT };
