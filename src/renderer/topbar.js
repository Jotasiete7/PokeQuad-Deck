"use strict";

let currentState = null;
let editingSlotId = null;

const btnGrid = document.getElementById("btn-grid");
const slotsEl = document.getElementById("slots");
const btnEco = document.getElementById("btn-eco");
const btnRam = document.getElementById("btn-ram");
const ramVal = document.getElementById("ram-val");
const zoomVal = document.getElementById("zoom-val");
const zoomIn = document.getElementById("zoom-in");
const zoomOut = document.getElementById("zoom-out");
const btnReloadAll = document.getElementById("btn-reload-all");
const btnTray = document.getElementById("btn-tray");
const winMin = document.getElementById("win-min");
const winMax = document.getElementById("win-max");
const winMaxIcon = document.getElementById("win-max-icon");
const winClose = document.getElementById("win-close");

const SVG_NS = "http://www.w3.org/2000/svg";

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

function updateMaxIcon(maximized) {
  winMaxIcon.replaceChildren();
  if (maximized) {
    const p1 = document.createElementNS(SVG_NS, "rect");
    p1.setAttribute("x", "1.8");
    p1.setAttribute("y", "3.5");
    p1.setAttribute("width", "6.7");
    p1.setAttribute("height", "6.7");
    p1.setAttribute("rx", "0.6");
    const p2 = document.createElementNS(SVG_NS, "path");
    p2.setAttribute("d", "M3.8 3.5V2.3c0-.4.3-.6.6-.6h5.3c.4 0 .6.2.6.6v5.3c0 .4-.2.6-.6.6H8.5");
    winMaxIcon.append(p1, p2);
  } else {
    const r = document.createElementNS(SVG_NS, "rect");
    r.setAttribute("x", "2");
    r.setAttribute("y", "2");
    r.setAttribute("width", "8");
    r.setAttribute("height", "8");
    r.setAttribute("rx", "0.8");
    winMaxIcon.appendChild(r);
  }
}

function render(state) {
  if (!state) return;
  currentState = state;

  btnGrid.classList.toggle("active", state.layout === "grid");
  btnEco.classList.toggle("eco-active", Boolean(state.ecoMode));
  ramVal.textContent = state.ramMb ? `${state.ramMb} MB` : "-- MB";
  updateMaxIcon(Boolean(state.maximized));

  const activeSlot = state.slots.find((s) => s.id === state.activeSlotId) || state.slots[0];
  if (activeSlot) {
    zoomVal.textContent = `${Math.round(activeSlot.zoom * 100)}%`;
  }

  if (editingSlotId !== null) return;

  slotsEl.replaceChildren();
  for (const s of state.slots) {
    const tab = document.createElement("div");
    tab.className = "tab";
    tab.dataset.slotId = String(s.id);
    if (state.activeSlotId === s.id) tab.classList.add("is-active");
    if (state.layout === "focus" && state.focusedSlot === s.id) tab.classList.add("is-focused");
    if (!s.enabled) tab.classList.add("is-paused");
    if (s.enabled && !s.muted) tab.classList.add("sound-on");

    tab.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      window.pokeQuad.showSlotMenu(s.id);
    });

    const dot = document.createElement("span");
    dot.className = `status-dot ${s.status}`;
    dot.title = `Status: ${s.status}`;

    const labelBtn = document.createElement("button");
    labelBtn.className = "tab-label";
    labelBtn.textContent = s.name;
    labelBtn.title = `${s.name} — Clique: Expandir/Grade (Alt+${s.id}) · Direito: Opções`;

    labelBtn.addEventListener("click", () => {
      if (!s.enabled) {
        window.pokeQuad.toggleSlot(s.id);
        return;
      }
      if (state.layout === "focus" && state.focusedSlot === s.id) {
        window.pokeQuad.setLayout("grid");
      } else {
        window.pokeQuad.setLayout("focus", s.id);
      }
    });

    labelBtn.addEventListener("dblclick", (ev) => {
      ev.stopPropagation();
      startRename(s.id);
    });

    const actions = document.createElement("div");
    actions.className = "tab-actions";

    // Áudio (Speaker / Muted SVG)
    const muteBtn = document.createElement("button");
    muteBtn.className = `tab-icon ${s.muted ? "tab-act-hide" : "sound-active"}`;
    muteBtn.title = s.muted ? "Ativar áudio" : "Silenciar";
    muteBtn.appendChild(
      s.muted
        ? makeSvg(["M8.5 3.5 5 6.5H2.5v3H5l3.5 3V3.5z", "M11.5 6.5l3 3", "M14.5 6.5l-3 3"])
        : makeSvg(["M8.5 3.5 5 6.5H2.5v3H5l3.5 3V3.5z", "M11.3 5.7a3.2 3.2 0 0 1 0 4.6"])
    );
    muteBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      window.pokeQuad.toggleMute(s.id);
    });

    // Reload SVG
    const reloadBtn = document.createElement("button");
    reloadBtn.className = "tab-icon tab-act-hide";
    reloadBtn.title = "Recarregar aba";
    reloadBtn.appendChild(makeSvg(["M13 8a5 5 0 1 1-1.3-3.4", "M13 3v2.5h-2.5"]));
    reloadBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      window.pokeQuad.reloadSlot(s.id);
    });

    // Power / Pause RAM SVG
    const powerBtn = document.createElement("button");
    powerBtn.className = "tab-icon tab-act-hide";
    powerBtn.title = s.enabled ? "Pausar conta (liberar RAM)" : "Iniciar conta";
    powerBtn.appendChild(makeSvg(["M8 2.5v5", "M4.8 4.4a5 5 0 1 0 6.4 0"]));
    powerBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      window.pokeQuad.toggleSlot(s.id);
    });

    actions.append(muteBtn, reloadBtn, powerBtn);
    tab.append(dot, labelBtn, actions);
    slotsEl.appendChild(tab);
  }
}

function startRename(slotId) {
  if (!currentState) return;
  const slot = currentState.slots.find((s) => s.id === slotId);
  const tab = slotsEl.querySelector(`.tab[data-slot-id="${slotId}"]`);
  const labelBtn = tab?.querySelector(".tab-label");
  if (!slot || !labelBtn) return;

  editingSlotId = slot.id;
  const input = document.createElement("input");
  input.className = "rename-input";
  input.value = slot.name;
  input.maxLength = 20;
  labelBtn.replaceWith(input);
  input.focus();
  input.select();

  const finish = async (save) => {
    if (editingSlotId !== slot.id) return;
    const val = input.value.trim();
    editingSlotId = null;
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

btnGrid.addEventListener("click", () => window.pokeQuad.setLayout("grid"));
btnEco.addEventListener("click", () => window.pokeQuad.toggleEco());
btnRam.addEventListener("click", async () => {
  ramVal.textContent = "...";
  render(await window.pokeQuad.trimRam());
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
window.pokeQuad.onState(render);
window.pokeQuad.getState().then(render);
