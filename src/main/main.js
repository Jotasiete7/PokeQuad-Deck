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
  powerSaveBlocker
} = require("electron");
const { ConfigStore, POKEIDLE_URL } = require("./config");
const { createAppIcon } = require("./icon");

// ============================================================================
// 1. DIRETÓRIO PORTÁTIL EM D:\ (Zero arquivos salvos no drive C:)
// ============================================================================
const ROOT_DIR = path.resolve(__dirname, "..", "..");
const DATA_DIR = path.join(ROOT_DIR, "dados");
fs.mkdirSync(DATA_DIR, { recursive: true });

app.setPath("userData", DATA_DIR);
app.setPath("sessionData", path.join(DATA_DIR, "session"));
app.setPath("logs", path.join(DATA_DIR, "logs"));
app.setPath("crashDumps", path.join(DATA_DIR, "crashes"));

// ============================================================================
// 2. OTIMIZAÇÕES AGRESSIVAS DE RAM / CHROMIUM / V8 (Aplicadas antes do boot)
// ============================================================================
// Teto de 192 MB no heap V8 por aba para forçar GC cedo e impedir vazamentos
app.commandLine.appendSwitch("js-flags", "--max-old-space-size=192 --optimize-for-size");
// Limita caches em disco/mídia para não inflar buffers em memória
app.commandLine.appendSwitch("disk-cache-size", String(20 * 1024 * 1024));
app.commandLine.appendSwitch("media-cache-size", String(4 * 1024 * 1024));
app.commandLine.appendSwitch("renderer-process-limit", "5");
// Impede que o Windows/Chromium congele timers do jogo idle em background
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
// Desativa subsistemas pesados desnecessários (SpareRenderer economiza ~80 MB sozinho)
app.commandLine.appendSwitch(
  "disable-features",
  [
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

const IS_SMOKE = process.argv.includes("--smoke-test");

if (!IS_SMOKE && !app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const TOPBAR_HEIGHT = 40;
const GAP = 2;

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

// Hosts permitidos para abrir popup de login OAuth dentro da própria partição da conta
const OAUTH_HOSTS = /(^|\.)(pokeidle\.io|accounts\.google\.com|discord\.com|steamcommunity\.com|appleid\.apple\.com|facebook\.com)$/i;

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
        totalKb += m.memory.privateBytes || m.memory.workingSetSize || 0;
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
      fps = 1; // Minimizado na bandeja: apenas 1 FPS, timers JS seguem 100% ativos
    } else if (cfg.layout === "focus" && cfg.focusedSlot !== s.id) {
      fps = 1; // Oculto atrás da aba focada
    } else if (cfg.ecoMode) {
      fps = activeSlotId === s.id ? 12 : 4; // Modo Eco: fluido no foco, econômico nos demais
    } else {
      fps = activeSlotId === s.id ? 30 : 12; // Modo Normal
    }

    try {
      entry.view.webContents.setFrameRate(fps);
    } catch {
      // Ignora se webContents ainda estiver inicializando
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
        // Re-adiciona no topo do Z-order ocupando toda a área útil
        win.contentView.addChildView(entry.view);
        entry.view.setBounds({ x: 0, y: areaY, width: contentW, height: areaH });
        entry.view.setVisible(true);
      } else {
        // Mantém vivo em tamanho mínimo no fundo para não congelar requestAnimationFrame
        entry.view.setBounds({ x: 0, y: areaY, width: 320, height: 240 });
        entry.view.setVisible(false);
      }
    }
    // Garante topbar sempre acima
    if (topbarView) win.contentView.addChildView(topbarView);
    applyFrameRates();
    return;
  }

  // Layout Grade 2x2 (4 quadrantes simétricos)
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

  // Desativa pré-carregamentos e verificações ortográficas para economizar RAM por partição
  ses.setSpellCheckerEnabled(false);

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

  view.setBackgroundColor("#0d0f17");
  const wc = view.webContents;
  wc.setUserAgent(cleanUserAgent(wc.getUserAgent()));
  wc.setAudioMuted(slotCfg.muted);

  const entry = { view, status: "loading", retryTimer: null };
  slotViews.set(slotCfg.id, entry);

  // Gerencia popups de login (Google/Discord OAuth) dentro da mesma partição da conta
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
      // Ignora URL inválida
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
    if (!isMainFrame || errorCode === -3) return; // -3 = ERR_ABORTED normal
    entry.status = "offline";
    pushState();
    // Auto-reconexão em 10s se a internet oscilar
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

  // Atalhos rápidos mesmo quando o foco do teclado está dentro do jogo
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
    }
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
    ? require("electron").nativeImage.createFromPath(icon).resize({ width: 16, height: 16 })
    : icon.resize({ width: 16, height: 16 });
  tray = new Tray(trayImg);
  tray.setToolTip("PokeQuad Deck — 4 Contas Ativas");
  const menu = Menu.buildFromTemplate([
    { label: "Abrir PokeQuad Deck", click: () => showFromTray() },
    {
      label: "Grade 2x2",
      click: () => {
        showFromTray();
        setLayout("grid");
      }
    },
    {
      label: "Limpar Cache de RAM Agora",
      click: () => trimMemory()
    },
    { type: "separator" },
    {
      label: "Encerrar Tudo",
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
    const slot = cfg.slots.find((s) => s.id === slotId);
    if (!slot) return buildState();
    slot.enabled = !slot.enabled;
    if (slot.enabled) {
      createSlotView(slot);
    } else {
      // Destrói o processo renderer da conta pausada, liberando 100% da RAM dela
      destroySlotView(slot.id);
    }
    configStore.saveSoon();
    layoutViews();
    setTimeout(() => {
      computeRamMb();
      pushState();
    }, 600);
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
    if (!slot) return buildState();
    slot.zoom = Math.round(Math.min(1.5, Math.max(0.5, slot.zoom + delta)) * 100) / 100;
    const entry = slotViews.get(slotId);
    if (entry && !entry.view.webContents.isDestroyed()) {
      entry.view.webContents.setZoomFactor(slot.zoom);
    }
    configStore.saveSoon();
    pushState();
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
}

app.on("second-instance", () => {
  showFromTray();
});

app.whenReady().then(() => {
  app.setAppUserModelId("com.pokequad.deck");
  Menu.setApplicationMenu(null);
  cfg = configStore.load();
  app.userAgentFallback = cleanUserAgent(app.userAgentFallback);

  // Impede que o Windows suspenda os loops JS das 4 contas quando em segundo plano
  psBlockerId = powerSaveBlocker.start("prevent-app-suspension");

  const icoPath = path.join(ROOT_DIR, "assets", "pokequad.ico");
  const appIcon = fs.existsSync(icoPath) ? icoPath : createAppIcon(64);
  registerIpc();

  win = new BaseWindow({
    width: cfg.window.width,
    height: cfg.window.height,
    minWidth: 900,
    minHeight: 600,
    title: "PokeQuad Deck",
    backgroundColor: "#090b10",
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
  topbarView.setBackgroundColor("#11141f");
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
  });

  win.on("maximize", () => {
    cfg.window.maximized = true;
    configStore.saveSoon();
    layoutViews();
  });

  win.on("unmaximize", () => {
    cfg.window.maximized = false;
    configStore.saveSoon();
    layoutViews();
  });

  win.on("close", (ev) => {
    if (!isQuitting && cfg.closeToTray && !IS_SMOKE) {
      ev.preventDefault();
      hideToTray();
      return;
    }
    configStore.flush();
  });

  // Atualiza indicador de RAM a cada 5s
  metricsTimer = setInterval(() => {
    if (!inTrayMode) {
      computeRamMb();
      pushState();
    }
  }, 5000);
  metricsTimer.unref();

  // Limpeza automática de cache a cada 15 min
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
    }, 6500);
  }
});

app.on("before-quit", () => {
  isQuitting = true;
  if (psBlockerId !== null && powerSaveBlocker.isStarted(psBlockerId)) {
    powerSaveBlocker.stop(psBlockerId);
  }
  configStore.flush();
});
