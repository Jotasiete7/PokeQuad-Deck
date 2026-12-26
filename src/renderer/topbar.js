"use strict";

let currentState = null;
let editingSlotId = null;
let toastTimer = null;
let lastLayoutSig = "";
let lastMaximized = null;

/** @type {Map<number, { tab: HTMLElement, dot: HTMLElement, labelBtn: HTMLButtonElement, popBadge: HTMLElement, muteBtn: HTMLButtonElement, reloadBtn: HTMLButtonElement, closeOrOpenBtn: HTMLButtonElement, lastMuted: boolean | null, lastEnabled: boolean | null }>} */
const tabDomMap = new Map();

const btnLayout = document.getElementById("btn-layout");
const btnLayoutMenu = document.getElementById("btn-layout-menu");
const layoutIcon = document.getElementById("layout-icon");
const layoutLabel = document.getElementById("layout-label");
const btnProfiles = document.getElementById("btn-profiles");
const inlinePromptBox = document.getElementById("inline-prompt-box");
const inlinePromptInput = document.getElementById("inline-prompt-input");
const slotsEl = document.getElementById("slots");
const toastEl = document.getElementById("toast");
const btnEco = document.getElementById("btn-eco");
const btnRam = document.getElementById("btn-ram");
const ramVal = document.getElementById("ram-val");
const zoomVal = document.getElementById("zoom-val");
const zoomIn = document.getElementById("zoom-in");
const zoomOut = document.getElementById("zoom-out");
const btnCentral = document.getElementById("btn-central");
const btnVault = document.getElementById("btn-vault");
const btnWatchers = document.getElementById("btn-watchers");
const watcherDot = document.getElementById("watcher-dot");
const btnReloadAll = document.getElementById("btn-reload-all");
const btnSettings = document.getElementById("btn-settings");
const btnTray = document.getElementById("btn-tray");
const winMin = document.getElementById("win-min");
const winMax = document.getElementById("win-max");
const winMaxIcon = document.getElementById("win-max-icon");
const winClose = document.getElementById("win-close");

const SVG_NS = "http://www.w3.org/2000/svg";

function showToast(text) {
  if (!text) return;
  toastEl.textContent = text;
  toastEl.classList.add("visible");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove("visible");
  }, 2600);
}

function makeSvg(paths, viewBox = "0 0 16 16", size = 12) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

function updateLayoutIndicator(state) {
  const count = state.enabledCount || 0;
  const sig = `${state.layout}:${count}`;
  if (sig === lastLayoutSig) return;
  lastLayoutSig = sig;

  layoutIcon.replaceChildren();

  if (state.layout === "main") {
    layoutLabel.textContent = "Main";
    const r1 = document.createElementNS(SVG_NS, "rect");
    r1.setAttribute("x", "2"); r1.setAttribute("y", "2"); r1.setAttribute("width", "7"); r1.setAttribute("height", "12"); r1.setAttribute("rx", "1");
    const r2 = document.createElementNS(SVG_NS, "rect");
    r2.setAttribute("x", "11"); r2.setAttribute("y", "2"); r2.setAttribute("width", "3"); r2.setAttribute("height", "5"); r2.setAttribute("rx", "0.8");
    const r3 = document.createElementNS(SVG_NS, "rect");
    r3.setAttribute("x", "11"); r3.setAttribute("y", "9"); r3.setAttribute("width", "3"); r3.setAttribute("height", "5"); r3.setAttribute("rx", "0.8");
    layoutIcon.append(r1, r2, r3);
  } else if (state.layout === "columns") {
    layoutLabel.textContent = "Colunas";
    for (const x of [2, 6.5, 11]) {
      const r = document.createElementNS(SVG_NS, "rect");
      r.setAttribute("x", String(x)); r.setAttribute("y", "2"); r.setAttribute("width", "3"); r.setAttribute("height", "12"); r.setAttribute("rx", "0.8");
      layoutIcon.appendChild(r);
    }
  } else if (state.layout === "focus" || count === 1) {
    layoutLabel.textContent = count === 1 ? "Solo" : "Foco";
    const r = document.createElementNS(SVG_NS, "rect");
    r.setAttribute("x", "2"); r.setAttribute("y", "2"); r.setAttribute("width", "12"); r.setAttribute("height", "12"); r.setAttribute("rx", "1.5");
    layoutIcon.appendChild(r);
  } else {
    layoutLabel.textContent = count === 2 ? "1×2" : count === 3 ? "Trio" : "2×2";
    for (const [x, y] of [[2, 2], [9, 2], [2, 9], [9, 9]]) {
      const r = document.createElementNS(SVG_NS, "rect");
      r.setAttribute("x", String(x)); r.setAttribute("y", String(y)); r.setAttribute("width", "5"); r.setAttribute("height", "5"); r.setAttribute("rx", "1");
      layoutIcon.appendChild(r);
    }
  }
}

function updateMaxIcon(maximized) {
  if (maximized === lastMaximized) return;
  lastMaximized = maximized;
  winMaxIcon.replaceChildren();
  if (maximized) {
    const p1 = document.createElementNS(SVG_NS, "rect");
    p1.setAttribute("x", "1.8"); p1.setAttribute("y", "3.5"); p1.setAttribute("width", "6.7"); p1.setAttribute("height", "6.7"); p1.setAttribute("rx", "0.6");
    const p2 = document.createElementNS(SVG_NS, "path");
    p2.setAttribute("d", "M3.8 3.5V2.3c0-.4.3-.6.6-.6h5.3c.4 0 .6.2.6.6v5.3c0 .4-.2.6-.6.6H8.5");
    winMaxIcon.append(p1, p2);
  } else {
    const r = document.createElementNS(SVG_NS, "rect");
    r.setAttribute("x", "2"); r.setAttribute("y", "2"); r.setAttribute("width", "8"); r.setAttribute("height", "8"); r.setAttribute("rx", "0.8");
    winMaxIcon.appendChild(r);
  }
}

function fmtK(n) {
  if (n === null || n === undefined) return "—";
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(".", ",")}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(".", ",")}k`;
  return String(n);
}

function fmtH(h) {
  if (h === null || h === undefined || !Number.isFinite(h)) return "";
  if (h > 99) return ">99h";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))}min`;
  return `${Math.floor(h)}h${String(Math.round((h % 1) * 60)).padStart(2, "0")}`;
}

function hudTagOf(s) {
  const h = s.hud;
  if (!s.enabled || !h || h.login) return "";
  const parts = [];
  if (h.balls !== null) parts.push(`Bolas ${fmtK(h.balls)}${h.hoursBalls ? ` (~${fmtH(h.hoursBalls)})` : ""}`);
  if (h.potions !== null) parts.push(`Poções ${fmtK(h.potions)}${h.hoursPotions ? ` (~${fmtH(h.hoursPotions)})` : ""}`);
  if (h.sessionOpen && h.shinySeen !== null) parts.push(`Shiny ${h.shinySeen}/${h.shinyCaught ?? 0}`);
  if (h.capStatus === "full") parts.push("DEPOT/COLEÇÃO CHEIO");
  if (h.stalled) parts.push("HUNT PARADA");
  return parts.length ? ` · ${parts.join(" · ")}` : "";
}

function buildMeta(meta, h) {
  meta.replaceChildren();
  if (h.stalled) {
    const p = document.createElement("span");
    p.className = "mi";
    p.appendChild(makeSvg(["M6 4v8", "M10 4v8"], "0 0 16 16", 9));
    meta.appendChild(p);
  }
  if (h.balls !== null) {
    const b = document.createElement("span");
    b.className = "mi";
    b.appendChild(makeSvg(["M2.5 8a5.5 5.5 0 1 0 11 0a5.5 5.5 0 1 0 -11 0", "M2.5 8h11"], "0 0 16 16", 9));
    b.appendChild(document.createTextNode(fmtK(h.balls)));
    meta.appendChild(b);
  }
  if (h.sessionOpen && h.shinySeen !== null) {
    const st = document.createElement("span");
    st.className = `mi${h.shinySeen > 0 ? " shiny-hit" : ""}`;
    st.appendChild(makeSvg(["M8 2l1.6 3.9L14 6.3l-3.3 2.8 1 4.2L8 11.1l-3.7 2.2 1-4.2L2 6.3l4.4-.4z"], "0 0 16 16", 9));
    st.appendChild(document.createTextNode(`${h.shinySeen}/${h.shinyCaught ?? 0}`));
    meta.appendChild(st);
  }
}

// Cria o nó DOM da aba apenas 1 vez; atualizações posteriores são 100% incrementais (Bug #11)
function ensureTabDom(slotId) {
  if (tabDomMap.has(slotId)) return tabDomMap.get(slotId);

  const tab = document.createElement("div");
  tab.className = "tab";
  tab.dataset.slotId = String(slotId);

  tab.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    window.pokeQuad.showSlotMenu(slotId);
  });

  const dot = document.createElement("span");
  dot.className = "status-dot";

  const labelBtn = document.createElement("button");
  labelBtn.className = "tab-label";

  labelBtn.addEventListener("click", () => {
    const s = currentState?.slots.find((item) => item.id === slotId);
    if (!s) return;
    if (!s.enabled) {
      window.pokeQuad.toggleSlot(slotId);
      return;
    }
    if (s.popout || s.alertText) {
      window.pokeQuad.focusOrAckSlot(slotId);
      if (s.popout) return;
    }
    if (currentState.layout === "main") {
      window.pokeQuad.setLayout("main", slotId);
    } else if (currentState.layout === "focus" && currentState.focusedSlot === slotId) {
      window.pokeQuad.setLayout("grid");
    } else {
      window.pokeQuad.setLayout("focus", slotId);
    }
  });

  labelBtn.addEventListener("dblclick", (ev) => {
    ev.stopPropagation();
    startRename(slotId);
  });

  const popBadge = document.createElement("span");
  popBadge.className = "popout-badge hidden";
  popBadge.title = "Destacada em janela separada";
  popBadge.appendChild(makeSvg(["M9 3h4v4", "M13 3 7.5 8.5", "M6 4H3.5v8.5H12V10"], "0 0 16 16", 10));

  const actions = document.createElement("div");
  actions.className = "tab-actions";

  const muteBtn = document.createElement("button");
  muteBtn.className = "tab-icon";
  muteBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    window.pokeQuad.toggleMute(slotId);
  });

  const reloadBtn = document.createElement("button");
  reloadBtn.className = "tab-icon tab-act-hide";
  reloadBtn.title = "Recarregar conta";
  reloadBtn.appendChild(makeSvg(["M13 8a5 5 0 1 1-1.3-3.4", "M13 3v2.5h-2.5"]));
  reloadBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    window.pokeQuad.reloadSlot(slotId);
  });

  const closeOrOpenBtn = document.createElement("button");
  closeOrOpenBtn.className = "tab-icon tab-act-hide";
  closeOrOpenBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    window.pokeQuad.toggleSlot(slotId);
  });

  actions.append(muteBtn, reloadBtn, closeOrOpenBtn);

  const meta = document.createElement("span");
  meta.className = "tab-meta hidden";

  tab.append(dot, labelBtn, meta, popBadge, actions);
  slotsEl.appendChild(tab);

  const refs = {
    tab,
    dot,
    labelBtn,
    popBadge,
    muteBtn,
    reloadBtn,
    closeOrOpenBtn,
    meta,
    metaSig: "",
    lastMuted: null,
    lastEnabled: null
  };
  tabDomMap.set(slotId, refs);
  return refs;
}

function render(state) {
  if (!state) return;
  currentState = state;

  updateLayoutIndicator(state);
  btnEco.classList.toggle("eco-active", Boolean(state.ecoMode));
  btnCentral.classList.toggle("central-on", Boolean(state.centralOpen));
  btnWatchers.classList.toggle("watchers-on", Boolean(state.watchersEnabled && state.activeWatchersCount > 0));
  watcherDot.classList.toggle("hidden", !(state.alertCount > 0));

  const nextRamText = state.ramMb ? `${state.ramMb} MB` : "-- MB";
  if (ramVal.textContent !== nextRamText) ramVal.textContent = nextRamText;
  updateMaxIcon(Boolean(state.maximized));

  const activeSlot = state.slots.find((s) => s.id === state.activeSlotId) || state.slots[0];
  if (activeSlot) {
    const nextZoomText = `${Math.round(activeSlot.zoom * 100)}%`;
    if (zoomVal.textContent !== nextZoomText) zoomVal.textContent = nextZoomText;
  }

  for (const s of state.slots) {
    const refs = ensureTabDom(s.id);
    const { tab, dot, labelBtn, popBadge, muteBtn, reloadBtn, closeOrOpenBtn } = refs;

    tab.classList.toggle("is-active", Boolean(s.enabled && state.activeSlotId === s.id));
    tab.classList.toggle(
      "is-focused",
      Boolean(s.enabled && !s.popout && (state.layout === "focus" || state.layout === "main") && state.focusedSlot === s.id)
    );
    tab.classList.toggle("has-alert", Boolean(s.alertText));
    tab.classList.toggle("is-paused", !s.enabled);
    tab.classList.toggle("sound-on", Boolean(s.enabled && !s.effectiveMuted));

    const dotCls = `status-dot ${s.status}${s.alertText ? " alerting" : ""}`;
    if (dot.className !== dotCls) dot.className = dotCls;

    if (editingSlotId !== s.id) {
      if (labelBtn.textContent !== s.name) labelBtn.textContent = s.name;
      const ramTag = s.enabled && s.ramMb ? ` · ${s.ramMb} MB` : "";
      const alertTag = s.alertText ? ` · ALERTA: "${s.alertText}"` : "";
      const nextTitle = s.enabled
        ? `${s.name}${ramTag}${hudTagOf(s)}${alertTag} — Clique: Focar · Direito: Opções / Cofre / Popout`
        : `${s.name} (Fechada) — Clique para abrir esta conta`;
      if (labelBtn.title !== nextTitle) labelBtn.title = nextTitle;
    }

    const h = s.hud;
    const showMeta = Boolean(
      state.hudBadges && s.enabled && h && !h.login && (h.balls !== null || (h.sessionOpen && h.shinySeen !== null) || h.stalled)
    );
    refs.meta.classList.toggle("hidden", !showMeta);
    if (showMeta) {
      const sig = [h.balls, h.sessionOpen, h.shinySeen, h.shinyCaught, h.lowBalls, h.lowPotions, h.capStatus, h.stalled].join("|");
      if (refs.metaSig !== sig) {
        refs.metaSig = sig;
        buildMeta(refs.meta, h);
        refs.meta.classList.toggle("warn", Boolean(h.lowBalls || h.lowPotions || h.capStatus === "near"));
        refs.meta.classList.toggle("bad", Boolean(h.stalled || h.capStatus === "full"));
      }
    }

    popBadge.classList.toggle("hidden", !s.popout);
    muteBtn.classList.toggle("hidden", !s.enabled);
    reloadBtn.classList.toggle("hidden", !s.enabled);

    if (s.enabled && refs.lastMuted !== s.effectiveMuted) {
      refs.lastMuted = s.effectiveMuted;
      muteBtn.className = `tab-icon ${s.effectiveMuted ? "tab-act-hide" : "sound-active"}`;
      muteBtn.title = s.effectiveMuted ? "Ativar áudio" : "Silenciar";
      muteBtn.replaceChildren(
        s.effectiveMuted
          ? makeSvg(["M8.5 3.5 5 6.5H2.5v3H5l3.5 3V3.5z", "M11.5 6.5l3 3", "M14.5 6.5l-3 3"])
          : makeSvg(["M8.5 3.5 5 6.5H2.5v3H5l3.5 3V3.5z", "M11.3 5.7a3.2 3.2 0 0 1 0 4.6"])
      );
    }

    if (refs.lastEnabled !== s.enabled) {
      refs.lastEnabled = s.enabled;
      closeOrOpenBtn.title = s.enabled ? "Fechar esta conta e liberar RAM" : "Abrir esta conta";
      closeOrOpenBtn.replaceChildren(
        s.enabled
          ? makeSvg(["M4.5 4.5l7 7", "M11.5 4.5l-7 7"])
          : makeSvg(["M8 3.5v9", "M3.5 8h9"])
      );
    }
  }
}

function startRename(slotId) {
  if (!currentState) return;
  const slot = currentState.slots.find((s) => s.id === slotId);
  const refs = tabDomMap.get(slotId);
  if (!slot || !refs || editingSlotId !== null) return;

  editingSlotId = slot.id;
  const input = document.createElement("input");
  input.className = "rename-input";
  input.value = slot.name;
  input.maxLength = 20;
  refs.labelBtn.replaceWith(input);
  input.focus();
  input.select();

  const finish = async (save) => {
    if (editingSlotId !== slot.id) return;
    const val = input.value.trim();
    editingSlotId = null;
    input.replaceWith(refs.labelBtn);
    if (save && val) {
      render(await window.pokeQuad.renameSlot(slot.id, val));
    } else {
      render(currentState);
    }
  };

  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") finish(true);
    if (ev.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
}

function openInlinePrompt({ kind, placeholder }) {
  inlinePromptBox.classList.remove("hidden");
  inlinePromptInput.value = "";
  inlinePromptInput.placeholder = placeholder || "Digite...";
  inlinePromptInput.focus();

  const closePrompt = async (save) => {
    if (inlinePromptBox.classList.contains("hidden")) return;
    const val = inlinePromptInput.value.trim();
    inlinePromptBox.classList.add("hidden");
    if (!save || !val) return;
    if (kind === "watcher") {
      render(await window.pokeQuad.addWatcherPhrase(val));
    } else {
      render(await window.pokeQuad.saveCustomProfile(val));
    }
  };

  inlinePromptInput.onkeydown = (ev) => {
    if (ev.key === "Enter") closePrompt(true);
    if (ev.key === "Escape") closePrompt(false);
  };
  inlinePromptInput.onblur = () => closePrompt(true);
}

btnLayout.addEventListener("click", () => window.pokeQuad.cycleLayout());
btnLayout.addEventListener("contextmenu", (ev) => {
  ev.preventDefault();
  window.pokeQuad.showLayoutMenu();
});
btnLayoutMenu.addEventListener("click", () => window.pokeQuad.showLayoutMenu());
btnProfiles.addEventListener("click", () => window.pokeQuad.showProfilesMenu());
btnCentral.addEventListener("click", () => window.pokeQuad.toggleCentral());
btnVault.addEventListener("click", () => window.pokeQuad.showVaultMenu());
btnWatchers.addEventListener("click", () => window.pokeQuad.showWatchersMenu());
btnSettings.addEventListener("click", () => window.pokeQuad.showSettingsMenu());

btnEco.addEventListener("click", () => window.pokeQuad.toggleEco());
btnRam.addEventListener("click", async () => {
  ramVal.textContent = "...";
  render(await window.pokeQuad.trimRam());
  showToast("Memória reciclada (GC)");
});
btnReloadAll.addEventListener("click", () => window.pokeQuad.reloadAll());
btnTray.addEventListener("click", () => window.pokeQuad.hideToTray());

zoomIn.addEventListener("click", () => {
  window.pokeQuad.adjustZoom(currentState?.activeSlotId || 1, 0.05);
});
zoomOut.addEventListener("click", () => {
  window.pokeQuad.adjustZoom(currentState?.activeSlotId || 1, -0.05);
});

winMin.addEventListener("click", () => window.pokeQuad.winMinimize());
winMax.addEventListener("click", () => window.pokeQuad.winMaximize());
winClose.addEventListener("click", () => window.pokeQuad.winClose());

window.pokeQuad.onStartRename((slotId) => startRename(slotId));
window.pokeQuad.onPromptInput((payload) => openInlinePrompt(payload));
window.pokeQuad.onToast((msg) => showToast(msg));
window.pokeQuad.onState(render);
window.pokeQuad.getState().then(render);
