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

function render(state) {
  if (!state) return;
  currentState = state;

  btnGrid.classList.toggle("active", state.layout === "grid");
  btnEco.classList.toggle("active", Boolean(state.ecoMode));
  btnEco.textContent = state.ecoMode ? "🌿 Eco ON" : "Eco OFF";
  ramVal.textContent = state.ramMb ? `${state.ramMb} MB` : "-- MB";

  const activeSlot = state.slots.find((s) => s.id === state.activeSlotId) || state.slots[0];
  if (activeSlot) {
    zoomVal.textContent = `${Math.round(activeSlot.zoom * 100)}%`;
  }

  // Não re-renderiza os inputs enquanto o usuário estiver digitando um novo nome
  if (editingSlotId !== null) return;

  slotsEl.replaceChildren();
  for (const s of state.slots) {
    const pill = document.createElement("div");
    pill.className = "slot-pill";
    pill.style.setProperty("--slot-color", s.color);
    if (state.activeSlotId === s.id) pill.classList.add("active-slot");
    if (state.layout === "focus" && state.focusedSlot === s.id) pill.classList.add("focused-layout");
    if (!s.enabled) pill.classList.add("paused");

    const dot = document.createElement("span");
    dot.className = `dot ${s.status}`;
    dot.title = `Status: ${s.status}`;

    const nameBtn = document.createElement("button");
    nameBtn.className = "slot-name";
    nameBtn.textContent = `${s.id}. ${s.name}`;
    nameBtn.title = `Clique: Focar tela cheia (Alt+${s.id}) | Duplo clique: Renomear`;

    nameBtn.addEventListener("click", () => {
      if (!s.enabled) return;
      if (state.layout === "focus" && state.focusedSlot === s.id) {
        window.pokeQuad.setLayout("grid");
      } else {
        window.pokeQuad.setLayout("focus", s.id);
      }
    });

    nameBtn.addEventListener("dblclick", (ev) => {
      ev.stopPropagation();
      startRename(pill, nameBtn, s);
    });

    const muteBtn = document.createElement("button");
    muteBtn.className = `mini-btn ${s.muted ? "" : "unmuted"}`;
    muteBtn.textContent = s.muted ? "🔇" : "🔊";
    muteBtn.title = s.muted ? "Ativar som desta conta" : "Mutar esta conta";
    muteBtn.addEventListener("click", () => window.pokeQuad.toggleMute(s.id));

    const reloadBtn = document.createElement("button");
    reloadBtn.className = "mini-btn";
    reloadBtn.textContent = "↻";
    reloadBtn.title = "Recarregar esta conta";
    reloadBtn.addEventListener("click", () => window.pokeQuad.reloadSlot(s.id));

    const powerBtn = document.createElement("button");
    powerBtn.className = `mini-btn ${s.enabled ? "power-on" : ""}`;
    powerBtn.textContent = "⏻";
    powerBtn.title = s.enabled
      ? "Pausar conta e liberar 100% da RAM dela"
      : "Ligar esta conta";
    powerBtn.addEventListener("click", () => window.pokeQuad.toggleSlot(s.id));

    pill.append(dot, nameBtn, muteBtn, reloadBtn, powerBtn);
    slotsEl.appendChild(pill);
  }
}

function startRename(pill, nameBtn, slot) {
  editingSlotId = slot.id;
  const input = document.createElement("input");
  input.className = "rename-input";
  input.value = slot.name;
  input.maxLength = 20;
  nameBtn.replaceWith(input);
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
  ramVal.textContent = "Limpando...";
  render(await window.pokeQuad.trimRam());
});
btnReloadAll.addEventListener("click", () => window.pokeQuad.reloadAll());
btnTray.addEventListener("click", () => window.pokeQuad.hideToTray());

zoomIn.addEventListener("click", () => {
  const id = currentState?.activeSlotId || 1;
  window.pokeQuad.adjustZoom(id, 0.05);
});

zoomOut.addEventListener("click", () => {
  const id = currentState?.activeSlotId || 1;
  window.pokeQuad.adjustZoom(id, -0.05);
});

window.pokeQuad.onState(render);
window.pokeQuad.getState().then(render);
