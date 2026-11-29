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
  clipboard,
  globalShortcut,
  powerMonitor,
  nativeImage,
  powerSaveBlocker
} = require("electron");
const { ConfigStore, POKEIDLE_URL } = require("./config");
const { createAppIcon } = require("./icon");
const { WatcherEngine } = require("./watchers");
const { CredentialVault } = require("./vault");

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
const vault = new CredentialVault(DATA_DIR);

let cfg = null;
let win = null;
let topbarView = null;
let tray = null;
let trayNormalImg = null;
let trayAlertImg = null;
let watcherEngine = null;

let isQuitting = false;
let inTrayMode = false;
let immersiveF11 = false;
let bossMutedOverride = false;
let activeSlotId = 1;
let psBlockerId = null;
let ramMb = 0;
let metricsTimer = null;
let autoTrimTimer = null;
let ramGuardTimer = null;

/** @type {Map<number, { view: WebContentsView, status: string, startedAt: number, lastFocusAt: number, ramMb: number, retryTimer: NodeJS.Timeout | null }>} */
const slotViews = new Map();

/** @type {Map<number, BaseWindow>} */
const popoutWindows = new Map();

/** @type {Map<number, string>} */
const slotAlerts = new Map();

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

function sendToast(msg) {
  if (topbarView && !topbarView.webContents.isDestroyed()) {
    topbarView.webContents.send("pq:toast", String(msg));
  }
}

// ============================================================================
// 3. MEDIÇÃO REAL DE RAM (Total + Individual por Aba) & AUTO-RAM GUARD
// ============================================================================
function computeRamMb() {
  try {
    const metrics = app.getAppMetrics();
    const pidMap = new Map();
    let totalKb = 0;

    for (const m of metrics) {
      if (m && m.memory) {
        const ws = m.memory.workingSetSize || 0;
        const priv = m.memory.privateBytes || ws;
        const realKb = Math.min(ws, priv);
        totalKb += realKb;
        pidMap.set(m.pid, Math.round(realKb / 1024));
      }
    }

    for (const entry of slotViews.values()) {
      if (!entry.view.webContents.isDestroyed()) {
        const pid = entry.view.webContents.getOSProcessId();
        entry.ramMb = pidMap.get(pid) || 0;
      }
    }

    ramMb = Math.round(totalKb / 1024);
  } catch {
    ramMb = 0;
  }
  return ramMb;
}

function runAutoRamGuard() {
  if (!cfg || !cfg.autoReloadMb || cfg.autoReloadMb <= 0) return;
  computeRamMb();
  const now = Date.now();
  let sysIdleSec = 0;
  try {
    sysIdleSec = powerMonitor.getSystemIdleTime();
  } catch {
    sysIdleSec = 0;
  }

  for (const s of cfg.slots) {
    if (!s.enabled) continue;
    const entry = slotViews.get(s.id);
    if (!entry || entry.status !== "online" || entry.view.webContents.isDestroyed()) continue;

    // Respeita carência mínima de 8 minutos após abrir/recarregar
    if (now - entry.startedAt < 8 * 60 * 1000) continue;
    if (entry.ramMb < cfg.autoReloadMb) continue;

    // Só recicla se o PC estiver ocioso >= 3 min OU se não for a aba ativa há >= 4 min
    const isSlotIdle =
      sysIdleSec >= 180 || (s.id !== activeSlotId && now - entry.lastFocusAt >= 240 * 1000);

    if (isSlotIdle) {
      entry.startedAt = now;
      entry.view.webContents.reload();
      sendToast(`RAM Guard: ${s.name} reciclada (${entry.ramMb} MB)`);
      break; // Recicla apenas 1 conta por ciclo para zero engasgo de CPU
    }
  }
}

function updateTrayIcon() {
  if (!tray) return;
  const hasAlert = slotAlerts.size > 0;
  if (hasAlert && trayAlertImg) {
    tray.setImage(trayAlertImg);
    const details = [...slotAlerts.entries()]
      .map(([id, txt]) => `Conta ${id}: ${txt}`)
      .join(" | ");
    tray.setToolTip(`PokeQuad ALERTA — ${details}`);
  } else if (trayNormalImg) {
    tray.setImage(trayNormalImg);
    tray.setToolTip("PokeQuad Deck");
  }
}

function clearSlotAlert(slotId) {
  if (slotAlerts.delete(slotId)) {
    updateTrayIcon();
    pushState();
  }
}

function syncAudioModes() {
  if (!cfg) return;
  for (const s of cfg.slots) {
    const entry = slotViews.get(s.id);
    if (!entry || entry.view.webContents.isDestroyed()) continue;

    let shouldMute = s.muted;
    if (bossMutedOverride || cfg.audioMode === "mute-all") {
      shouldMute = true;
    } else if (cfg.audioMode === "active-only") {
      shouldMute = s.id !== activeSlotId;
    }
    entry.view.webContents.setAudioMuted(shouldMute);
  }
}

function buildState() {
  const dockedEnabledCount = cfg.slots.filter((s) => s.enabled && !popoutWindows.has(s.id)).length;
  const activeWatchersCount = (cfg.watchers || []).filter((w) => w.enabled).length;

  return {
    layout: cfg.layout,
    focusedSlot: cfg.focusedSlot,
    activeSlotId,
    enabledCount: dockedEnabledCount,
    audioMode: cfg.audioMode,
    ecoMode: cfg.ecoMode,
    watchersEnabled: cfg.watchersEnabled,
    activeWatchersCount,
    alertCount: slotAlerts.size,
    immersiveF11,
    activeProfileId: cfg.activeProfileId,
    maximized: win && !win.isDestroyed() ? win.isMaximized() : false,
    ramMb,
    slots: cfg.slots.map((s) => {
      const runtime = slotViews.get(s.id);
      const effectiveMuted =
        bossMutedOverride || cfg.audioMode === "mute-all"
          ? true
          : cfg.audioMode === "active-only"
            ? s.id !== activeSlotId
            : s.muted;
      return {
        ...s,
        effectiveMuted,
        popout: popoutWindows.has(s.id),
        hasSavedLogin: vault.has(s.id),
        alertText: slotAlerts.get(s.id) || "",
        ramMb: runtime ? runtime.ramMb : 0,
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
    if (popoutWindows.has(s.id)) {
      fps = cfg.ecoMode ? 15 : 30;
    } else if (inTrayMode) {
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
      // Ignora durante boot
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

function syncBossShortcut() {
  globalShortcut.unregister("Alt+B");
  if (cfg && cfg.bossKeyEnabled && !IS_SMOKE) {
    try {
      globalShortcut.register("Alt+B", () => {
        if (inTrayMode || !win || !win.isVisible()) {
          bossMutedOverride = false;
          showFromTray();
          syncAudioModes();
        } else {
          bossMutedOverride = true;
          syncAudioModes();
          // Esconde também eventuais popouts
          for (const pw of popoutWindows.values()) {
            if (!pw.isDestroyed()) pw.hide();
          }
          hideToTray();
        }
      });
    } catch {
      // Ignora se atalho já ocupado no OS
    }
  }
}

function toggleImmersiveF11() {
  if (!win || win.isDestroyed()) return;
  immersiveF11 = !immersiveF11;
  win.setFullScreen(immersiveF11);
  layoutViews();
  pushState();
}

// ============================================================================
// 4. MOTOR DE GEOMETRIA ADAPTATIVA (Desconta contas fechadas ou em Popout!)
// ============================================================================
function layoutViews() {
  if (!win || win.isDestroyed()) return;
  const [contentW, contentH] = win.getContentSize();
  const barH = immersiveF11 ? 0 : TOPBAR_HEIGHT;

  if (topbarView) {
    topbarView.setVisible(!immersiveF11);
    topbarView.setBounds({ x: 0, y: 0, width: contentW, height: barH });
  }

  // Ajusta janelas Popout abertas
  for (const [slotId, pw] of popoutWindows.entries()) {
    const entry = slotViews.get(slotId);
    if (entry && !pw.isDestroyed()) {
      const [pwW, pwH] = pw.getContentSize();
      entry.view.setVisible(true);
      entry.view.setBounds({ x: 0, y: 0, width: pwW, height: pwH });
    }
  }

  const areaY = barH;
  const areaH = Math.max(100, contentH - barH);
  const dockedSlots = cfg.slots.filter(
    (s) => s.enabled && slotViews.has(s.id) && !popoutWindows.has(s.id)
  );
  const count = dockedSlots.length;

  if (count === 0) {
    if (topbarView && !immersiveF11) win.contentView.addChildView(topbarView);
    return;
  }

  if (!dockedSlots.some((s) => s.id === cfg.focusedSlot)) {
    cfg.focusedSlot = dockedSlots[0].id;
  }
  if (!dockedSlots.some((s) => s.id === activeSlotId) && !popoutWindows.has(activeSlotId)) {
    activeSlotId = cfg.focusedSlot;
  }

  if (cfg.layout === "focus" || count === 1) {
    const targetId = count === 1 ? dockedSlots[0].id : cfg.focusedSlot;
    for (const s of dockedSlots) {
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
    if (topbarView && !immersiveF11) win.contentView.addChildView(topbarView);
    applyFrameRates();
    return;
  }

  if (cfg.layout === "columns" || (count === 3 && cfg.trioStyle === "columns" && cfg.layout === "grid")) {
    const colW = Math.floor((contentW - GAP * (count - 1)) / count);
    dockedSlots.forEach((s, idx) => {
      const entry = slotViews.get(s.id);
      const x = idx * (colW + GAP);
      const w = idx === count - 1 ? contentW - x : colW;
      entry.view.setVisible(true);
      entry.view.setBounds({ x, y: areaY, width: w, height: areaH });
    });
    if (topbarView && !immersiveF11) win.contentView.addChildView(topbarView);
    applyFrameRates();
    return;
  }

  if (cfg.layout === "main") {
    const mainSlot = dockedSlots.find((s) => s.id === cfg.focusedSlot) || dockedSlots[0];
    const sideSlots = dockedSlots.filter((s) => s.id !== mainSlot.id);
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

    if (topbarView && !immersiveF11) win.contentView.addChildView(topbarView);
    applyFrameRates();
    return;
  }

  if (count === 2) {
    if (cfg.duoStyle === "stacked") {
      const halfH = Math.floor((areaH - GAP) / 2);
      slotViews.get(dockedSlots[0].id).view.setVisible(true);
      slotViews.get(dockedSlots[0].id).view.setBounds({ x: 0, y: areaY, width: contentW, height: halfH });
      slotViews.get(dockedSlots[1].id).view.setVisible(true);
      slotViews.get(dockedSlots[1].id).view.setBounds({
        x: 0,
        y: areaY + halfH + GAP,
        width: contentW,
        height: areaH - halfH - GAP
      });
    } else {
      const halfW = Math.floor((contentW - GAP) / 2);
      slotViews.get(dockedSlots[0].id).view.setVisible(true);
      slotViews.get(dockedSlots[0].id).view.setBounds({ x: 0, y: areaY, width: halfW, height: areaH });
      slotViews.get(dockedSlots[1].id).view.setVisible(true);
      slotViews.get(dockedSlots[1].id).view.setBounds({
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
      slotViews.get(dockedSlots[0].id).view.setBounds({ x: 0, y: areaY, width: halfW, height: halfH });
      slotViews.get(dockedSlots[1].id).view.setBounds({ x: halfW + GAP, y: areaY, width: contentW - halfW - GAP, height: halfH });
      slotViews.get(dockedSlots[2].id).view.setBounds({ x: 0, y: areaY + halfH + GAP, width: contentW, height: areaH - halfH - GAP });
    } else {
      slotViews.get(dockedSlots[0].id).view.setBounds({ x: 0, y: areaY, width: halfW, height: areaH });
      slotViews.get(dockedSlots[1].id).view.setBounds({ x: halfW + GAP, y: areaY, width: contentW - halfW - GAP, height: halfH });
      slotViews.get(dockedSlots[2].id).view.setBounds({
        x: halfW + GAP,
        y: areaY + halfH + GAP,
        width: contentW - halfW - GAP,
        height: areaH - halfH - GAP
      });
    }
    dockedSlots.forEach((s) => slotViews.get(s.id).view.setVisible(true));
  } else {
    const halfW = Math.floor((contentW - GAP) / 2);
    const halfH = Math.floor((areaH - GAP) / 2);
    const rects = [
      { x: 0, y: areaY, width: halfW, height: halfH },
      { x: halfW + GAP, y: areaY, width: contentW - halfW - GAP, height: halfH },
      { x: 0, y: areaY + halfH + GAP, width: halfW, height: areaH - halfH - GAP },
      { x: halfW + GAP, y: areaY + halfH + GAP, width: contentW - halfW - GAP, height: areaH - halfH - GAP }
    ];
    dockedSlots.slice(0, 4).forEach((s, idx) => {
      const entry = slotViews.get(s.id);
      entry.view.setVisible(true);
      entry.view.setBounds(rects[idx]);
    });
  }

  if (topbarView && !immersiveF11) win.contentView.addChildView(topbarView);
  applyFrameRates();
}

// ============================================================================
// 5. POPOUT PARA 2º MONITOR (Move a MESMA WebContentsView — 0 MB extra!)
// ============================================================================
function togglePopoutSlot(slotId, appIcon) {
  const slot = cfg.slots.find((s) => s.id === slotId);
  const entry = slotViews.get(slotId);
  if (!slot || !entry) return;

  if (popoutWindows.has(slotId)) {
    const pw = popoutWindows.get(slotId);
    popoutWindows.delete(slotId);
    if (!pw.isDestroyed()) {
      try { pw.contentView.removeChildView(entry.view); } catch {}
      pw.destroy();
    }
    if (win && !win.isDestroyed()) {
      win.contentView.addChildView(entry.view);
    }
    layoutViews();
    pushState();
    return;
  }

  try {
    win.contentView.removeChildView(entry.view);
  } catch {}

  const pw = new BaseWindow({
    width: 960,
    height: 640,
    minWidth: 480,
    minHeight: 360,
    autoHideMenuBar: true,
    title: `${slot.name} — PokeQuad`,
    backgroundColor: "#09090b",
    icon: appIcon
  });

  popoutWindows.set(slotId, pw);
  pw.contentView.addChildView(entry.view);
  const [pwW, pwH] = pw.getContentSize();
  entry.view.setVisible(true);
  entry.view.setBounds({ x: 0, y: 0, width: pwW, height: pwH });

  pw.on("resize", () => {
    if (!pw.isDestroyed() && slotViews.has(slotId)) {
      const [w, h] = pw.getContentSize();
      slotViews.get(slotId).view.setBounds({ x: 0, y: 0, width: w, height: h });
    }
  });

  pw.on("close", () => {
    popoutWindows.delete(slotId);
    if (!isQuitting && slotViews.has(slotId) && win && !win.isDestroyed()) {
      try { pw.contentView.removeChildView(entry.view); } catch {}
      win.contentView.addChildView(entry.view);
      layoutViews();
      pushState();
    }
  });

  layoutViews();
  pushState();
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

  const now = Date.now();
  const entry = {
    view,
    status: "loading",
    startedAt: now,
    lastFocusAt: now,
    ramMb: 0,
    retryTimer: null
  };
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
    } catch {}
    return { action: "deny" };
  });

  wc.on("focus", () => {
    entry.lastFocusAt = Date.now();
    clearSlotAlert(slotCfg.id);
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
    entry.startedAt = Date.now();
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
    if (input.type !== "keyDown") return;

    if (input.key === "F11") {
      event.preventDefault();
      toggleImmersiveF11();
      return;
    }

    if (input.control && input.shift && input.key.toLowerCase() === "l") {
      event.preventDefault();
      vault.fillIntoPage(slotCfg.id, wc).then((res) => {
        sendToast(res.ok ? `Login preenchido em ${slotCfg.name}` : res.reason || "Sem login salvo");
      });
      return;
    }

    if (!input.alt) return;
    if (input.key === "0") {
      event.preventDefault();
      setLayout("grid");
    } else if (input.key.toLowerCase() === "m") {
      event.preventDefault();
      setLayout("main", activeSlotId);
    } else if (["1", "2", "3", "4"].includes(input.key)) {
      event.preventDefault();
      const id = Number(input.key);
      if (input.shift) setLayout("main", id);
      else setLayout("focus", id);
    }
  });

  win.contentView.addChildView(view);
  syncAudioModes();
  wc.loadURL(cfg.url).catch(() => {});
}

function destroySlotView(slotId) {
  if (popoutWindows.has(slotId)) {
    const pw = popoutWindows.get(slotId);
    popoutWindows.delete(slotId);
    if (!pw.isDestroyed()) pw.destroy();
  }
  const entry = slotViews.get(slotId);
  if (!entry) return;
  if (entry.retryTimer) clearTimeout(entry.retryTimer);
  if (watcherEngine) watcherEngine.forgetSlot(slotId);
  clearSlotAlert(slotId);
  try {
    win.contentView.removeChildView(entry.view);
    entry.view.webContents.close({ waitForBeforeUnload: false });
  } catch {}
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
    clearSlotAlert(slotId);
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
    if (wantEnabled) createSlotView(slot);
    else destroySlotView(slot.id);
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
  if (slot.enabled) createSlotView(slot);
  else destroySlotView(slot.id);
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
// 6. MENUS MINIMALISTAS NATIVOS (Layouts, Perfis, Watchers, Cofre e Configs)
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
      label: "Modo Imersivo Sem Barra — F11",
      type: "checkbox",
      checked: immersiveF11,
      click: () => toggleImmersiveF11()
    },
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
          topbarView.webContents.send("pq:prompt-input", {
            kind: "profile",
            placeholder: "Nome do novo perfil..."
          });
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

function showVaultGlobalMenu() {
  if (!win || win.isDestroyed()) return;
  const items = cfg.slots.map((s) => {
    const entry = slotViews.get(s.id);
    const hasSaved = vault.has(s.id);
    const savedUser = vault.usernameOf(s.id);
    return {
      label: hasSaved ? `${s.id}. ${s.name}  (${savedUser} ✓)` : `${s.id}. ${s.name}  (Sem senha salva)`,
      submenu: [
        {
          label: "Preencher login salvo nesta conta (Ctrl+Shift+L)",
          enabled: Boolean(s.enabled && hasSaved && entry),
          click: async () => {
            const res = await vault.fillIntoPage(s.id, entry.view.webContents);
            sendToast(res.ok ? `Credenciais preenchidas em ${s.name}` : res.reason);
          }
        },
        {
          label: "Salvar usuário e senha digitados agora na tela desta conta",
          enabled: Boolean(s.enabled && entry),
          click: async () => {
            const res = await vault.captureFromPage(s.id, entry.view.webContents);
            sendToast(
              res.ok
                ? `Login "${res.username}" criptografado no Cofre!`
                : res.reason || "Digite nos campos da tela primeiro"
            );
            pushState();
          }
        },
        {
          label: "Apagar login salvo",
          enabled: hasSaved,
          click: () => {
            vault.remove(s.id);
            sendToast(`Login removido de ${s.name}`);
            pushState();
          }
        }
      ]
    };
  });

  items.push(
    { type: "separator" },
    {
      label: "Preencher login em TODAS as contas abertas",
      click: async () => {
        let filled = 0;
        for (const s of cfg.slots) {
          const entry = slotViews.get(s.id);
          if (s.enabled && entry && vault.has(s.id)) {
            const r = await vault.fillIntoPage(s.id, entry.view.webContents);
            if (r.ok) filled++;
          }
        }
        sendToast(filled > 0 ? `${filled} conta(s) preenchida(s)` : "Nenhuma tela de login pronta");
      }
    }
  );

  Menu.buildFromTemplate(items).popup({ window: win });
}

function showWatchersMenu() {
  if (!win || win.isDestroyed()) return;
  const hasHook = watcherEngine && watcherEngine.hasWebhook();

  const phraseItems = (cfg.watchers || []).map((w) => ({
    label: `"${w.text}"`,
    type: "checkbox",
    checked: w.enabled,
    click: () => {
      w.enabled = !w.enabled;
      configStore.saveSoon();
      pushState();
    }
  }));

  const removeItems = (cfg.watchers || []).map((w) => ({
    label: `Remover "${w.text}"`,
    click: () => {
      cfg.watchers = cfg.watchers.filter((item) => item.id !== w.id);
      configStore.saveSoon();
      pushState();
    }
  }));

  const template = [
    {
      label: "Vigia de Palavras na Tela (Ativo)",
      type: "checkbox",
      checked: cfg.watchersEnabled,
      click: () => {
        cfg.watchersEnabled = !cfg.watchersEnabled;
        configStore.saveSoon();
        pushState();
      }
    },
    { type: "separator" },
    ...phraseItems,
    { type: "separator" },
    {
      label: "+ Vigiar nova palavra ou frase...",
      click: () => {
        if (topbarView && !topbarView.webContents.isDestroyed()) {
          topbarView.webContents.send("pq:prompt-input", {
            kind: "watcher",
            placeholder: "Palavra na tela (ex: Boss)..."
          });
        }
      }
    },
    ...(removeItems.length > 0 ? [{ label: "Remover palavra vigiada", submenu: removeItems }] : []),
    ...(slotAlerts.size > 0
      ? [
          {
            label: `Limpar alertas ativos (${slotAlerts.size})`,
            click: () => {
              slotAlerts.clear();
              updateTrayIcon();
              pushState();
            }
          }
        ]
      : []),
    { type: "separator" },
    {
      label: "Notificação nativa do Windows",
      type: "checkbox",
      checked: cfg.notifyWindows,
      click: () => {
        cfg.notifyWindows = !cfg.notifyWindows;
        configStore.saveSoon();
      }
    },
    {
      label: hasHook ? "Discord Webhook (Configurado ✓)" : "Discord Webhook (Opcional)",
      submenu: [
        {
          label: "Colar URL do Webhook da Área de Transferência",
          click: () => {
            const clip = clipboard.readText().trim();
            const res = watcherEngine.setWebhookUrl(clip);
            sendToast(res.ok ? "Webhook do Discord salvo!" : res.error);
          }
        },
        {
          label: "Enviar alerta de teste no Discord",
          enabled: hasHook,
          click: async () => {
            const ok = await watcherEngine.sendDiscord("✅ **PokeQuad Deck** conectado! Os alertas das suas contas chegarão aqui.");
            sendToast(ok ? "Teste enviado pro Discord!" : "Falha ao enviar pro Discord");
          }
        },
        {
          label: "Remover Webhook do Discord",
          enabled: hasHook,
          click: () => {
            watcherEngine.setWebhookUrl("");
            sendToast("Webhook removido");
          }
        }
      ]
    }
  ];

  Menu.buildFromTemplate(template).popup({ window: win });
}

function showSettingsMenu() {
  if (!win || win.isDestroyed()) return;
  const menu = Menu.buildFromTemplate([
    {
      label: "RAM Guard (Auto-reciclar aba pesada quando ociosa)",
      submenu: [
        { label: "Acima de 260 MB por aba", type: "radio", checked: cfg.autoReloadMb === 260, click: () => { cfg.autoReloadMb = 260; configStore.saveSoon(); } },
        { label: "Acima de 320 MB por aba (Recomendado)", type: "radio", checked: cfg.autoReloadMb === 320, click: () => { cfg.autoReloadMb = 320; configStore.saveSoon(); } },
        { label: "Acima de 400 MB por aba", type: "radio", checked: cfg.autoReloadMb === 400, click: () => { cfg.autoReloadMb = 400; configStore.saveSoon(); } },
        { label: "Desativado", type: "radio", checked: cfg.autoReloadMb === 0, click: () => { cfg.autoReloadMb = 0; configStore.saveSoon(); } }
      ]
    },
    {
      label: "Limpeza Automática de Cache",
      submenu: [
        { label: "A cada 10 minutos", type: "radio", checked: cfg.autoTrimMinutes === 10, click: () => { cfg.autoTrimMinutes = 10; configStore.saveSoon(); scheduleAutoTrim(); } },
        { label: "A cada 15 minutos (Padrão)", type: "radio", checked: cfg.autoTrimMinutes === 15, click: () => { cfg.autoTrimMinutes = 15; configStore.saveSoon(); scheduleAutoTrim(); } },
        { label: "A cada 30 minutos", type: "radio", checked: cfg.autoTrimMinutes === 30, click: () => { cfg.autoTrimMinutes = 30; configStore.saveSoon(); scheduleAutoTrim(); } },
        { label: "Desativada", type: "radio", checked: cfg.autoTrimMinutes === 0, click: () => { cfg.autoTrimMinutes = 0; configStore.saveSoon(); scheduleAutoTrim(); } }
      ]
    },
    { type: "separator" },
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
        { label: "1 Grande à Esquerda + 2 à Direita", type: "radio", checked: cfg.trioStyle === "main-left", click: () => { cfg.trioStyle = "main-left"; configStore.saveSoon(); layoutViews(); } },
        { label: "2 no Topo + 1 Larga na Base", type: "radio", checked: cfg.trioStyle === "top-two", click: () => { cfg.trioStyle = "top-two"; configStore.saveSoon(); layoutViews(); } },
        { label: "3 Colunas Verticais Iguais", type: "radio", checked: cfg.trioStyle === "columns", click: () => { cfg.trioStyle = "columns"; configStore.saveSoon(); layoutViews(); } }
      ]
    },
    {
      label: "Formato para 2 Contas na Grade",
      submenu: [
        { label: "Lado a Lado (Esquerda | Direita)", type: "radio", checked: cfg.duoStyle === "side-by-side", click: () => { cfg.duoStyle = "side-by-side"; configStore.saveSoon(); layoutViews(); } },
        { label: "Empilhadas (Cima / Baixo)", type: "radio", checked: cfg.duoStyle === "stacked", click: () => { cfg.duoStyle = "stacked"; configStore.saveSoon(); layoutViews(); } }
      ]
    },
    { type: "separator" },
    {
      label: "Recarregar contas ao voltar da Suspensão (Wake-up)",
      type: "checkbox",
      checked: cfg.wakeReload,
      click: () => { cfg.wakeReload = !cfg.wakeReload; configStore.saveSoon(); }
    },
    {
      label: "Auto-reconectar se cair internet",
      type: "checkbox",
      checked: cfg.autoReconnect,
      click: () => { cfg.autoReconnect = !cfg.autoReconnect; configStore.saveSoon(); }
    },
    {
      label: "Atalho Global Boss Key (Alt+B esconde e muta tudo)",
      type: "checkbox",
      checked: cfg.bossKeyEnabled,
      click: () => { cfg.bossKeyEnabled = !cfg.bossKeyEnabled; configStore.saveSoon(); syncBossShortcut(); }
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

function showSlotContextMenu(slotId, appIcon) {
  const slot = cfg.slots.find((s) => s.id === slotId);
  if (!slot || !win || win.isDestroyed()) return;

  computeRamMb();
  const isFocused = cfg.layout === "focus" && cfg.focusedSlot === slot.id;
  const isPopout = popoutWindows.has(slot.id);
  const entry = slotViews.get(slot.id);
  const hasSaved = vault.has(slot.id);
  const savedUser = vault.usernameOf(slot.id);

  const menu = Menu.buildFromTemplate([
    {
      label: `${slot.name}${entry && entry.ramMb ? `  ·  ${entry.ramMb} MB` : ""}`,
      enabled: false
    },
    { type: "separator" },
    {
      label: slot.enabled ? "Fechar conta (Liberar RAM)" : "Abrir / Iniciar esta conta",
      click: () => toggleSlotEnabled(slot.id)
    },
    {
      label: isPopout
        ? "Reintegrar conta à janela principal"
        : "Destacar em janela solta (2º Monitor)",
      enabled: slot.enabled,
      click: () => togglePopoutSlot(slot.id, appIcon)
    },
    { type: "separator" },
    {
      label: hasSaved ? `Cofre de Login (${savedUser})` : "Cofre de Login (DPAPI)",
      enabled: slot.enabled,
      submenu: [
        {
          label: "Preencher login salvo agora (Ctrl+Shift+L)",
          enabled: Boolean(hasSaved && entry),
          click: async () => {
            const res = await vault.fillIntoPage(slot.id, entry.view.webContents);
            sendToast(res.ok ? `Credenciais preenchidas em ${slot.name}` : res.reason);
          }
        },
        {
          label: "Salvar usuário/senha digitados agora nos campos da tela",
          enabled: Boolean(entry),
          click: async () => {
            const res = await vault.captureFromPage(slot.id, entry.view.webContents);
            sendToast(
              res.ok
                ? `Login "${res.username}" criptografado no Cofre!`
                : res.reason || "Digite nos campos da tela primeiro"
            );
            pushState();
          }
        },
        {
          label: "Apagar login salvo desta conta",
          enabled: hasSaved,
          click: () => {
            vault.remove(slot.id);
            sendToast(`Login removido de ${slot.name}`);
            pushState();
          }
        }
      ]
    },
    { type: "separator" },
    {
      label: isFocused ? "Voltar para Grade (Alt+0)" : `Focar tela cheia (Alt+${slot.id})`,
      enabled: slot.enabled && !isPopout,
      click: () => setLayout(isFocused ? "grid" : "focus", slot.id)
    },
    {
      label: `Colocar como Principal no Layout Main (Alt+Shift+${slot.id})`,
      enabled: slot.enabled && !isPopout,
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
  bossMutedOverride = false;
  win.setSkipTaskbar(false);
  win.show();
  win.focus();
  for (const pw of popoutWindows.values()) {
    if (!pw.isDestroyed()) pw.show();
  }
  syncAudioModes();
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
  trayNormalImg = typeof icon === "string"
    ? nativeImage.createFromPath(icon).resize({ width: 16, height: 16 })
    : icon.resize({ width: 16, height: 16 });
  trayAlertImg = createAppIcon(32, true).resize({ width: 16, height: 16 });

  tray = new Tray(trayNormalImg);
  tray.setToolTip("PokeQuad Deck");
  const menu = Menu.buildFromTemplate([
    { label: "Mostrar janela (ou Alt+B)", click: () => showFromTray() },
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

function registerIpc(appIcon) {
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

  ipcMain.handle("pq:layout-menu", () => showLayoutMenu());
  ipcMain.handle("pq:profiles-menu", () => showProfilesMenu());
  ipcMain.handle("pq:watchers-menu", () => showWatchersMenu());
  ipcMain.handle("pq:vault-menu", () => showVaultGlobalMenu());
  ipcMain.handle("pq:settings-menu", () => showSettingsMenu());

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
    sendToast(`Perfil "${clean}" salvo`);
    pushState();
    return buildState();
  });

  ipcMain.handle("pq:add-watcher", (_ev, { text }) => {
    const clean = typeof text === "string" ? text.trim().slice(0, 40) : "";
    if (!clean) return buildState();
    cfg.watchers.push({
      id: `w-${crypto.randomBytes(4).toString("hex")}`,
      text: clean,
      enabled: true
    });
    cfg.watchersEnabled = true;
    configStore.saveSoon();
    sendToast(`Vigiando "${clean}"`);
    pushState();
    return buildState();
  });

  ipcMain.handle("pq:toggle-slot", (_ev, { slotId }) => {
    toggleSlotEnabled(slotId);
    return buildState();
  });

  ipcMain.handle("pq:ack-slot", (_ev, { slotId }) => {
    clearSlotAlert(slotId);
    if (popoutWindows.has(slotId)) {
      const pw = popoutWindows.get(slotId);
      if (!pw.isDestroyed()) pw.focus();
    }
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
      if (popoutWindows.has(slot.id) && !popoutWindows.get(slot.id).isDestroyed()) {
        popoutWindows.get(slot.id).setTitle(`${slot.name} — PokeQuad`);
      }
      configStore.saveSoon();
      pushState();
    }
    return buildState();
  });

  ipcMain.handle("pq:slot-menu", (_ev, { slotId }) => {
    showSlotContextMenu(slotId, appIcon);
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
  vault.load();
  app.userAgentFallback = cleanUserAgent(app.userAgentFallback);

  psBlockerId = powerSaveBlocker.start("prevent-app-suspension");

  const icoPath = path.join(ROOT_DIR, "assets", "pokequad.ico");
  const appIcon = fs.existsSync(icoPath) ? icoPath : createAppIcon(64);
  registerIpc(appIcon);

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

  topbarView.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.key === "F11") {
      event.preventDefault();
      toggleImmersiveF11();
    }
  });

  for (const slot of cfg.slots) {
    if (slot.enabled) createSlotView(slot);
  }

  layoutViews();
  if (!IS_SMOKE) {
    setupTray(appIcon);
    syncBossShortcut();
  }

  // Inicializa Vigia Leve de Palavras na Tela (Fase 2)
  watcherEngine = new WatcherEngine({
    getConfig: () => cfg,
    saveConfig: () => configStore.saveSoon(),
    getTargets: () =>
      cfg.slots
        .filter((s) => s.enabled && slotViews.has(s.id))
        .map((s) => ({
          slotId: s.id,
          slotName: s.name,
          wc: slotViews.get(s.id).view.webContents
        })),
    onAlert: ({ slotId, phrase, focusNow }) => {
      if (focusNow) {
        clearSlotAlert(slotId);
        showFromTray();
        if (popoutWindows.has(slotId)) {
          const pw = popoutWindows.get(slotId);
          if (!pw.isDestroyed()) pw.focus();
        } else {
          setLayout(cfg.layout === "grid" ? "grid" : "focus", slotId);
        }
        return;
      }
      if (phrase) {
        slotAlerts.set(slotId, phrase);
        updateTrayIcon();
        pushState();
      }
    },
    appIcon
  });
  watcherEngine.start();

  // Wake-up Guard (Fase 1): recarrega conexões congeladas após o PC voltar de suspensão
  powerMonitor.on("resume", () => {
    if (!cfg.wakeReload) return;
    setTimeout(() => {
      let idx = 0;
      for (const entry of slotViews.values()) {
        if (!entry.view.webContents.isDestroyed()) {
          setTimeout(() => {
            if (!entry.view.webContents.isDestroyed()) entry.view.webContents.reload();
          }, idx * 1500);
          idx++;
        }
      }
    }, 4500);
  });

  win.on("resize", () => {
    layoutViews();
    if (!win.isMaximized() && !immersiveF11) {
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

  ramGuardTimer = setInterval(() => {
    runAutoRamGuard();
  }, 30000);
  ramGuardTimer.unref();

  scheduleAutoTrim();

  if (IS_SMOKE) {
    setTimeout(async () => {
      computeRamMb();
      const st = buildState();
      const report = {
        ok: true,
        url: POKEIDLE_URL,
        ramMb,
        processCount: app.getAppMetrics().length,
        watchersActive: st.activeWatchersCount,
        slots: st.slots.map((s) => ({ id: s.id, status: s.status, slotRamMb: s.ramMb }))
      };
      console.log("SMOKE_REPORT=" + JSON.stringify(report));
      isQuitting = true;
      app.quit();
    }, 5000);
  }
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  if (watcherEngine) watcherEngine.stop();
});

app.on("before-quit", () => {
  isQuitting = true;
  for (const pw of popoutWindows.values()) {
    if (!pw.isDestroyed()) pw.destroy();
  }
  popoutWindows.clear();
  if (psBlockerId !== null && powerSaveBlocker.isStarted(psBlockerId)) {
    powerSaveBlocker.stop(psBlockerId);
  }
  configStore.flush();
});
