"use strict";

const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const {
  app,
  BaseWindow,
  WebContentsView,
  Tray,
  Menu,
  ipcMain,
  session,
  shell,
  nativeImage,
  powerSaveBlocker
} = require("electron");
const { ConfigStore, POKEIDLE_URL } = require("./config");
const { createAppIcon } = require("./icon");

// ============================================================================
// 1. DIRETÓRIO PORTÁTIL EM D:\ (Zero arquivos salvos no drive C:)
// ============================================================================
const ROOT_DIR = path.resolve(__dirname, "..", "..");
const IS_SMOKE = process.argv.includes("--smoke-test");
const DATA_DIR = IS_SMOKE
  ? path.join(ROOT_DIR, "dados-smoke")
  : path.join(ROOT_DIR, "dados");
fs.mkdirSync(DATA_DIR, { recursive: true });

app.setPath("userData", DATA_DIR);
app.setPath("sessionData", path.join(DATA_DIR, "session"));
app.setPath("logs", path.join(DATA_DIR, "logs"));
app.setPath("crashDumps", path.join(DATA_DIR, "crashes"));

// ============================================================================
// 2. OTIMIZAÇÕES AGRESSIVAS DE RAM / CHROMIUM / V8
// ============================================================================
app.commandLine.appendSwitch("js-flags", "--max-old-space-size=160 --optimize-for-size --expose-gc");
app.commandLine.appendSwitch("disk-cache-size", String(16 * 1024 * 1024));
app.commandLine.appendSwitch("media-cache-size", String(2 * 1024 * 1024));
app.commandLine.appendSwitch("gpu-program-cache-size-kb", "2048");
app.commandLine.appendSwitch("renderer-process-limit", "5");
app.commandLine.appendSwitch("disable-site-isolation-trials");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("force-dark-mode");
app.commandLine.appendSwitch(
  "disable-features",
  [
    "IsolateOrigins",
    "site-per-process",
    "SpareRendererForSitePerProcess",
    "BackForwardCache",
    "Translate",
    "OptimizationHints",
    "MediaRouter",
    "DialMediaRouteProvider",
    "CalculateNativeWinOcclusion",
    "InterestFeedContentSuggestions",
    "AutofillServerCommunication",
    "AudioServiceOutOfProcess",
    "WebGPUService"
  ].join(",")
);

if (!IS_SMOKE && !app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const TOPBAR_HEIGHT = 34;
const GAP = 1;

const configStore = new ConfigStore(DATA_DIR);
let cfg = null;
let win = null;
let topbarView = null;
let tray = null;
let isQuitting = false;
let inTrayMode = false;
let activeSlotId = 1;
let psBlockerId = null;
let ramMb = 0;
let metricsTimer = null;
let autoTrimTimer = null;

/** @type {Map<number, { view: WebContentsView, status: string, retryTimer: NodeJS.Timeout | null }>} */
const slotViews = new Map();

const OAUTH_HOSTS = /(^|\.)(pokeidle\.io|accounts\.google\.com|discord\.com|steamcommunity\.com|appleid\.apple\.com|facebook\.com)$/i;
const TRACKER_URLS = [
  "*://*.googletagmanager.com/*",
  "*://*.google-analytics.com/*",
  "*://*.doubleclick.net/*",
  "*://connect.facebook.net/*"
];

function cleanUserAgent(ua) {
  return ua
    .replace(/\sElectron\/\S+/gi, "")
    .replace(/\spokequad-deck\/\S+/gi, "");
}

function computeRamMb() {
  try {
    const metrics = app.getAppMetrics();
    let totalKb = 0;
    for (const m of metrics) {
      if (m && m.memory) {
        const ws = m.memory.workingSetSize || 0;
        const priv = m.memory.privateBytes || ws;
        totalKb += Math.min(ws, priv);
      }
    }
    ramMb = Math.round(totalKb / 1024);
  } catch {
    ramMb = 0;
  }
  return ramMb;
}

function syncAudioModes() {
  if (!cfg) return;
  for (const s of cfg.slots) {
    const entry = slotViews.get(s.id);
    if (!entry || entry.view.webContents.isDestroyed()) continue;

    let shouldMute = s.muted;
    if (cfg.audioMode === "mute-all") {
      shouldMute = true;
    } else if (cfg.audioMode === "active-only") {
      shouldMute = s.id !== activeSlotId;
    }
    entry.view.webContents.setAudioMuted(shouldMute);
  }
}

function buildState() {
  const enabledCount = cfg.slots.filter((s) => s.enabled).length;
  return {
    layout: cfg.layout,
    focusedSlot: cfg.focusedSlot,
    activeSlotId,
    enabledCount,
    audioMode: cfg.audioMode,
    ecoMode: cfg.ecoMode,
    activeProfileId: cfg.activeProfileId,
    maximized: win && !win.isDestroyed() ? win.isMaximized() : false,
    ramMb,
    slots: cfg.slots.map((s) => {
      const runtime = slotViews.get(s.id);
      const effectiveMuted =
        cfg.audioMode === "mute-all"
          ? true
          : cfg.audioMode === "active-only"
            ? s.id !== activeSlotId
            : s.muted;
      return {
        ...s,
        effectiveMuted,
        status: !s.enabled ? "paused" : runtime ? runtime.status : "loading"
      };
    })
  };
}

function pushState() {
  if (topbarView && !topbarView.webContents.isDestroyed()) {
    topbarView.webContents.send("pq:state", buildState());
  }
}

function applyFrameRates() {
  for (const s of cfg.slots) {
    const entry = slotViews.get(s.id);
    if (!entry || entry.view.webContents.isDestroyed()) continue;

    let fps;
    if (inTrayMode) {
      fps = 1;
    } else if (cfg.layout === "focus" && cfg.focusedSlot !== s.id) {
      fps = 1;
    } else if (cfg.ecoMode) {
      fps = activeSlotId === s.id ? 12 : 4;
    } else {
      fps = activeSlotId === s.id ? 30 : 12;
    }

    try {
      entry.view.webContents.setFrameRate(fps);
    } catch {
      // Ignora durante inicialização
    }
  }
}

function scheduleAutoTrim() {
  if (autoTrimTimer) {
    clearInterval(autoTrimTimer);
    autoTrimTimer = null;
  }
  if (cfg.autoTrimMinutes > 0) {
    autoTrimTimer = setInterval(() => {
      trimMemory().catch(() => {});
    }, cfg.autoTrimMinutes * 60 * 1000);
    autoTrimTimer.unref();
  }
}

// ============================================================================
// 3. MOTOR DE GEOMETRIA ADAPTATIVA (1, 2, 3 ou 4 Contas — Zero Espaço Vazio)
// ============================================================================
function layoutViews() {
  if (!win || win.isDestroyed()) return;
  const [contentW, contentH] = win.getContentSize();

  if (topbarView) {
    topbarView.setBounds({ x: 0, y: 0, width: contentW, height: TOPBAR_HEIGHT });
  }

  const areaY = TOPBAR_HEIGHT;
  const areaH = Math.max(100, contentH - TOPBAR_HEIGHT);
  const activeSlots = cfg.slots.filter((s) => s.enabled && slotViews.has(s.id));
  const count = activeSlots.length;

  if (count === 0) {
    if (topbarView) win.contentView.addChildView(topbarView);
    return;
  }

  // Garante que focusedSlot e activeSlotId apontem para uma conta ativa
  if (!activeSlots.some((s) => s.id === cfg.focusedSlot)) {
    cfg.focusedSlot = activeSlots[0].id;
  }
  if (!activeSlots.some((s) => s.id === activeSlotId)) {
    activeSlotId = cfg.focusedSlot;
  }

  // MODO FOCO (1 conta em 100%, demais ativas rodando ocultas a 1 FPS)
  if (cfg.layout === "focus" || count === 1) {
    const targetId = count === 1 ? activeSlots[0].id : cfg.focusedSlot;
    for (const s of activeSlots) {
      const entry = slotViews.get(s.id);
      if (s.id === targetId) {
        win.contentView.addChildView(entry.view);
        entry.view.setBounds({ x: 0, y: areaY, width: contentW, height: areaH });
        entry.view.setVisible(true);
      } else {
        entry.view.setBounds({ x: 0, y: areaY, width: 320, height: 240 });
        entry.view.setVisible(false);
      }
    }
    if (topbarView) win.contentView.addChildView(topbarView);
    applyFrameRates();
    return;
  }

  // MODO COLUNAS (N colunas verticais iguais para 2, 3 ou 4 contas)
  if (cfg.layout === "columns" || (count === 3 && cfg.trioStyle === "columns" && cfg.layout === "grid")) {
    const colW = Math.floor((contentW - GAP * (count - 1)) / count);
    activeSlots.forEach((s, idx) => {
      const entry = slotViews.get(s.id);
      const x = idx * (colW + GAP);
      const w = idx === count - 1 ? contentW - x : colW;
      entry.view.setVisible(true);
      entry.view.setBounds({ x, y: areaY, width: w, height: areaH });
    });
    if (topbarView) win.contentView.addChildView(topbarView);
    applyFrameRates();
    return;
  }

  // MODO PRINCIPAL + ALTS (Palco grande à esquerda + demais empilhadas à direita)
  if (cfg.layout === "main") {
    const mainSlot = activeSlots.find((s) => s.id === cfg.focusedSlot) || activeSlots[0];
    const sideSlots = activeSlots.filter((s) => s.id !== mainSlot.id);
    const mainW = Math.floor((contentW - GAP) * cfg.mainSplit);
    const sideX = mainW + GAP;
    const sideW = contentW - sideX;

    const mainEntry = slotViews.get(mainSlot.id);
    mainEntry.view.setVisible(true);
    mainEntry.view.setBounds({ x: 0, y: areaY, width: mainW, height: areaH });

    const sideCount = sideSlots.length;
    const rowH = Math.floor((areaH - GAP * (sideCount - 1)) / sideCount);
    sideSlots.forEach((s, idx) => {
      const entry = slotViews.get(s.id);
      const y = areaY + idx * (rowH + GAP);
      const h = idx === sideCount - 1 ? areaY + areaH - y : rowH;
      entry.view.setVisible(true);
      entry.view.setBounds({ x: sideX, y, width: sideW, height: h });
    });

    if (topbarView) win.contentView.addChildView(topbarView);
    applyFrameRates();
    return;
  }

  // MODO GRADE ADAPTATIVA (Se ajusta perfeitamente para 2, 3 ou 4 contas!)
  if (count === 2) {
    if (cfg.duoStyle === "stacked") {
      const halfH = Math.floor((areaH - GAP) / 2);
      slotViews.get(activeSlots[0].id).view.setVisible(true);
      slotViews.get(activeSlots[0].id).view.setBounds({ x: 0, y: areaY, width: contentW, height: halfH });
      slotViews.get(activeSlots[1].id).view.setVisible(true);
      slotViews.get(activeSlots[1].id).view.setBounds({
        x: 0,
        y: areaY + halfH + GAP,
        width: contentW,
        height: areaH - halfH - GAP
      });
    } else {
      const halfW = Math.floor((contentW - GAP) / 2);
      slotViews.get(activeSlots[0].id).view.setVisible(true);
      slotViews.get(activeSlots[0].id).view.setBounds({ x: 0, y: areaY, width: halfW, height: areaH });
      slotViews.get(activeSlots[1].id).view.setVisible(true);
      slotViews.get(activeSlots[1].id).view.setBounds({
        x: halfW + GAP,
        y: areaY,
        width: contentW - halfW - GAP,
        height: areaH
      });
    }
  } else if (count === 3) {
    const halfW = Math.floor((contentW - GAP) / 2);
    const halfH = Math.floor((areaH - GAP) / 2);

    if (cfg.trioStyle === "top-two") {
      // 2 em cima + 1 larga embaixo
      slotViews.get(activeSlots[0].id).view.setBounds({ x: 0, y: areaY, width: halfW, height: halfH });
      slotViews.get(activeSlots[1].id).view.setBounds({ x: halfW + GAP, y: areaY, width: contentW - halfW - GAP, height: halfH });
      slotViews.get(activeSlots[2].id).view.setBounds({ x: 0, y: areaY + halfH + GAP, width: contentW, height: areaH - halfH - GAP });
    } else {
      // 1 alta à esquerda + 2 empilhadas à direita (50% | 50%)
      slotViews.get(activeSlots[0].id).view.setBounds({ x: 0, y: areaY, width: halfW, height: areaH });
      slotViews.get(activeSlots[1].id).view.setBounds({ x: halfW + GAP, y: areaY, width: contentW - halfW - GAP, height: halfH });
      slotViews.get(activeSlots[2].id).view.setBounds({
        x: halfW + GAP,
        y: areaY + halfH + GAP,
        width: contentW - halfW - GAP,
        height: areaH - halfH - GAP
      });
    }
    activeSlots.forEach((s) => slotViews.get(s.id).view.setVisible(true));
  } else {
    // 4 contas: Grade 2x2 clássica
    const halfW = Math.floor((contentW - GAP) / 2);
    const halfH = Math.floor((areaH - GAP) / 2);
    const rects = [
      { x: 0, y: areaY, width: halfW, height: halfH },
      { x: halfW + GAP, y: areaY, width: contentW - halfW - GAP, height: halfH },
      { x: 0, y: areaY + halfH + GAP, width: halfW, height: areaH - halfH - GAP },
      { x: halfW + GAP, y: areaY + halfH + GAP, width: contentW - halfW - GAP, height: areaH - halfH - GAP }
    ];
    activeSlots.slice(0, 4).forEach((s, idx) => {
      const entry = slotViews.get(s.id);
      entry.view.setVisible(true);
      entry.view.setBounds(rects[idx]);
    });
  }

  if (topbarView) win.contentView.addChildView(topbarView);
  applyFrameRates();
}

function createSlotView(slotCfg) {
  if (slotViews.has(slotCfg.id)) return;

  const partition = `persist:poke-slot-${slotCfg.id}`;
  const ses = session.fromPartition(partition, { cache: true });
  ses.setSpellCheckerEnabled(false);

  ses.webRequest.onBeforeRequest({ urls: TRACKER_URLS }, (_details, callback) => {
    callback({ cancel: true });
  });

  const view = new WebContentsView({
    webPreferences: {
      partition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
      webgl: true,
      enableWebSQL: false
    }
  });

  view.setBackgroundColor("#09090b");
  const wc = view.webContents;
  wc.setUserAgent(cleanUserAgent(wc.getUserAgent()));

  const entry = { view, status: "loading", retryTimer: null };
  slotViews.set(slotCfg.id, entry);

  wc.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if ((parsed.protocol === "https:" || parsed.protocol === "http:") && OAUTH_HOSTS.test(parsed.hostname)) {
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            width: 500,
            height: 660,
            autoHideMenuBar: true,
            backgroundColor: "#09090b",
            title: `${slotCfg.name} — Login`,
            webPreferences: {
              partition,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true
            }
          }
        };
      }
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        shell.openExternal(url).catch(() => {});
      }
    } catch {
      // URL inválida
    }
    return { action: "deny" };
  });

  wc.on("focus", () => {
    if (activeSlotId !== slotCfg.id) {
      activeSlotId = slotCfg.id;
      syncAudioModes();
      applyFrameRates();
      pushState();
    }
  });

  wc.on("did-start-loading", () => {
    entry.status = "loading";
    pushState();
  });

  wc.on("did-finish-load", () => {
    entry.status = "online";
    wc.setZoomFactor(slotCfg.zoom);
    syncAudioModes();
    applyFrameRates();
    pushState();
  });

  wc.on("did-fail-load", (_ev, errorCode, _desc, _url, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    entry.status = "offline";
    pushState();
    if (cfg.autoReconnect && !entry.retryTimer) {
      entry.retryTimer = setTimeout(() => {
        entry.retryTimer = null;
        if (!wc.isDestroyed()) wc.reload();
      }, 10000);
      entry.retryTimer.unref();
    }
  });

  wc.on("render-process-gone", () => {
    entry.status = "crashed";
    pushState();
    if (cfg.autoReconnect) {
      setTimeout(() => {
        if (!wc.isDestroyed()) wc.reload();
      }, 3000);
    }
  });

  wc.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || !input.alt) return;
    if (input.key === "0") {
      event.preventDefault();
      setLayout("grid");
    } else if (input.key.toLowerCase() === "m") {
      event.preventDefault();
      setLayout("main", activeSlotId);
    } else if (["1", "2", "3", "4"].includes(input.key)) {
      event.preventDefault();
      const id = Number(input.key);
      if (input.shift) {
        // Alt+Shift+1..4 coloca aquela conta como Principal no modo Main
        setLayout("main", id);
      } else {
        setLayout("focus", id);
      }
    }
  });

  win.contentView.addChildView(view);
  syncAudioModes();
  wc.loadURL(cfg.url).catch(() => {});
}

function destroySlotView(slotId) {
  const entry = slotViews.get(slotId);
  if (!entry) return;
  if (entry.retryTimer) clearTimeout(entry.retryTimer);
  try {
    win.contentView.removeChildView(entry.view);
    entry.view.webContents.close({ waitForBeforeUnload: false });
  } catch {
    // Já fechado
  }
  slotViews.delete(slotId);
}

async function trimMemory() {
  const tasks = [];
  for (const s of cfg.slots) {
    const ses = session.fromPartition(`persist:poke-slot-${s.id}`, { cache: true });
    tasks.push(ses.clearCache().catch(() => {}));
    const entry = slotViews.get(s.id);
    if (entry && !entry.view.webContents.isDestroyed()) {
      entry.view.webContents.clearHistory();
      tasks.push(
        entry.view.webContents
          .executeJavaScript("if (typeof gc === 'function') gc();", true)
          .catch(() => {})
      );
    }
  }
  if (global.gc) {
    try { global.gc(); } catch {}
  }
  await Promise.all(tasks);
  computeRamMb();
  pushState();
  return ramMb;
}

function setLayout(layout, slotId) {
  if (["grid", "main", "columns", "focus"].includes(layout)) {
    cfg.layout = layout;
  }
  if (slotId && [1, 2, 3, 4].includes(slotId)) {
    const slot = cfg.slots.find((s) => s.id === slotId);
    if (slot && !slot.enabled) {
      slot.enabled = true;
      createSlotView(slot);
    }
    cfg.focusedSlot = slotId;
    activeSlotId = slotId;
  }
  syncAudioModes();
  configStore.saveSoon();
  layoutViews();
  pushState();
}

function applyProfile(profileId) {
  const prof = cfg.profiles.find((p) => p.id === profileId);
  if (!prof) return;
  cfg.activeProfileId = prof.id;
  cfg.layout = prof.layout;
  cfg.ecoMode = prof.ecoMode;

  for (const slot of cfg.slots) {
    const wantEnabled = prof.activeSlots.includes(slot.id);
    slot.enabled = wantEnabled;
    if (wantEnabled) {
      createSlotView(slot);
    } else {
      destroySlotView(slot.id);
    }
  }

  if (prof.activeSlots.length > 0 && !prof.activeSlots.includes(cfg.focusedSlot)) {
    cfg.focusedSlot = prof.activeSlots[0];
    activeSlotId = cfg.focusedSlot;
  }

  syncAudioModes();
  configStore.saveSoon();
  layoutViews();
  setTimeout(() => {
    computeRamMb();
    pushState();
  }, 500);
  pushState();
}

function toggleSlotEnabled(slotId) {
  const slot = cfg.slots.find((s) => s.id === slotId);
  if (!slot) return;
  slot.enabled = !slot.enabled;
  if (slot.enabled) {
    createSlotView(slot);
  } else {
    destroySlotView(slot.id);
  }
  syncAudioModes();
  configStore.saveSoon();
  layoutViews();
  setTimeout(() => {
    computeRamMb();
    pushState();
  }, 500);
}

function setSlotZoom(slotId, zoomFactor) {
  const slot = cfg.slots.find((s) => s.id === slotId);
  if (!slot) return;
  slot.zoom = Math.round(Math.min(1.5, Math.max(0.4, zoomFactor)) * 100) / 100;
  const entry = slotViews.get(slotId);
  if (entry && !entry.view.webContents.isDestroyed()) {
    entry.view.webContents.setZoomFactor(slot.zoom);
  }
  configStore.saveSoon();
  pushState();
}

// ============================================================================
// 4. MENUS DE CONTEXTO MINIMALISTAS (Layouts, Perfis, Contas e Configurações)
// ============================================================================
function showLayoutMenu() {
  if (!win || win.isDestroyed()) return;
  const menu = Menu.buildFromTemplate([
    {
      label: "Grade Adaptativa (1 a 4 contas) — Alt+0",
      type: "radio",
      checked: cfg.layout === "grid",
      click: () => setLayout("grid")
    },
    {
      label: "Principal + Alts na Lateral — Alt+M",
      type: "radio",
      checked: cfg.layout === "main",
      click: () => setLayout("main", activeSlotId)
    },
    {
      label: "Colunas Lado a Lado (Ultrawide)",
      type: "radio",
      checked: cfg.layout === "columns",
      click: () => setLayout("columns")
    },
    {
      label: "Foco Tela Cheia — Alt+1..4",
      type: "radio",
      checked: cfg.layout === "focus",
      click: () => setLayout("focus", activeSlotId)
    },
    { type: "separator" },
    {
      label: "Conta no Palco Principal",
      submenu: cfg.slots.map((s) => ({
        label: `${s.id}. ${s.name}${s.enabled ? "" : " (Fechada)"}`,
        type: "radio",
        checked: cfg.focusedSlot === s.id,
        click: () => setLayout("main", s.id)
      }))
    },
    {
      label: "Largura do Palco Principal",
      submenu: [
        { label: "60% Principal / 40% Alts", type: "radio", checked: cfg.mainSplit === 0.6, click: () => { cfg.mainSplit = 0.6; configStore.saveSoon(); layoutViews(); } },
        { label: "68% Principal / 32% Alts (Padrão)", type: "radio", checked: cfg.mainSplit === 0.68, click: () => { cfg.mainSplit = 0.68; configStore.saveSoon(); layoutViews(); } },
        { label: "75% Principal / 25% Alts", type: "radio", checked: cfg.mainSplit === 0.75, click: () => { cfg.mainSplit = 0.75; configStore.saveSoon(); layoutViews(); } }
      ]
    }
  ]);
  menu.popup({ window: win });
}

function showProfilesMenu() {
  if (!win || win.isDestroyed()) return;
  const builtinIds = new Set(["quad-2x2", "quad-main", "trio-main", "duo-side", "solo-main"]);

  const items = cfg.profiles.map((p) => ({
    label: `${p.name}  [${p.activeSlots.length}c]`,
    type: "radio",
    checked: cfg.activeProfileId === p.id,
    click: () => applyProfile(p.id)
  }));

  const customProfiles = cfg.profiles.filter((p) => !builtinIds.has(p.id));
  const extra = [
    { type: "separator" },
    {
      label: "Salvar configuração atual como novo Perfil...",
      click: () => {
        if (topbarView && !topbarView.webContents.isDestroyed()) {
          topbarView.webContents.send("pq:prompt-profile");
        }
      }
    }
  ];

  if (customProfiles.length > 0) {
    extra.push({
      label: "Excluir Perfil salvo",
      submenu: customProfiles.map((p) => ({
        label: p.name,
        click: () => {
          cfg.profiles = cfg.profiles.filter((item) => item.id !== p.id);
          configStore.saveSoon();
          pushState();
        }
      }))
    });
  }

  extra.push(
    { type: "separator" },
    {
      label: "Atalho rápido de quantidade",
      submenu: [
        { label: "Abrir apenas 1 conta (Conta 1)", click: () => applyProfile("solo-main") },
        { label: "Abrir apenas 2 contas (1 e 2)", click: () => applyProfile("duo-side") },
        { label: "Abrir apenas 3 contas (1, 2 e 3)", click: () => applyProfile("trio-main") },
        { label: "Abrir todas as 4 contas", click: () => applyProfile("quad-2x2") }
      ]
    }
  );

  Menu.buildFromTemplate([...items, ...extra]).popup({ window: win });
}

function showSettingsMenu() {
  if (!win || win.isDestroyed()) return;
  const menu = Menu.buildFromTemplate([
    {
      label: "Controle de Áudio",
      submenu: [
        {
          label: "Manual por conta",
          type: "radio",
          checked: cfg.audioMode === "manual",
          click: () => { cfg.audioMode = "manual"; syncAudioModes(); configStore.saveSoon(); pushState(); }
        },
        {
          label: "Som automático apenas na conta focada",
          type: "radio",
          checked: cfg.audioMode === "active-only",
          click: () => { cfg.audioMode = "active-only"; syncAudioModes(); configStore.saveSoon(); pushState(); }
        },
        {
          label: "Silenciar todas as contas",
          type: "radio",
          checked: cfg.audioMode === "mute-all",
          click: () => { cfg.audioMode = "mute-all"; syncAudioModes(); configStore.saveSoon(); pushState(); }
        }
      ]
    },
    {
      label: "Formato para 3 Contas na Grade",
      submenu: [
        {
          label: "1 Grande à Esquerda + 2 à Direita",
          type: "radio",
          checked: cfg.trioStyle === "main-left",
          click: () => { cfg.trioStyle = "main-left"; configStore.saveSoon(); layoutViews(); }
        },
        {
          label: "2 no Topo + 1 Larga na Base",
          type: "radio",
          checked: cfg.trioStyle === "top-two",
          click: () => { cfg.trioStyle = "top-two"; configStore.saveSoon(); layoutViews(); }
        },
        {
          label: "3 Colunas Verticais Iguais",
          type: "radio",
          checked: cfg.trioStyle === "columns",
          click: () => { cfg.trioStyle = "columns"; configStore.saveSoon(); layoutViews(); }
        }
      ]
    },
    {
      label: "Formato para 2 Contas na Grade",
      submenu: [
        {
          label: "Lado a Lado (Esquerda | Direita)",
          type: "radio",
          checked: cfg.duoStyle === "side-by-side",
          click: () => { cfg.duoStyle = "side-by-side"; configStore.saveSoon(); layoutViews(); }
        },
        {
          label: "Empilhadas (Cima / Baixo)",
          type: "radio",
          checked: cfg.duoStyle === "stacked",
          click: () => { cfg.duoStyle = "stacked"; configStore.saveSoon(); layoutViews(); }
        }
      ]
    },
    { type: "separator" },
    {
      label: "Limpeza Automática de RAM",
      submenu: [
        { label: "A cada 10 minutos", type: "radio", checked: cfg.autoTrimMinutes === 10, click: () => { cfg.autoTrimMinutes = 10; configStore.saveSoon(); scheduleAutoTrim(); } },
        { label: "A cada 15 minutos (Padrão)", type: "radio", checked: cfg.autoTrimMinutes === 15, click: () => { cfg.autoTrimMinutes = 15; configStore.saveSoon(); scheduleAutoTrim(); } },
        { label: "A cada 30 minutos", type: "radio", checked: cfg.autoTrimMinutes === 30, click: () => { cfg.autoTrimMinutes = 30; configStore.saveSoon(); scheduleAutoTrim(); } },
        { label: "Desativada", type: "radio", checked: cfg.autoTrimMinutes === 0, click: () => { cfg.autoTrimMinutes = 0; configStore.saveSoon(); scheduleAutoTrim(); } }
      ]
    },
    {
      label: "Auto-reconectar se cair internet",
      type: "checkbox",
      checked: cfg.autoReconnect,
      click: () => { cfg.autoReconnect = !cfg.autoReconnect; configStore.saveSoon(); }
    },
    {
      label: "Minimizar para bandeja ao clicar no X",
      type: "checkbox",
      checked: cfg.closeToTray,
      click: () => { cfg.closeToTray = !cfg.closeToTray; configStore.saveSoon(); }
    },
    { type: "separator" },
    {
      label: "Aplicar mesmo Zoom em todas as contas",
      submenu: [0.5, 0.65, 0.75, 0.85, 1.0].map((z) => ({
        label: `${Math.round(z * 100)}% em todas`,
        click: () => {
          for (const s of cfg.slots) setSlotZoom(s.id, z);
        }
      }))
    },
    {
      label: "Abrir pasta de dados locais (D:\\)",
      click: () => shell.openPath(DATA_DIR)
    },
    { type: "separator" },
    {
      label: "Encerrar PokeQuad completamente",
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  menu.popup({ window: win });
}

function showSlotContextMenu(slotId) {
  const slot = cfg.slots.find((s) => s.id === slotId);
  if (!slot || !win || win.isDestroyed()) return;

  const isFocused = cfg.layout === "focus" && cfg.focusedSlot === slot.id;
  const entry = slotViews.get(slot.id);

  const menu = Menu.buildFromTemplate([
    {
      label: slot.enabled ? "Fechar conta (Liberar ~180 MB de RAM)" : "Abrir / Iniciar esta conta",
      click: () => toggleSlotEnabled(slot.id)
    },
    { type: "separator" },
    {
      label: isFocused ? "Voltar para Grade (Alt+0)" : `Focar tela cheia (Alt+${slot.id})`,
      enabled: slot.enabled,
      click: () => setLayout(isFocused ? "grid" : "focus", slot.id)
    },
    {
      label: `Colocar como Principal no Layout Main (Alt+Shift+${slot.id})`,
      enabled: slot.enabled,
      click: () => setLayout("main", slot.id)
    },
    {
      label: "Renomear conta...",
      click: () => {
        if (topbarView && !topbarView.webContents.isDestroyed()) {
          topbarView.webContents.send("pq:start-rename", slot.id);
        }
      }
    },
    { type: "separator" },
    {
      label: slot.muted ? "Ativar áudio desta conta" : "Silenciar áudio desta conta",
      enabled: slot.enabled && cfg.audioMode === "manual",
      click: () => {
        slot.muted = !slot.muted;
        syncAudioModes();
        configStore.saveSoon();
        pushState();
      }
    },
    {
      label: `Zoom (${Math.round(slot.zoom * 100)}%)`,
      enabled: slot.enabled,
      submenu: [0.5, 0.65, 0.75, 0.85, 1.0, 1.15].map((z) => ({
        label: `${Math.round(z * 100)}%`,
        type: "radio",
        checked: Math.abs(slot.zoom - z) < 0.03,
        click: () => setSlotZoom(slot.id, z)
      }))
    },
    {
      label: "Recarregar página",
      enabled: Boolean(slot.enabled && entry),
      click: () => {
        if (entry && !entry.view.webContents.isDestroyed()) entry.view.webContents.reload();
      }
    },
    {
      label: "Inspecionar (DevTools)",
      enabled: Boolean(slot.enabled && entry),
      click: () => {
        if (entry && !entry.view.webContents.isDestroyed()) {
          entry.view.webContents.openDevTools({ mode: "detach" });
        }
      }
    }
  ]);

  menu.popup({ window: win });
}

function showFromTray() {
  if (!win || win.isDestroyed()) return;
  inTrayMode = false;
  win.setSkipTaskbar(false);
  win.show();
  win.focus();
  applyFrameRates();
  pushState();
}

function hideToTray() {
  if (!win || win.isDestroyed()) return;
  inTrayMode = true;
  win.hide();
  win.setSkipTaskbar(true);
  applyFrameRates();
  trimMemory().catch(() => {});
}

function setupTray(icon) {
  const trayImg = typeof icon === "string"
    ? nativeImage.createFromPath(icon).resize({ width: 16, height: 16 })
    : icon.resize({ width: 16, height: 16 });
  tray = new Tray(trayImg);
  tray.setToolTip("PokeQuad Deck");
  const menu = Menu.buildFromTemplate([
    { label: "Mostrar janela", click: () => showFromTray() },
    {
      label: "Grade Adaptativa",
      click: () => {
        showFromTray();
        setLayout("grid");
      }
    },
    {
      label: "Limpar cache de RAM",
      click: () => trimMemory()
    },
    { type: "separator" },
    {
      label: "Sair completamente",
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
  tray.on("click", () => (win.isVisible() ? hideToTray() : showFromTray()));
}

function registerIpc() {
  ipcMain.handle("pq:get-state", () => {
    computeRamMb();
    return buildState();
  });

  ipcMain.handle("pq:set-layout", (_ev, { layout, slotId }) => {
    setLayout(layout, slotId);
    return buildState();
  });

  ipcMain.handle("pq:cycle-layout", () => {
    const next = cfg.layout === "grid" ? "main" : "grid";
    setLayout(next, activeSlotId);
    return buildState();
  });

  ipcMain.handle("pq:layout-menu", () => {
    showLayoutMenu();
  });

  ipcMain.handle("pq:profiles-menu", () => {
    showProfilesMenu();
  });

  ipcMain.handle("pq:save-profile", (_ev, { name }) => {
    const clean = typeof name === "string" ? name.trim().slice(0, 28) : "";
    if (!clean) return buildState();
    const activeIds = cfg.slots.filter((s) => s.enabled).map((s) => s.id);
    const id = `custom-${crypto.randomBytes(4).toString("hex")}`;
    cfg.profiles.push({
      id,
      name: clean,
      activeSlots: activeIds.length ? activeIds : [1],
      layout: cfg.layout,
      ecoMode: cfg.ecoMode
    });
    cfg.activeProfileId = id;
    configStore.saveSoon();
    pushState();
    return buildState();
  });

  ipcMain.handle("pq:settings-menu", () => {
    showSettingsMenu();
  });

  ipcMain.handle("pq:toggle-slot", (_ev, { slotId }) => {
    toggleSlotEnabled(slotId);
    return buildState();
  });

  ipcMain.handle("pq:reload-slot", (_ev, { slotId }) => {
    const entry = slotViews.get(slotId);
    if (entry && !entry.view.webContents.isDestroyed()) {
      entry.view.webContents.reload();
    }
    return buildState();
  });

  ipcMain.handle("pq:reload-all", () => {
    for (const entry of slotViews.values()) {
      if (!entry.view.webContents.isDestroyed()) entry.view.webContents.reload();
    }
    return buildState();
  });

  ipcMain.handle("pq:toggle-mute", (_ev, { slotId }) => {
    const slot = cfg.slots.find((s) => s.id === slotId);
    if (!slot) return buildState();
    cfg.audioMode = "manual";
    slot.muted = !slot.muted;
    syncAudioModes();
    configStore.saveSoon();
    pushState();
    return buildState();
  });

  ipcMain.handle("pq:adjust-zoom", (_ev, { slotId, delta }) => {
    const slot = cfg.slots.find((s) => s.id === slotId);
    if (slot) setSlotZoom(slot.id, slot.zoom + delta);
    return buildState();
  });

  ipcMain.handle("pq:rename-slot", (_ev, { slotId, name }) => {
    const slot = cfg.slots.find((s) => s.id === slotId);
    if (slot && typeof name === "string" && name.trim()) {
      slot.name = name.trim().slice(0, 20);
      configStore.saveSoon();
      pushState();
    }
    return buildState();
  });

  ipcMain.handle("pq:slot-menu", (_ev, { slotId }) => {
    showSlotContextMenu(slotId);
  });

  ipcMain.handle("pq:toggle-eco", () => {
    cfg.ecoMode = !cfg.ecoMode;
    configStore.saveSoon();
    applyFrameRates();
    pushState();
    return buildState();
  });

  ipcMain.handle("pq:trim-ram", async () => {
    await trimMemory();
    return buildState();
  });

  ipcMain.handle("pq:hide-to-tray", () => {
    hideToTray();
    return buildState();
  });

  ipcMain.handle("pq:win-minimize", () => {
    if (win && !win.isDestroyed()) win.minimize();
  });

  ipcMain.handle("pq:win-maximize", () => {
    if (!win || win.isDestroyed()) return buildState();
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    pushState();
    return buildState();
  });

  ipcMain.handle("pq:win-close", () => {
    if (!win || win.isDestroyed()) return;
    if (cfg.closeToTray) hideToTray();
    else {
      isQuitting = true;
      app.quit();
    }
  });
}

app.on("second-instance", () => {
  showFromTray();
});

app.whenReady().then(() => {
  app.setAppUserModelId("com.pokequad.deck");
  Menu.setApplicationMenu(null);
  cfg = configStore.load();
  app.userAgentFallback = cleanUserAgent(app.userAgentFallback);

  psBlockerId = powerSaveBlocker.start("prevent-app-suspension");

  const icoPath = path.join(ROOT_DIR, "assets", "pokequad.ico");
  const appIcon = fs.existsSync(icoPath) ? icoPath : createAppIcon(64);
  registerIpc();

  win = new BaseWindow({
    width: cfg.window.width,
    height: cfg.window.height,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    title: "PokeQuad Deck",
    backgroundColor: "#18181b",
    icon: appIcon,
    show: !IS_SMOKE
  });

  if (cfg.window.maximized && !IS_SMOKE) {
    win.maximize();
  }

  topbarView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "topbar.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });
  topbarView.setBackgroundColor("#09090b");
  win.contentView.addChildView(topbarView);
  topbarView.webContents.loadFile(path.join(__dirname, "..", "renderer", "topbar.html"));

  for (const slot of cfg.slots) {
    if (slot.enabled) createSlotView(slot);
  }

  layoutViews();
  if (!IS_SMOKE) setupTray(appIcon);

  win.on("resize", () => {
    layoutViews();
    if (!win.isMaximized()) {
      const [w, h] = win.getSize();
      cfg.window.width = w;
      cfg.window.height = h;
      cfg.window.maximized = false;
      configStore.saveSoon();
    }
    pushState();
  });

  win.on("maximize", () => {
    cfg.window.maximized = true;
    configStore.saveSoon();
    layoutViews();
    pushState();
  });

  win.on("unmaximize", () => {
    cfg.window.maximized = false;
    configStore.saveSoon();
    layoutViews();
    pushState();
  });

  win.on("close", (ev) => {
    if (!isQuitting && cfg.closeToTray && !IS_SMOKE) {
      ev.preventDefault();
      hideToTray();
      return;
    }
    configStore.flush();
  });

  metricsTimer = setInterval(() => {
    if (!inTrayMode) {
      computeRamMb();
      pushState();
    }
  }, 5000);
  metricsTimer.unref();

  scheduleAutoTrim();

  if (IS_SMOKE) {
    setTimeout(async () => {
      computeRamMb();
      const report = {
        ok: true,
        url: POKEIDLE_URL,
        ramMb,
        processCount: app.getAppMetrics().length,
        slots: buildState().slots.map((s) => ({ id: s.id, status: s.status }))
      };
      console.log("SMOKE_REPORT=" + JSON.stringify(report));
      isQuitting = true;
      app.quit();
    }, 4500);
  }
});

app.on("before-quit", () => {
  isQuitting = true;
  if (psBlockerId !== null && powerSaveBlocker.isStarted(psBlockerId)) {
    powerSaveBlocker.stop(psBlockerId);
  }
  configStore.flush();
});
