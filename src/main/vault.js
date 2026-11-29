"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { safeStorage } = require("electron");

const ISOLATED_WORLD_ID = 1208;
const ALLOWED_HOST = "pokeidle.io";

class CredentialVault {
  constructor(dataDir) {
    this.file = path.join(dataDir, "vault.json");
    this.entries = {};
  }

  load() {
    if (!fs.existsSync(this.file)) {
      this.entries = {};
      return;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (raw && typeof raw.blob === "string" && safeStorage.isEncryptionAvailable()) {
        const decrypted = safeStorage.decryptString(Buffer.from(raw.blob, "base64"));
        const parsed = JSON.parse(decrypted);
        if (parsed && typeof parsed === "object") this.entries = parsed;
      }
    } catch {
      this.entries = {};
    }
  }

  persist() {
    if (!safeStorage.isEncryptionAvailable()) return false;
    try {
      const blob = safeStorage.encryptString(JSON.stringify(this.entries)).toString("base64");
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, blob }, null, 2), "utf8");
      fs.renameSync(tmp, this.file);
      return true;
    } catch {
      return false;
    }
  }

  has(slotId) {
    const item = this.entries[String(slotId)];
    return Boolean(item && item.username && item.password);
  }

  usernameOf(slotId) {
    const item = this.entries[String(slotId)];
    return item ? item.username : "";
  }

  save(slotId, username, password) {
    this.entries[String(slotId)] = {
      username: String(username || "").trim(),
      password: String(password || "")
    };
    return this.persist();
  }

  remove(slotId) {
    delete this.entries[String(slotId)];
    return this.persist();
  }

  // Lê os campos atualmente digitados na tela de login do pokeidle.io para salvar em 1 clique
  async captureFromPage(slotId, wc) {
    if (!wc || wc.isDestroyed()) return { ok: false, reason: "aba fechada" };
    const script = `(() => {
      const h = location.hostname.toLowerCase();
      if (h !== ${JSON.stringify(ALLOWED_HOST)} && !h.endsWith("." + ${JSON.stringify(ALLOWED_HOST)})) {
        return { ok: false, reason: "domínio inválido" };
      }
      const vis = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const passEl = [...document.querySelectorAll('input[type="password"]')].find(vis);
      if (!passEl || !passEl.value) {
        return { ok: false, reason: "digite seu usuário e senha nos campos da tela primeiro" };
      }
      const root = passEl.form || passEl.closest('div, section, main') || document;
      const userEl = [...root.querySelectorAll('input[type="text"], input[type="email"], input:not([type])')]
        .find((el) => vis(el) && el !== passEl && el.value.trim());
      if (!userEl) {
        return { ok: false, reason: "campo de usuário vazio" };
      }
      return { ok: true, username: userEl.value.trim(), password: passEl.value };
    })()`;

    try {
      const res = await wc.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD_ID, [{ code: script }]);
      if (res && res.ok) {
        const saved = this.save(slotId, res.username, res.password);
        return saved ? { ok: true, username: res.username } : { ok: false, reason: "DPAPI indisponível" };
      }
      return res || { ok: false };
    } catch {
      return { ok: false, reason: "erro ao ler formulário" };
    }
  }

  // Preenche usuário e senha salvos direto nos campos visíveis do pokeidle.io
  async fillIntoPage(slotId, wc) {
    const creds = this.entries[String(slotId)];
    if (!creds || !creds.username || !creds.password) {
      return { ok: false, reason: "nenhum login salvo para esta conta" };
    }
    if (!wc || wc.isDestroyed()) return { ok: false, reason: "aba fechada" };

    const fillCode = `(() => {
      const h = location.hostname.toLowerCase();
      if (h !== ${JSON.stringify(ALLOWED_HOST)} && !h.endsWith("." + ${JSON.stringify(ALLOWED_HOST)})) {
        return { ok: false, reason: "fora do pokeidle.io" };
      }
      const vis = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const setNativeValue = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        if (setter) setter.call(el, val);
        else el.value = val;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      };
      const passEl = [...document.querySelectorAll('input[type="password"]')].find(vis);
      if (!passEl) return { ok: false, reason: "tela de login não está aberta" };
      const root = passEl.form || document;
      const userEl = [...root.querySelectorAll('input[type="text"], input[type="email"], input:not([type])')]
        .find((el) => vis(el) && el !== passEl);
      if (!userEl) return { ok: false, reason: "campo de usuário não encontrado" };

      setNativeValue(userEl, ${JSON.stringify(creds.username)});
      setNativeValue(passEl, ${JSON.stringify(creds.password)});
      return { ok: true };
    })()`;

    try {
      // Executa no main world da página para disparar eventos compatíveis com React/Vue do jogo
      return await wc.executeJavaScript(fillCode, true);
    } catch {
      return { ok: false, reason: "falha ao preencher" };
    }
  }
}

module.exports = { CredentialVault };
