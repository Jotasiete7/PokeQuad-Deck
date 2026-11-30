"use strict";

// Detector leve de conexão morta via CDP (WebSocket / XHR / Fetch) — 0 MB de RAM extra
const SOCKET_CLOSED_GRACE_MS = 30000; // 30s sem reconectar após fechar o último WebSocket do jogo
const SILENT_AFTER_SOCKET_MS = 180000; // 3 min sem nenhum tráfego após já ter tido socket ativo

function isGameHost(urlStr) {
  try {
    const h = new URL(urlStr).hostname.toLowerCase();
    return h === "pokeidle.io" || h.endsWith(".pokeidle.io");
  } catch {
    return false;
  }
}

class LivenessMonitor {
  constructor({ onDeadSocket }) {
    this.onDeadSocket = onDeadSocket;
    this.entries = new Map();
    this.timer = null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 6000);
    this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const slotId of [...this.entries.keys()]) {
      this.detach(slotId);
    }
  }

  attach(slotId, wc) {
    this.detach(slotId);
    if (!wc || wc.isDestroyed()) return;

    const state = {
      wc,
      attached: false,
      sockets: new Map(), // requestId -> isGame
      everHadGameSocket: false,
      lastSocketClosedAt: 0,
      lastActivityAt: Date.now(),
      lastTriggeredAt: 0
    };

    state.onMessage = (_event, method, params = {}) => {
      const now = Date.now();
      if (method === "Network.webSocketCreated") {
        const game = isGameHost(params.url || "");
        state.sockets.set(params.requestId, game);
        if (game) {
          state.everHadGameSocket = true;
          state.lastActivityAt = now;
          state.lastSocketClosedAt = 0;
        }
      } else if (method === "Network.webSocketFrameReceived" || method === "Network.webSocketFrameSent") {
        if (state.sockets.get(params.requestId)) {
          state.lastActivityAt = now;
          state.lastSocketClosedAt = 0;
        }
      } else if (method === "Network.webSocketClosed") {
        const wasGame = state.sockets.get(params.requestId);
        state.sockets.delete(params.requestId);
        if (wasGame && !this.hasOpenGameSocket(state)) {
          state.lastSocketClosedAt = now;
        }
      } else if (method === "Network.responseReceived") {
        const type = params.type || "";
        if ((type === "XHR" || type === "Fetch" || type === "EventSource") && isGameHost(params.response?.url || "")) {
          state.lastActivityAt = now;
        }
      }
    };

    state.onDetach = () => {
      state.attached = false;
    };

    state.onDevToolsOpened = () => {
      if (state.attached && !wc.isDestroyed()) {
        try { wc.debugger.detach(); } catch {}
        state.attached = false;
      }
    };

    state.onDevToolsClosed = () => {
      this.tryAttachDebugger(state);
    };

    wc.debugger.on("message", state.onMessage);
    wc.debugger.on("detach", state.onDetach);
    wc.on("devtools-opened", state.onDevToolsOpened);
    wc.on("devtools-closed", state.onDevToolsClosed);

    this.entries.set(slotId, state);
    this.tryAttachDebugger(state);
  }

  hasOpenGameSocket(state) {
    for (const isGame of state.sockets.values()) {
      if (isGame) return true;
    }
    return false;
  }

  tryAttachDebugger(state) {
    if (state.attached || !state.wc || state.wc.isDestroyed() || state.wc.isDevToolsOpened()) return;
    try {
      if (!state.wc.debugger.isAttached()) {
        state.wc.debugger.attach("1.3");
      }
      state.attached = true;
      // Buffer 0 bytes (inspirado no IdleDeck 1.8.14): recebe os eventos sem reter corpos de rede na RAM
      state.wc.debugger
        .sendCommand("Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0 })
        .catch(() => {});
    } catch {
      state.attached = false;
    }
  }

  resetSlot(slotId) {
    const st = this.entries.get(slotId);
    if (!st) return;
    st.sockets.clear();
    st.everHadGameSocket = false;
    st.lastSocketClosedAt = 0;
    st.lastActivityAt = Date.now();
  }

  detach(slotId) {
    const st = this.entries.get(slotId);
    if (!st) return;
    this.entries.delete(slotId);
    if (!st.wc.isDestroyed()) {
      st.wc.debugger.removeListener("message", st.onMessage);
      st.wc.debugger.removeListener("detach", st.onDetach);
      st.wc.removeListener("devtools-opened", st.onDevToolsOpened);
      st.wc.removeListener("devtools-closed", st.onDevToolsClosed);
      if (st.attached) {
        try { st.wc.debugger.detach(); } catch {}
      }
    }
  }

  tick() {
    const now = Date.now();
    for (const [slotId, st] of this.entries.entries()) {
      if (!st.attached || !st.everHadGameSocket || st.wc.isDestroyed() || st.wc.isLoading()) continue;
      if (now - st.lastTriggeredAt < 60000) continue; // Cooldown de 60s entre disparos

      const hasOpen = this.hasOpenGameSocket(st);
      const closedTooLong =
        !hasOpen && st.lastSocketClosedAt > 0 && now - st.lastSocketClosedAt >= SOCKET_CLOSED_GRACE_MS;
      const silentTooLong =
        !hasOpen && now - st.lastActivityAt >= SILENT_AFTER_SOCKET_MS;

      if (closedTooLong || silentTooLong) {
        st.lastTriggeredAt = now;
        st.everHadGameSocket = false;
        st.lastSocketClosedAt = 0;
        this.onDeadSocket(slotId);
      }
    }
  }
}

module.exports = { LivenessMonitor };
