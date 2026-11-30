"use strict";

const { Notification, safeStorage } = require("electron");

const ISOLATED_WORLD_ID = 1207;
const READ_VISIBLE_TEXT = "(document.body ? document.body.innerText : '').slice(0, 35000)";
const SAMPLE_EVERY_MS = 8000;
const COOLDOWN_MS = 60000;
const DISCORD_WEBHOOK_RE = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/i;

function normalizeText(str) {
  return String(str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

class WatcherEngine {
  constructor({ getConfig, saveConfig, getTargets, onAlert, appIcon }) {
    this.getConfig = getConfig;
    this.saveConfig = saveConfig;
    this.getTargets = getTargets;
    this.onAlert = onAlert;
    this.appIcon = appIcon;
    this.present = new Map();
    this.lastHitAt = new Map();
    this.busySlots = new Set();
    this.liveNotifications = new Set();
    this.timer = null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), SAMPLE_EVERY_MS);
    this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  forgetSlot(slotId) {
    for (const key of [...this.present.keys()]) {
      if (key.startsWith(`${slotId}|`)) this.present.delete(key);
    }
  }

  setWebhookUrl(rawUrl) {
    const clean = String(rawUrl || "").trim();
    if (!clean) {
      this.getConfig().discordWebhookEnc = "";
      this.saveConfig();
      return { ok: true, cleared: true };
    }
    if (!DISCORD_WEBHOOK_RE.test(clean)) {
      return { ok: false, error: "URL de Webhook do Discord inválida" };
    }
    const cfg = this.getConfig();
    if (safeStorage.isEncryptionAvailable()) {
      cfg.discordWebhookEnc = "enc:" + safeStorage.encryptString(clean).toString("base64");
    } else {
      cfg.discordWebhookEnc = "plain:" + clean;
    }
    this.saveConfig();
    return { ok: true };
  }

  getWebhookUrl() {
    const raw = this.getConfig().discordWebhookEnc || "";
    if (!raw) return "";
    try {
      if (raw.startsWith("enc:") && safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(Buffer.from(raw.slice(4), "base64"));
      }
      if (raw.startsWith("plain:")) return raw.slice(6);
    } catch {
      return "";
    }
    return "";
  }

  hasWebhook() {
    return Boolean(this.getWebhookUrl());
  }

  async sendDiscord(message) {
    const url = this.getWebhookUrl();
    if (!url) return false;
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "PokeQuad Deck",
          content: String(message).slice(0, 1800),
          allowed_mentions: { parse: [] }
        }),
        signal: controller.signal
      });
      clearTimeout(t);
      return res.ok;
    } catch {
      return false;
    }
  }

  // Notificação genérica (Central Quad: shiny, estoque baixo, hunt parada)
  notifyCustom({ slotId, title, body, discord }) {
    const cfg = this.getConfig();
    if (cfg.notifyWindows && Notification.isSupported()) {
      const n = new Notification({ title, body, icon: this.appIcon || undefined, silent: false });
      this.liveNotifications.add(n);
      const release = () => this.liveNotifications.delete(n);
      n.on("click", () => {
        release();
        this.onAlert({ slotId, focusNow: true });
      });
      n.on("close", release);
      n.on("failed", release);
      setTimeout(release, 60000).unref();
      n.show();
    }
    if (discord && this.hasWebhook()) {
      this.sendDiscord(discord).catch(() => {});
    }
  }

  notifyHit({ slotId, slotName, phrase }) {
    const cfg = this.getConfig();

    if (cfg.notifyWindows && Notification.isSupported()) {
      const n = new Notification({
        title: `PokeQuad · ${slotName}`,
        body: `Detectado na tela: "${phrase}"`,
        icon: this.appIcon || undefined,
        silent: false
      });
      // Mantém referência viva para o V8 GC não descartar o evento de clique (Bug #9)
      this.liveNotifications.add(n);
      const release = () => this.liveNotifications.delete(n);
      n.on("click", () => {
        release();
        this.onAlert({ slotId, focusNow: true });
      });
      n.on("close", release);
      n.on("failed", release);
      setTimeout(release, 60000).unref();
      n.show();
    }

    if (this.hasWebhook()) {
      this.sendDiscord(`🔔 **${slotName}** — Detectado na tela: \`${phrase}\``).catch(() => {});
    }

    this.onAlert({ slotId, phrase, focusNow: false });
  }

  async tick() {
    const cfg = this.getConfig();
    if (!cfg.watchersEnabled) return;

    const activePhrases = (cfg.watchers || [])
      .filter((w) => w.enabled && w.text.trim())
      .map((w) => ({ ...w, needle: normalizeText(w.text).trim() }));

    if (activePhrases.length === 0) {
      this.present.clear();
      return;
    }

    for (const target of this.getTargets()) {
      this.sampleSlot(target, activePhrases);
    }
  }

  async sampleSlot({ slotId, slotName, wc }, phrases) {
    if (this.busySlots.has(slotId) || !wc || wc.isDestroyed() || wc.isLoading()) return;
    this.busySlots.add(slotId);
    try {
      const rawText = await wc.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD_ID, [
        { code: READ_VISIBLE_TEXT }
      ]);
      const hay = normalizeText(rawText || "");
      const now = Date.now();

      for (const p of phrases) {
        const key = `${slotId}|${p.id}`;
        const found = hay.includes(p.needle);
        const wasPresent = this.present.get(key) === true;
        this.present.set(key, found);

        // Dispara apenas na transição (quando a palavra surge na tela) + cooldown de 60s
        if (found && !wasPresent) {
          const last = this.lastHitAt.get(key) || 0;
          if (now - last >= COOLDOWN_MS) {
            this.lastHitAt.set(key, now);
            this.notifyHit({ slotId, slotName, phrase: p.text });
          }
        }
      }
    } catch {
      // Ignora durante navegação de frame
    } finally {
      this.busySlots.delete(slotId);
    }
  }
}

module.exports = { WatcherEngine, DISCORD_WEBHOOK_RE };
