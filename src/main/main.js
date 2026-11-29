"use strict";

const path = require("node:path");
const fs = require("node:fs");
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
// CRUCIAL: Desativa criação de processos extras de ~100MB para iframes (ex: Turnstile/embeds)
// As 4 contas continuam 100% isoladas em suas próprias partições persist:poke-slot-1..4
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
        // workingSetSize inclui DLLs compartilhadas do Windows (~45MB por processo);
        // descontar a fatia compartilhada aproxima do "Conjunto de trabalho privado" do Gerenciador de Tarefas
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

function buildState() {
  return {
    layout: cfg.layout,
    focusedSlot: cfg.focusedSlot,
    activeSlotId,
    ecoMode: cfg.ecoMode,
    maximized: win && !win.isDestroyed() ? win.isMaximized() : false,
    ramMb,
    slots: cfg.slots.map((s) => {
      const runtime = slotViews.get(s.id);
      return {
        ...s,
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
      // Ignora durante boot inicial
    }
  }
}

function layoutViews() {
  if (!win || win.isDestroyed()) return;
  const [contentW, contentH] = win.getContentSize();

  if (topbarView) {
    topbarView.setBounds({ x: 0, y: 0, width: contentW, height: TOPBAR_HEIGHT });
  }

  const areaY = TOPBAR_HEIGHT;
  const areaH = Math.max(100, contentH - TOPBAR_HEIGHT);
  const enabledSlots = cfg.slots.filter((s) => s.enabled && slotViews.has(s.id));

  if (cfg.layout === "focus") {
    const targetId = slotViews.has(cfg.focusedSlot)
      ? cfg.focusedSlot
      : enabledSlots[0]?.id || 1;

    for (const s of cfg.slots) {
      const entry = slotViews.get(s.id);
      if (!entry) continue;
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

  const halfW = Math.floor((contentW - GAP) / 2);
  const halfH = Math.floor((areaH - GAP) / 2);
  const rects = [
    { x: 0, y: areaY, width: halfW, height: halfH },
    { x: halfW + GAP, y: areaY, width: contentW - halfW - GAP, height: halfH },
    { x: 0, y: areaY + halfH + GAP, width: halfW, height: areaH - halfH - GAP },
    { x: halfW + GAP, y: areaY + halfH + GAP, width: contentW - halfW - GAP, height: areaH - halfH - GAP }
  ];

  cfg.slots.forEach((s, idx) => {
    const entry = slotViews.get(s.id);
    if (!entry) return;
    entry.view.setVisible(true);
    entry.view.setBounds(rects[idx]);
  });

  if (topbarView) win.contentView.addChildView(topbarView);
  applyFrameRates();
}

function createSlotView(slotCfg) {
  if (slotViews.has(slotCfg.id)) return;

  const partition = `persist:poke-slot-${slotCfg.id}`;
  const ses = session.fromPartition(partition, { cache: true });
  ses.setSpellCheckerEnabled(false);

  // Bloqueia apenas trackers de anúncio/analytics (Google Tag/Meta Pixel) para poupar RAM nas 4 abas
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
  wc.setAudioMuted(slotCfg.muted);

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
    wc.setAudioMuted(slotCfg.muted);
    applyFrameRates();
    pushState();
  });

  wc.on("did-fail-load", (_ev, errorCode, _desc, _url, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    entry.status = "offline";
    pushState();
    if (!entry.retryTimer) {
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
    setTimeout(() => {
      if (!wc.isDestroyed()) wc.reload();
    }, 3000);
  });

  wc.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || !input.alt) return;
    if (input.key === "0") {
      event.preventDefault();
      setLayout("grid");
    } else if (["1", "2", "3", "4"].includes(input.key)) {
      event.preventDefault();
      setLayout("focus", Number(input.key));
    }
  });

  win.contentView.addChildView(view);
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
    // Ignora se já fechado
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
  cfg.layout = layout === "focus" ? "focus" : "grid";
  if (slotId && [1, 2, 3, 4].includes(slotId)) {
    cfg.focusedSlot = slotId;
    activeSlotId = slotId;
  }
  configStore.saveSoon();
  layoutViews();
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
  slot.zoom = Math.round(Math.min(1.5, Math.max(0.5, zoomFactor)) * 100) / 100;
  const entry = slotViews.get(slotId);
  if (entry && !entry.view.webContents.isDestroyed()) {
    entry.view.webContents.setZoomFactor(slot.zoom);
  }
  configStore.saveSoon();
  pushState();
}

function showSlotContextMenu(slotId) {
  const slot = cfg.slots.find((s) => s.id === slotId);
  if (!slot || !win || win.isDestroyed()) return;

  const isFocused = cfg.layout === "focus" && cfg.focusedSlot === slot.id;
  const entry = slotViews.get(slot.id);

  const menu = Menu.buildFromTemplate([
    {
      label: isFocused ? "Voltar para Grade 2×2 (Alt+0)" : `Expandir ${slot.name} (Alt+${slot.id})`,
      enabled: slot.enabled,
      click: () => setLayout(isFocused ? "grid" : "focus", slot.id)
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
      enabled: slot.enabled,
      click: () => {
        slot.muted = !slot.muted;
        if (entry && !entry.view.webContents.isDestroyed()) {
          entry.view.webContents.setAudioMuted(slot.muted);
        }
        configStore.saveSoon();
        pushState();
      }
    },
    {
      label: `Zoom (${Math.round(slot.zoom * 100)}%)`,
      enabled: slot.enabled,
      submenu: [0.65, 0.75, 0.85, 1.0, 1.15].map((z) => ({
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
    { type: "separator" },
    {
      label: slot.enabled ? "Pausar conta (Liberar RAM)" : "Iniciar conta",
      click: () => toggleSlotEnabled(slot.id)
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
      label: "Grade 2×2",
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
    slot.muted = !slot.muted;
    const entry = slotViews.get(slotId);
    if (entry && !entry.view.webContents.isDestroyed()) {
      entry.view.webContents.setAudioMuted(slot.muted);
    }
    configStore.saveSoon();
    pushState();
    return buildState();
  });

  ipcMain.handle("pq:adjust-zoom", (_ev, { slotId, delta }) => {
    const slot = cfg.slots.find((s) => s.id === slotId);
    if (slot) setSlotZoom(slotId, slot.zoom + delta);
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

  // Janela sem borda legada do Windows — visual integrado ultra-minimalista dark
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

  autoTrimTimer = setInterval(() => {
    trimMemory().catch(() => {});
  }, cfg.autoTrimMinutes * 60 * 1000);
  autoTrimTimer.unref();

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
    }, 5500);
  }
});

app.on("before-quit", () => {
  isQuitting = true;
  if (psBlockerId !== null && powerSaveBlocker.isStarted(psBlockerId)) {
    powerSaveBlocker.stop(psBlockerId);
  }
  configStore.flush();
});
