"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("pokeQuad", {
  getState: () => ipcRenderer.invoke("pq:get-state"),
  setLayout: (layout, slotId) => ipcRenderer.invoke("pq:set-layout", { layout, slotId }),
  cycleLayout: () => ipcRenderer.invoke("pq:cycle-layout"),
  showLayoutMenu: () => ipcRenderer.invoke("pq:layout-menu"),
  showProfilesMenu: () => ipcRenderer.invoke("pq:profiles-menu"),
  saveCustomProfile: (name) => ipcRenderer.invoke("pq:save-profile", { name }),
  showWatchersMenu: () => ipcRenderer.invoke("pq:watchers-menu"),
  showVaultMenu: () => ipcRenderer.invoke("pq:vault-menu"),
  toggleCentral: () => ipcRenderer.invoke("pq:toggle-central"),
  addWatcherPhrase: (text) => ipcRenderer.invoke("pq:add-watcher", { text }),
  showSettingsMenu: () => ipcRenderer.invoke("pq:settings-menu"),
  toggleSlot: (slotId) => ipcRenderer.invoke("pq:toggle-slot", { slotId }),
  focusOrAckSlot: (slotId) => ipcRenderer.invoke("pq:ack-slot", { slotId }),
  reloadSlot: (slotId) => ipcRenderer.invoke("pq:reload-slot", { slotId }),
  reloadAll: () => ipcRenderer.invoke("pq:reload-all"),
  toggleMute: (slotId) => ipcRenderer.invoke("pq:toggle-mute", { slotId }),
  adjustZoom: (slotId, delta) => ipcRenderer.invoke("pq:adjust-zoom", { slotId, delta }),
  renameSlot: (slotId, name) => ipcRenderer.invoke("pq:rename-slot", { slotId, name }),
  showSlotMenu: (slotId) => ipcRenderer.invoke("pq:slot-menu", { slotId }),
  toggleEco: () => ipcRenderer.invoke("pq:toggle-eco"),
  trimRam: () => ipcRenderer.invoke("pq:trim-ram"),
  hideToTray: () => ipcRenderer.invoke("pq:hide-to-tray"),
  winMinimize: () => ipcRenderer.invoke("pq:win-minimize"),
  winMaximize: () => ipcRenderer.invoke("pq:win-maximize"),
  winClose: () => ipcRenderer.invoke("pq:win-close"),
  onStartRename: (cb) => {
    const handler = (_ev, slotId) => cb(slotId);
    ipcRenderer.on("pq:start-rename", handler);
    return () => ipcRenderer.removeListener("pq:start-rename", handler);
  },
  onPromptInput: (cb) => {
    const handler = (_ev, payload) => cb(payload);
    ipcRenderer.on("pq:prompt-input", handler);
    return () => ipcRenderer.removeListener("pq:prompt-input", handler);
  },
  onToast: (cb) => {
    const handler = (_ev, msg) => cb(msg);
    ipcRenderer.on("pq:toast", handler);
    return () => ipcRenderer.removeListener("pq:toast", handler);
  },
  onState: (cb) => {
    const handler = (_ev, state) => cb(state);
    ipcRenderer.on("pq:state", handler);
    return () => ipcRenderer.removeListener("pq:state", handler);
  }
});
