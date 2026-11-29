"use strict";

const fs = require("node:fs");
const path = require("node:path");

const MAX_EVENTS = 150;

class EventLogger {
  constructor(dataDir) {
    this.file = path.join(dataDir, "events.json");
    this.items = [];
    this.saveTimer = null;
  }

  load() {
    if (!fs.existsSync(this.file)) {
      this.items = [];
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (Array.isArray(parsed)) {
        this.items = parsed.slice(-MAX_EVENTS);
      }
    } catch {
      this.items = [];
    }
  }

  add(type, message) {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    const mo = String(now.getMonth() + 1).padStart(2, "0");

    this.items.push({
      ts: Date.now(),
      time: `${dd}/${mo} ${hh}:${mm}`,
      type: String(type || "info"),
      message: String(message || "").slice(0, 140)
    });

    if (this.items.length > MAX_EVENTS) {
      this.items = this.items.slice(-MAX_EVENTS);
    }
    this.saveSoon();
  }

  recent(limit = 12) {
    return this.items.slice(-limit).reverse();
  }

  clear() {
    this.items = [];
    this.flush();
  }

  saveSoon() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 1000);
    this.saveTimer.unref();
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.items, null, 2), "utf8");
      fs.renameSync(tmp, this.file);
    } catch {
      // Ignora erro transitório de disco
    }
  }
}

module.exports = { EventLogger };
