"use strict";

const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const crypto = require("node:crypto");
const {
  app,
  BaseWindow,
  WebContentsView,
  Tray,
  Menu,
  dialog,
  ipcMain,
  session,
  shell,
  clipboard,
  globalShortcut,
  powerMonitor,
  powerSaveBlocker
} = require("electron");
const { ConfigStore, POKEIDLE_URL } = require("./config");
const { createAppIcon, createTrayPair } = require("./icon");
const { WatcherEngine } = require("./watchers");
const { CredentialVault } = require("./vault");
const { LivenessMonitor } = require("./liveness");
const { EventLogger } = require("./events");
const { createLightBackupZip } = require("./backup");
const { HudTracker, HUD_SCRIPT, HUD_DIAG_SCRIPT, formatReport } = require("./hud");
const { sanitizeHud } = require("./config");

// ============================================================================
// 1. DIRETÓRIO PORTÁTIL (Ao lado do .exe quando empacotado, ou raiz no modo dev)
// ============================================================================
const APP_ROOT = path.resolve(__dirname, "..", "..");
const ROOT_DIR =
  process.env.PORTABLE_EXECUTABLE_DIR ||
  (app.isPackaged ? path.dirname(process.execPath) : APP_ROOT);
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
// 2. OTIMIZAÇÕES DE RAM / CHROMIUM / V8 & PROTEÇÃO DE GPU (v1.2.2 — 32/64-bit)
// ============================================================================
const TOTAL_SYS_RAM_MB = Math.round(os.totalmem() / (1024 * 1024));
const IS_LOW_RAM_HOST = process.arch === "ia32" || TOTAL_SYS_RAM_MB <= 4608;
const V8_MAX_OLD_SPACE_MB = IS_LOW_RAM_HOST ? 192 : 256;
const DISK_CACHE_BYTES = (IS_LOW_RAM_HOST ? 12 : 24) * 1024 * 1024;
const GPU_PROG_CACHE_KB = IS_LOW_RAM_HOST ? "1024" : "2048";

const NO_GPU_FALLBACK = process.argv.includes("--no-gpu");
if (NO_GPU_FALLBACK) {
  app.disableHardwareAcceleration();
}
// Impede que o Electron encerre o app inteiro se o driver de vídeo piscar na madrugada
app.commandLine.appendSwitch("disable-gpu-process-crash-limit");
app.commandLine.appendSwitch(
  "js-flags",
  `--max-old-space-size=${V8_MAX_OLD_SPACE_MB} --optimize-for-size --expose-gc`
);
app.commandLine.appendSwitch("disk-cache-size", String(DISK_CACHE_BYTES));
app.commandLine.appendSwitch("media-cache-size", String(2 * 1024 * 1024));
app.commandLine.appendSwitch("gpu-program-cache-size-kb", GPU_PROG_CACHE_KB);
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
const GPU_CLEAN_LIMIT_MB = IS_LOW_RAM_HOST ? 750 : 1800;
const GPU_CLEAN_GROWTH = 1.5;
const GPU_CLEAN_GAP_MS = IS_LOW_RAM_HOST ? 45 * 60 * 1000 : 2 * 60 * 60 * 1000;
const GPU_LOOP_WINDOW_MS = 2 * 60 * 1000;
const GPU_LOOP_MAX = 4;
const CRASH_WINDOW_MS = 10 * 60 * 1000;
const CRASH_MAX_COUNT = 3;

const appStartedAt = Date.now();
const configStore = new ConfigStore(DATA_DIR);
const vault = new CredentialVault(DATA_DIR);
const eventLog = new EventLogger(DATA_DIR);

let cfg = null;
let win = null;
let topbarView = null;
let tray = null;
let trayNormalImg = null;
let trayAlertImg = null;
let watcherEngine = null;
let livenessMonitor = null;

let isQuitting = false;
let inTrayMode = false;
let immersiveF11 = false;
let bossMutedOverride = false;
let activeSlotId = 1;
let psBlockerId = null;
let ramMb = 0;
let gpuMb = 0;
let gpuBaseMb = 0;
let lastGpuCleanAt = 0;
let expectingGpuClean = false;
let gpuCrashTimes = [];
let hudTracker = null;
let hudTimer = null;
let centralView = null;
const hudBusy = new Set();
let metricsTimer = null;
let autoTrimTimer = null;
let ramGuardTimer = null;

/** @type {Map<number, { view: WebContentsView, status: string, startedAt: number, lastFocusAt: number, ramMb: number, crashes: number[], checkLoginAfterReload: boolean, retryTimer: NodeJS.Timeout | null }>} */
const slotViews = new Map();

/** @type {Map<number, BaseWindow>} */
const popoutWindows = new Map();

/** @type {Map<number, string>} */
const slotAlerts = new Map();

const ALLOWED_NAV_HOSTS = /(^|\.)(pokeidle\.io|cloudflare\.com|challenges\.cloudflare\.com|google\.com|accounts\.google\.com|discord\.com|steamcommunity\.com|appleid\.apple\.com|facebook\.com)$/i;
const OAUTH_HOSTS = /(^|\.)(pokeidle\.io|google\.com|accounts\.google\.com|discord\.com|steamcommunity\.com|appleid\.apple\.com|facebook\.com)$/i;
const SAFE_PERMISSIONS = new Set(["fullscreen", "clipboard-sanitized-write"]);
const TRACKER_URLS = [
  "*://*.googletagmanager.com/*",
  "*://*.google-analytics.com/*",
  "*://*.doubleclick.net/*",
  "*://connect.facebook.net/*"
];

const configuredPartitions = new Set();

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

// Aplica bloqueio de permissões sensíveis (câmera/mic/geo/usb) na sessão (Bug #8)
function hardenSession(ses, isGameSlot = true) {
  ses.setSpellCheckerEnabled(false);
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(SAFE_PERMISSIONS.has(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission) => {
    return SAFE_PERMISSIONS.has(permission);
  });
  if (isGameSlot) {
    ses.webRequest.onBeforeRequest({ urls: TRACKER_URLS }, (_details, callback) => {
      callback({ cancel: true });
    });
  }
}

// Controla se o Windows pode entrar em suspensão ou não (Bug #3)
function syncSleepBlocker() {
  const shouldPrevent = Boolean(cfg && cfg.preventSleep);
  const currentlyActive = psBlockerId !== null && powerSaveBlocker.isStarted(psBlockerId);

  if (shouldPrevent && !currentlyActive) {
    psBlockerId = powerSaveBlocker.start("prevent-app-suspension");
  } else if (!shouldPrevent && currentlyActive) {
    powerSaveBlocker.stop(psBlockerId);
    psBlockerId = null;
  }
}

// ============================================================================
// 3. MEDIÇÃO REAL DE RAM, AUTO-RAM GUARD & GPU CLEAN
// ============================================================================
function computeRamMb() {
  try {
    const metrics = app.getAppMetrics();
    const pidMap = new Map();
    let totalKb = 0;
    let foundGpuMb = 0;

    for (const m of metrics) {
      if (m && m.memory) {
        const ws = m.memory.workingSetSize || 0;
        const priv = m.memory.privateBytes || ws;
        const realKb = Math.min(ws, priv);
        totalKb += realKb;
        const mb = Math.round(realKb / 1024);
        pidMap.set(m.pid, mb);
        if (m.type === "GPU") foundGpuMb = mb;
      }
    }

    for (const entry of slotViews.values()) {
      if (!entry.view.webContents.isDestroyed()) {
        const pid = entry.view.webContents.getOSProcessId();
        entry.ramMb = pidMap.get(pid) || 0;
      }
    }

    gpuMb = foundGpuMb;
    ramMb = Math.round(totalKb / 1024);
  } catch {
    ramMb = 0;
  }
  return ramMb;
}

function checkGpuClean() {
  if (NO_GPU_FALLBACK || gpuMb <= 0) return;
  const now = Date.now();

  // Registra consumo base da GPU após 20 minutos de aquecimento estável
  if (!gpuBaseMb && now - appStartedAt >= 20 * 60 * 1000) {
    gpuBaseMb = Math.max(1, gpuMb);
  }

  if (gpuMb < GPU_CLEAN_LIMIT_MB) return;
  if (gpuBaseMb && gpuMb < gpuBaseMb * GPU_CLEAN_GROWTH) return;
  if (lastGpuCleanAt && now - lastGpuCleanAt < GPU_CLEAN_GAP_MS) return;

  const gpuMetric = app.getAppMetrics().find((m) => m.type === "GPU");
  if (!gpuMetric || !gpuMetric.pid) return;

  try {
    expectingGpuClean = true;
    process.kill(gpuMetric.pid);
    lastGpuCleanAt = now;
    gpuBaseMb = 0;
    eventLog.add("gpu", `Processo GPU reciclado automaticamente (${gpuMb} MB)`);
  } catch {
    expectingGpuClean = false;
  }
}

async function isLoginFormVisible(wc) {
  if (!wc || wc.isDestroyed() || wc.isLoading()) return false;
  try {
    return await wc.executeJavaScriptInIsolatedWorld(1209, [
      {
        code: `(() => {
          const el = document.querySelector('input[type="password"]');
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })()`
      }
    ]);
  } catch {
    return false;
  }
}

async function runAutoRamGuard() {
  computeRamMb();
  checkGpuClean();

  if (!cfg || !cfg.autoReloadMb || cfg.autoReloadMb <= 0) return;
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
    if (now - entry.startedAt < 10 * 60 * 1000) continue;
    if (entry.ramMb < cfg.autoReloadMb) continue;

    const isSlotIdle =
      sysIdleSec >= 180 || (s.id !== activeSlotId && now - entry.lastFocusAt >= 240 * 1000);

    if (isSlotIdle) {
      // Não recarrega se já estiver na tela de login
      if (await isLoginFormVisible(entry.view.webContents)) continue;
      entry.startedAt = now;
      entry.checkLoginAfterReload = true;
      entry.view.webContents.reload();
      eventLog.add("ram", `${s.name} reciclada pelo RAM Guard (${entry.ramMb} MB)`);
      sendToast(`RAM Guard: ${s.name} reciclada (${entry.ramMb} MB)`);
      break;
    }
  }
}

function raiseSlotAlert(slotId, text) {
  slotAlerts.set(slotId, text);
  updateTrayIcon();
  pushState();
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
    hudBadges: Boolean(cfg.hud && cfg.hud.enabled && cfg.hud.badges),
    centralOpen: Boolean(centralView),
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
        hud: hudTracker && s.enabled ? hudTracker.summary(s.id) : null,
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
    if (inTrayMode) {
      fps = 1;
    } else if (popoutWindows.has(s.id)) {
      fps = cfg.ecoMode ? 15 : 30;
    } else if (cfg.layout === "focus" && cfg.focusedSlot !== s.id) {
      fps = 1;
    } else if (cfg.ecoMode) {
      fps = activeSlotId === s.id ? 12 : 4;
    } else {
      fps = activeSlotId === s.id ? 30 : 12;
    }

    try {
      entry.view.webContents.setFrameRate(fps);
    } catch {}
  }
}

function scheduleAutoTrim() {
  if (autoTrimTimer) {
    clearInterval(autoTrimTimer);
    autoTrimTimer = null;
  }
  if (cfg.autoTrimMinutes > 0) {
    // Ciclo automático só roda GC do V8 (sem apagar cache de disco — Bug #10)
    autoTrimTimer = setInterval(() => {
      trimMemory({ clearDiskCache: false }).catch(() => {});
    }, cfg.autoTrimMinutes * 60 * 1000);
    autoTrimTimer.unref();
  }
}

// Boss Key alterado para Ctrl+Alt+B para não roubar Alt+B de outros apps (Bug #2)
function syncBossShortcut() {
  globalShortcut.unregister("CommandOrControl+Alt+B");
  if (cfg && cfg.bossKeyEnabled && !IS_SMOKE) {
    try {
      globalShortcut.register("CommandOrControl+Alt+B", () => {
        if (inTrayMode || !win || !win.isVisible()) {
          bossMutedOverride = false;
          showFromTray();
          syncAudioModes();
        } else {
          bossMutedOverride = true;
          syncAudioModes();
          hideToTray();
        }
      });
    } catch {}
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
// 4. MOTOR DE GEOMETRIA ADAPTATIVA (1 a 4 Contas)
// ============================================================================
function layoutViews() {
  layoutViewsCore();
  positionCentral();
}

function layoutViewsCore() {
  if (!win || win.isDestroyed()) return;
  const [contentW, contentH] = win.getContentSize();
  const barH = immersiveF11 ? 0 : TOPBAR_HEIGHT;

  if (topbarView) {
    topbarView.setVisible(!immersiveF11);
    topbarView.setBounds({ x: 0, y: 0, width: contentW, height: barH });
  }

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
// 5. POPOUT PARA 2º MONITOR (0 MB extra) & CRIAÇÃO SEGURA DE SLOTS
// ============================================================================
// ============================================================================
// CENTRAL QUAD (painel sob demanda — criado ao abrir, destruído ao fechar: 0 MB parado)
// ============================================================================
function positionCentral() {
  if (!centralView || !win || win.isDestroyed()) return;
  const [w, h] = win.getContentSize();
  const top = immersiveF11 ? 0 : TOPBAR_HEIGHT;
  centralView.setBounds({ x: 0, y: top, width: w, height: Math.max(100, h - top) });
  win.contentView.addChildView(centralView);
  if (topbarView && !immersiveF11) win.contentView.addChildView(topbarView);
}

function buildCentralSnapshot() {
  return hudTracker.snapshot(
    cfg.slots.map((s) => ({ id: s.id, name: s.name, color: s.color, enabled: s.enabled })),
    cfg.hud
  );
}

function pushCentral() {
  if (centralView && !centralView.webContents.isDestroyed()) {
    centralView.webContents.send("pqc:data", buildCentralSnapshot());
  }
}

function openCentral() {
  if (centralView || !win || win.isDestroyed()) return;
  centralView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "central.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });
  centralView.setBackgroundColor("#09090b");
  const wc = centralView.webContents;
  wc.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    if (input.key === "Escape" || (input.alt && input.key.toLowerCase() === "s")) {
      event.preventDefault();
      closeCentral();
    } else if (input.key === "F11") {
      event.preventDefault();
      toggleImmersiveF11();
    }
  });
  wc.on("will-navigate", (event) => event.preventDefault());
  wc.loadFile(path.join(__dirname, "..", "renderer", "central.html"));
  positionCentral();
  wc.focus();
  runHudCollector().catch(() => {});
  pushState();
}

function closeCentral() {
  if (!centralView) return;
  const v = centralView;
  centralView = null;
  try { win.contentView.removeChildView(v); } catch {}
  try {
    if (!v.webContents.isDestroyed()) v.webContents.close();
  } catch {}
  pushState();
}

function toggleCentral() {
  if (centralView) closeCentral();
  else openCentral();
}

function handleHudEvents(slot, events) {
  for (const ev of events) {
    if (ev.type === "shiny") {
      const caught = ev.kind === "caught";
      const what = `${caught ? "capturou" : "viu"} ${ev.diff > 1 ? `${ev.diff} shinies` : "um shiny"}`;
      const where = ev.map ? ` em ${ev.map}` : "";
      eventLog.add("shiny", `${slot.name} ${what}${where} (total ${ev.total})`);
      raiseSlotAlert(slot.id, caught ? "Shiny capturado!" : "Shiny visto!");
      watcherEngine.notifyCustom({
        slotId: slot.id,
        title: `PokeQuad · ${slot.name}`,
        body: `${caught ? "Shiny CAPTURADO" : "Shiny visto"}${where} — total ${ev.total}`,
        discord: `✨ **${slot.name}**${ev.nick ? ` (${ev.nick})` : ""} ${what}${where} — total ${ev.total}`
      });
    } else if (ev.type === "low") {
      eventLog.add("estoque", `${slot.name}: ${ev.text}`);
      raiseSlotAlert(slot.id, ev.text);
      watcherEngine.notifyCustom({
        slotId: slot.id,
        title: `PokeQuad · ${slot.name}`,
        body: `${ev.text}. Clique para abrir a conta e reabastecer no Market.`,
        discord: `⚠️ **${slot.name}** — ${ev.text}`
      });
    } else if (ev.type === "restocked") {
      const current = slotAlerts.get(slot.id) || "";
      if (/baixas/.test(current)) clearSlotAlert(slot.id);
    } else if (ev.type === "cap-full") {
      eventLog.add("estoque", `${slot.name}: ${ev.text}`);
      raiseSlotAlert(slot.id, ev.text);
      watcherEngine.notifyCustom({
        slotId: slot.id,
        title: `PokeQuad · ${slot.name}`,
        body: ev.text,
        discord: `📦 **${slot.name}** — ${ev.text}`
      });
    } else if (ev.type === "stall") {
      eventLog.add("hunt", `${slot.name}: ${ev.text}`);
      raiseSlotAlert(slot.id, ev.text);
      watcherEngine.notifyCustom({
        slotId: slot.id,
        title: `PokeQuad · ${slot.name}`,
        body: `${ev.text}. Pode ter acabado poção/revive ou saído da hunt.`,
        discord: `⏸️ **${slot.name}** — ${ev.text}`
      });
    } else if (ev.type === "resumed") {
      const current = slotAlerts.get(slot.id) || "";
      if (/^Hunt parada/.test(current)) clearSlotAlert(slot.id);
      eventLog.add("hunt", `${slot.name}: hunt voltou a render XP`);
    }
  }
}

// Lê a HUD das contas abertas (somente leitura, Isolated World, a cada 5s)
async function runHudCollector() {
  if (!hudTracker || !cfg.hud.enabled) return;
  const jobs = [];
  for (const s of cfg.slots) {
    if (!s.enabled || hudBusy.has(s.id)) continue;
    const entry = slotViews.get(s.id);
    if (!entry || entry.view.webContents.isDestroyed() || entry.view.webContents.isLoading()) continue;
    hudBusy.add(s.id);
    jobs.push(
      entry.view.webContents
        .executeJavaScriptInIsolatedWorld(1210, [{ code: HUD_SCRIPT }])
        .then((data) => {
          const events = hudTracker.update(s.id, s.name, data);
          if (events.length) handleHudEvents(s, events);
        })
        .catch(() => {})
        .finally(() => hudBusy.delete(s.id))
    );
  }
  await Promise.allSettled(jobs);
  pushCentral();
}

async function generateHudDiagnostic() {
  const out = { generatedAt: new Date().toISOString(), slots: [] };
  for (const s of cfg.slots) {
    const entry = slotViews.get(s.id);
    if (!s.enabled || !entry || entry.view.webContents.isDestroyed()) continue;
    try {
      const data = await entry.view.webContents.executeJavaScriptInIsolatedWorld(1210, [{ code: HUD_DIAG_SCRIPT }]);
      out.slots.push({ id: s.id, name: s.name, data });
    } catch (err) {
      out.slots.push({ id: s.id, name: s.name, error: String((err && err.message) || err) });
    }
  }
  const file = path.join(DATA_DIR, "hud-diagnostico.json");
  fs.writeFileSync(file, JSON.stringify(out, null, 2), "utf8");
  eventLog.add("sistema", "Diagnóstico da HUD gerado (dados/hud-diagnostico.json)");
  sendToast("Diagnóstico salvo em dados/hud-diagnostico.json");
}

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
  if (!configuredPartitions.has(partition)) {
    configuredPartitions.add(partition);
    hardenSession(ses, true);
  }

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
    crashes: [],
    checkLoginAfterReload: false,
    retryTimer: null
  };
  slotViews.set(slotCfg.id, entry);

  // Guarda estrita de navegação (Bug #7): impede a aba de navegar para fora do jogo/OAuth
  wc.on("will-navigate", (event, targetUrl) => {
    try {
      const parsed = new URL(targetUrl);
      if (
        (parsed.protocol === "https:" || parsed.protocol === "http:") &&
        ALLOWED_NAV_HOSTS.test(parsed.hostname)
      ) {
        return; // Permitido
      }
      event.preventDefault();
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        shell.openExternal(targetUrl).catch(() => {});
      }
    } catch {
      event.preventDefault();
    }
  });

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
    if (livenessMonitor) livenessMonitor.resetSlot(slotCfg.id);
    pushState();
  });

  wc.on("did-finish-load", () => {
    entry.status = "online";
    entry.startedAt = Date.now();
    wc.setZoomFactor(slotCfg.zoom);
    syncAudioModes();
    applyFrameRates();
    pushState();

    // Se veio de um auto-reload, confere 6s depois se caiu na tela de login/Cloudflare (Bug #4)
    if (entry.checkLoginAfterReload) {
      entry.checkLoginAfterReload = false;
      setTimeout(async () => {
        if (!wc.isDestroyed() && (await isLoginFormVisible(wc))) {
          raiseSlotAlert(slotCfg.id, "Sessão pediu login após reconexão");
          eventLog.add("alerta", `${slotCfg.name} pediu login após auto-reload`);
        }
      }, 6000).unref();
    }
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

  // Anti-Crash-Loop (Bug #1): pausa auto-reload se travar 3x em 10 minutos
  wc.on("render-process-gone", (_ev, details) => {
    entry.status = "crashed";
    const ts = Date.now();
    entry.crashes = entry.crashes.filter((t) => ts - t < CRASH_WINDOW_MS);
    entry.crashes.push(ts);
    eventLog.add("queda", `${slotCfg.name} fechou inesperadamente (${details?.reason || "erro"})`);
    pushState();

    if (entry.crashes.length >= CRASH_MAX_COUNT) {
      raiseSlotAlert(slotCfg.id, "Travou repetidas vezes (auto-reload pausado)");
      sendToast(`${slotCfg.name} travou 3x — auto-reload pausado`);
      return;
    }

    if (cfg.autoReconnect) {
      setTimeout(() => {
        if (!wc.isDestroyed()) {
          entry.checkLoginAfterReload = true;
          wc.reload();
        }
      }, 3500).unref();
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
    if (input.key.toLowerCase() === "s") {
      event.preventDefault();
      toggleCentral();
      return;
    }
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
  if (livenessMonitor) livenessMonitor.attach(slotCfg.id, wc);
  syncAudioModes();
  wc.loadURL(cfg.url).catch(() => {});
}

// Separa remoção visual do encerramento do processo (Bug #5 — zero processo órfão em Popout!)
function destroySlotView(slotId) {
  const entry = slotViews.get(slotId);
  if (popoutWindows.has(slotId)) {
    const pw = popoutWindows.get(slotId);
    popoutWindows.delete(slotId);
    if (entry) {
      try { pw.contentView.removeChildView(entry.view); } catch {}
    }
    if (!pw.isDestroyed()) {
      try { pw.destroy(); } catch {}
    }
  }

  if (!entry) return;
  if (entry.retryTimer) clearTimeout(entry.retryTimer);
  if (watcherEngine) watcherEngine.forgetSlot(slotId);
  if (livenessMonitor) livenessMonitor.detach(slotId);
  if (hudTracker) hudTracker.forget(slotId);
  clearSlotAlert(slotId);

  if (win && !win.isDestroyed()) {
    try { win.contentView.removeChildView(entry.view); } catch {}
  }
  try {
    if (!entry.view.webContents.isDestroyed()) {
      entry.view.webContents.close({ waitForBeforeUnload: false });
    }
  } catch {}

  slotViews.delete(slotId);
}

// Limpa RAM real via GC do V8; só apaga cache de disco se solicitado manualmente (Bug #10)
async function trimMemory({ clearDiskCache = false } = {}) {
  const tasks = [];
  for (const s of cfg.slots) {
    if (clearDiskCache) {
      const ses = session.fromPartition(`persist:poke-slot-${s.id}`, { cache: true });
      tasks.push(ses.clearCache().catch(() => {}));
    }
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
// 6. MENUS MINIMALISTAS NATIVOS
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
        sendToast(filled > 0 ? `${filled} conta(s) preenchida(s)` : "Nenhuma tela de login aberta");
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
            const ok = await watcherEngine.sendDiscord("✅ **PokeQuad Deck** conectado! Os alertas chegarão aqui.");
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
  const recentEvents = eventLog.recent(10);
  const historySubmenu =
    recentEvents.length > 0
      ? [
          ...recentEvents.map((ev) => ({
            label: `[${ev.time}] ${ev.message}`,
            enabled: false
          })),
          { type: "separator" },
          {
            label: "Limpar histórico",
            click: () => {
              eventLog.clear();
              sendToast("Histórico limpo");
            }
          }
        ]
      : [{ label: "Nenhum evento registrado ainda", enabled: false }];

  const menu = Menu.buildFromTemplate([
    {
      label: `Histórico de Eventos (${eventLog.items.length})`,
      submenu: historySubmenu
    },
    { type: "separator" },
    {
      label: "Central Quad (leitura passiva)",
      submenu: [
        { label: "Abrir / fechar Central (Alt+S)", click: () => toggleCentral() },
        {
          label: "Coletar estatísticas das contas",
          type: "checkbox",
          checked: cfg.hud.enabled,
          click: () => {
            cfg.hud.enabled = !cfg.hud.enabled;
            configStore.saveSoon();
            pushState();
          }
        },
        {
          label: "Mostrar estoque e shiny nas abas",
          type: "checkbox",
          checked: cfg.hud.badges,
          click: () => {
            cfg.hud.badges = !cfg.hud.badges;
            configStore.saveSoon();
            pushState();
          }
        },
        { type: "separator" },
        {
          label: "Gerar diagnóstico da HUD (calibração)",
          click: () => generateHudDiagnostic().catch(() => sendToast("Falha ao gerar diagnóstico"))
        },
        {
          label: "Limpar diário de shinies",
          click: () => {
            hudTracker.clearDiary();
            pushCentral();
            sendToast("Diário de shinies limpo");
          }
        }
      ]
    },
    { type: "separator" },
    {
      label: "Impedir o PC de dormir (Farm Noturno)",
      type: "checkbox",
      checked: cfg.preventSleep,
      click: () => {
        cfg.preventSleep = !cfg.preventSleep;
        syncSleepBlocker();
        configStore.saveSoon();
        sendToast(cfg.preventSleep ? "Suspensão do PC bloqueada" : "Suspensão normal do Windows liberada");
      }
    },
    {
      label: "Detector de Conexão/WebSocket Morta (Auto-reconectar)",
      type: "checkbox",
      checked: cfg.deadSocketGuard,
      click: () => {
        cfg.deadSocketGuard = !cfg.deadSocketGuard;
        configStore.saveSoon();
      }
    },
    {
      label: "Recarregar ao voltar da Suspensão (Wake-up)",
      type: "checkbox",
      checked: cfg.wakeReload,
      click: () => {
        cfg.wakeReload = !cfg.wakeReload;
        configStore.saveSoon();
      }
    },
    {
      label: "Auto-reconectar em queda de internet",
      type: "checkbox",
      checked: cfg.autoReconnect,
      click: () => {
        cfg.autoReconnect = !cfg.autoReconnect;
        configStore.saveSoon();
      }
    },
    { type: "separator" },
    {
      label: "RAM Guard (Auto-reload por teto de memória)",
      submenu: [
        { label: "Desativado (Mais seguro contra pedir login)", type: "radio", checked: cfg.autoReloadMb === 0, click: () => { cfg.autoReloadMb = 0; configStore.saveSoon(); } },
        { label: "Acima de 350 MB por aba (quando ociosa)", type: "radio", checked: cfg.autoReloadMb === 350, click: () => { cfg.autoReloadMb = 350; configStore.saveSoon(); } },
        { label: "Acima de 450 MB por aba (quando ociosa)", type: "radio", checked: cfg.autoReloadMb === 450, click: () => { cfg.autoReloadMb = 450; configStore.saveSoon(); } }
      ]
    },
    {
      label: "Coleta Automática de Lixo (GC V8)",
      submenu: [
        { label: "A cada 10 minutos", type: "radio", checked: cfg.autoTrimMinutes === 10, click: () => { cfg.autoTrimMinutes = 10; configStore.saveSoon(); scheduleAutoTrim(); } },
        { label: "A cada 15 minutos (Padrão)", type: "radio", checked: cfg.autoTrimMinutes === 15, click: () => { cfg.autoTrimMinutes = 15; configStore.saveSoon(); scheduleAutoTrim(); } },
        { label: "A cada 30 minutos", type: "radio", checked: cfg.autoTrimMinutes === 30, click: () => { cfg.autoTrimMinutes = 30; configStore.saveSoon(); scheduleAutoTrim(); } },
        { label: "Desativada", type: "radio", checked: cfg.autoTrimMinutes === 0, click: () => { cfg.autoTrimMinutes = 0; configStore.saveSoon(); scheduleAutoTrim(); } },
        { type: "separator" },
        {
          label: "Limpar cache HTTP em disco agora",
          click: async () => {
            await trimMemory({ clearDiskCache: true });
            sendToast("Cache em disco + RAM limpos");
          }
        }
      ]
    },
    { type: "separator" },
    {
      label: "Controle de Áudio",
      submenu: [
        { label: "Manual por conta", type: "radio", checked: cfg.audioMode === "manual", click: () => { cfg.audioMode = "manual"; syncAudioModes(); configStore.saveSoon(); pushState(); } },
        { label: "Som automático apenas na conta focada", type: "radio", checked: cfg.audioMode === "active-only", click: () => { cfg.audioMode = "active-only"; syncAudioModes(); configStore.saveSoon(); pushState(); } },
        { label: "Silenciar todas as contas", type: "radio", checked: cfg.audioMode === "mute-all", click: () => { cfg.audioMode = "mute-all"; syncAudioModes(); configStore.saveSoon(); pushState(); } }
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
      label: "Atalho Global Boss Key (Ctrl+Alt+B esconde e muta tudo)",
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
      label: "Exportar Backup Leve (.zip sem caches)...",
      click: async () => {
        try {
          configStore.flush();
          eventLog.flush();
          for (const s of cfg.slots) {
            const ses = session.fromPartition(`persist:poke-slot-${s.id}`, { cache: true });
            await ses.cookies.flushStore().catch(() => {});
          }
          const today = new Date().toISOString().slice(0, 10);
          const { canceled, filePath } = await dialog.showSaveDialog(win, {
            title: "Salvar Backup Leve das Contas (sem pastas de cache)",
            defaultPath: path.join(ROOT_DIR, `PokeQuad-Backup-${today}.zip`),
            filters: [{ name: "Arquivo ZIP", extensions: ["zip"] }]
          });
          if (canceled || !filePath) return;
          const res = createLightBackupZip(DATA_DIR, filePath);
          eventLog.add("backup", `Backup exportado (${res.sizeMb} MB, ${res.filesCount} arquivos)`);
          sendToast(`Backup salvo: ${res.sizeMb} MB`);
        } catch {
          sendToast("Erro ao gerar backup");
        }
      }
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
        if (entry && !entry.view.webContents.isDestroyed()) {
          entry.crashes = [];
          clearSlotAlert(slot.id);
          entry.view.webContents.reload();
        }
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

// Esconde também janelas de popout junto com a janela principal (Bug #16)
function hideToTray() {
  if (!win || win.isDestroyed()) return;
  inTrayMode = true;
  win.hide();
  win.setSkipTaskbar(true);
  for (const pw of popoutWindows.values()) {
    if (!pw.isDestroyed()) pw.hide();
  }
  applyFrameRates();
  trimMemory({ clearDiskCache: false }).catch(() => {});
}

function setupTray() {
  const pngPath = path.join(APP_ROOT, "assets", "pokequad.png");
  const pair = createTrayPair(pngPath);
  trayNormalImg = pair.normal;
  trayAlertImg = pair.alert;

  tray = new Tray(trayNormalImg);
  tray.setToolTip("PokeQuad Deck");
  const menu = Menu.buildFromTemplate([
    { label: "Mostrar janela (Ctrl+Alt+B)", click: () => showFromTray() },
    {
      label: "Grade Adaptativa",
      click: () => {
        showFromTray();
        setLayout("grid");
      }
    },
    {
      label: "Reciclar memória (GC)",
      click: () => trimMemory({ clearDiskCache: false })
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

  ipcMain.handle("pq:toggle-central", () => {
    toggleCentral();
    return buildState();
  });
  ipcMain.handle("pqc:get", () => buildCentralSnapshot());
  ipcMain.handle("pqc:close", () => closeCentral());
  ipcMain.handle("pqc:focus", (_ev, { slotId }) => {
    closeCentral();
    if (popoutWindows.has(slotId)) {
      const pw = popoutWindows.get(slotId);
      if (!pw.isDestroyed()) pw.focus();
    } else {
      setLayout("focus", slotId);
    }
  });
  ipcMain.handle("pqc:copy", () => {
    clipboard.writeText(formatReport(buildCentralSnapshot()));
    sendToast("Resumo Quad copiado");
    return true;
  });
  ipcMain.handle("pqc:set-hud", (_ev, patch) => {
    const allowed = ["lowBalls", "lowPotions", "lowHours", "stallMinutes", "badges", "enabled"];
    const merged = { ...cfg.hud };
    for (const key of allowed) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, key)) merged[key] = patch[key];
    }
    cfg.hud = sanitizeHud(merged);
    configStore.saveSoon();
    pushState();
    return buildCentralSnapshot();
  });
  ipcMain.handle("pqc:clear-diary", () => {
    hudTracker.clearDiary();
    return buildCentralSnapshot();
  });

  ipcMain.handle("pq:layout-menu", () => showLayoutMenu());
  ipcMain.handle("pq:profiles-menu", () => showProfilesMenu());
  ipcMain.handle("pq:vault-menu", () => showVaultGlobalMenu());
  ipcMain.handle("pq:watchers-menu", () => showWatchersMenu());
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
      entry.crashes = [];
      clearSlotAlert(slotId);
      entry.view.webContents.reload();
    }
    return buildState();
  });

  ipcMain.handle("pq:reload-all", () => {
    for (const [id, entry] of slotViews.entries()) {
      if (!entry.view.webContents.isDestroyed()) {
        entry.crashes = [];
        clearSlotAlert(id);
        entry.view.webContents.reload();
      }
    }
    return buildState();
  });

  // Avisa quando sai do modo automático para modo manual (Bug #13)
  ipcMain.handle("pq:toggle-mute", (_ev, { slotId }) => {
    const slot = cfg.slots.find((s) => s.id === slotId);
    if (!slot) return buildState();
    if (cfg.audioMode !== "manual") {
      cfg.audioMode = "manual";
      sendToast("Áudio alternado para modo manual");
    }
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
    const beforeMb = computeRamMb();
    await trimMemory({ clearDiskCache: true });

    let recycledCount = 0;
    for (const s of cfg.slots) {
      if (!s.enabled) continue;
      const entry = slotViews.get(s.id);
      if (!entry || entry.status !== "online" || entry.view.webContents.isDestroyed()) continue;
      if (entry.ramMb >= 320 && !(await isLoginFormVisible(entry.view.webContents))) {
        entry.startedAt = Date.now();
        entry.checkLoginAfterReload = true;
        entry.view.webContents.reload();
        recycledCount++;
      }
    }

    if (!NO_GPU_FALLBACK && gpuMb >= 600) {
      const gpuMetric = app.getAppMetrics().find((m) => m.type === "GPU");
      if (gpuMetric && gpuMetric.pid) {
        try {
          expectingGpuClean = true;
          process.kill(gpuMetric.pid);
          lastGpuCleanAt = Date.now();
          gpuBaseMb = 0;
        } catch {
          expectingGpuClean = false;
        }
      }
    }

    const afterMb = computeRamMb();
    const extra = recycledCount > 0 ? ` (${recycledCount} aba(s) reciclada(s))` : "";
    eventLog.add("ram", `Limpeza manual de RAM: ${beforeMb} MB -> ${afterMb} MB${extra}`);
    sendToast(`Limpeza RAM: ${beforeMb} MB → ${afterMb} MB${extra}`);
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

// Monitora quedas do processo de vídeo (GPU); se entrar em loop de falha de driver, reabre via software
app.on("child-process-gone", (_ev, details) => {
  if (!details || details.type !== "GPU") return;
  if (expectingGpuClean) {
    expectingGpuClean = false;
    return;
  }

  const now = Date.now();
  gpuCrashTimes = gpuCrashTimes.filter((t) => now - t < GPU_LOOP_WINDOW_MS);
  gpuCrashTimes.push(now);
  eventLog.add("gpu", `Driver de vídeo (GPU) reiniciou sozinho (${details.reason || "queda"})`);

  if (!NO_GPU_FALLBACK && gpuCrashTimes.length >= GPU_LOOP_MAX && !isQuitting) {
    eventLog.add("gpu", "GPU falhou repetidas vezes — reabrindo sem aceleração de vídeo (--no-gpu)");
    configStore.flush();
    eventLog.flush();
    const cleanArgs = process.argv.slice(1).filter((a) => a !== "--no-gpu");
    const execPath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    app.relaunch({ execPath, args: [...cleanArgs, "--no-gpu"] });
    isQuitting = true;
    app.exit(0);
  }
});

app.whenReady().then(() => {
  app.setAppUserModelId("com.pokequad.deck");
  Menu.setApplicationMenu(null);
  hardenSession(session.defaultSession, false);

  cfg = configStore.load();
  vault.load();
  eventLog.load();
  hudTracker = new HudTracker({ dataDir: DATA_DIR, getConfig: () => cfg });
  hudTracker.load();
  app.userAgentFallback = cleanUserAgent(app.userAgentFallback);

  syncSleepBlocker();

  const icoPath = path.join(APP_ROOT, "assets", "pokequad.ico");
  const appIcon = fs.existsSync(icoPath) ? icoPath : createAppIcon(64);
  registerIpc(appIcon);

  // Inicializa Detector de Conexão/WebSocket Morta (P1)
  livenessMonitor = new LivenessMonitor({
    onDeadSocket: async (slotId) => {
      const slot = cfg.slots.find((s) => s.id === slotId);
      const entry = slotViews.get(slotId);
      if (!slot || !entry || entry.view.webContents.isDestroyed()) return;

      // Se a tela de login estiver aberta, não fica recarregando
      if (await isLoginFormVisible(entry.view.webContents)) return;

      entry.status = "stale";
      eventLog.add("rede", `${slot.name}: WebSocket do jogo caiu`);
      pushState();

      if (cfg.deadSocketGuard) {
        entry.checkLoginAfterReload = true;
        entry.view.webContents.reload();
        sendToast(`Reconectando ${slot.name} (socket inativo)`);
      } else {
        raiseSlotAlert(slotId, "Conexão com servidor caiu");
      }
    }
  });
  livenessMonitor.start();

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
    if (input.type !== "keyDown") return;
    if (input.key === "F11") {
      event.preventDefault();
      toggleImmersiveF11();
    } else if (input.alt && input.key.toLowerCase() === "s") {
      event.preventDefault();
      toggleCentral();
    }
  });

  for (const slot of cfg.slots) {
    if (slot.enabled) createSlotView(slot);
  }

  layoutViews();
  if (!IS_SMOKE) {
    setupTray();
    syncBossShortcut();
  }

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
        const slotName = cfg.slots.find((s) => s.id === slotId)?.name || `Conta ${slotId}`;
        eventLog.add("alerta", `${slotName}: "${phrase}"`);
        raiseSlotAlert(slotId, phrase);
      }
    },
    appIcon
  });
  watcherEngine.start();

  hudTimer = setInterval(() => {
    runHudCollector().catch(() => {});
  }, 5000);
  hudTimer.unref();

  powerMonitor.on("resume", () => {
    if (!cfg.wakeReload) return;
    eventLog.add("sistema", "PC voltou de suspensão — reconectando abas");
    setTimeout(() => {
      let idx = 0;
      for (const entry of slotViews.values()) {
        if (!entry.view.webContents.isDestroyed()) {
          setTimeout(async () => {
            if (!entry.view.webContents.isDestroyed() && !(await isLoginFormVisible(entry.view.webContents))) {
              entry.checkLoginAfterReload = true;
              entry.view.webContents.reload();
            }
          }, idx * 1500);
          idx++;
        }
      }
    }, 4500);
  });

  // Ressincroniza F11 caso o usuário saia da tela cheia pelo Windows (Bug #12)
  win.on("leave-full-screen", () => {
    if (immersiveF11) {
      immersiveF11 = false;
      layoutViews();
      pushState();
    }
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
    eventLog.flush();
  });

  metricsTimer = setInterval(() => {
    if (!inTrayMode) {
      computeRamMb();
      pushState();
    }
  }, 5000);
  metricsTimer.unref();

  ramGuardTimer = setInterval(() => {
    runAutoRamGuard().catch(() => {});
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
        gpuMb,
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
  if (livenessMonitor) livenessMonitor.stop();
  if (hudTimer) clearInterval(hudTimer);
  if (hudTracker) hudTracker.flush();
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
  eventLog.flush();
});
