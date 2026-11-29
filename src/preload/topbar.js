"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("pokeQuad", {
  getState: () => ipcRenderer.invoke("pq:get-state"),
  setLayout: (layout, slotId) => ipcRenderer.invoke("pq:set-layout", { layout, slotId }),
  toggleSlot: (slotId) => ipcRenderer.invoke("pq:toggle-slot", { slotId }),
  reloadSlot: (slotId) => ipcRenderer.invoke("pq:reload-slot", { slotId }),
  reloadAll: () => ipcRenderer.invoke("pq:reload-all"),
  toggleMute: (slotId) => ipcRenderer.invoke("pq:toggle-mute", { slotId }),
  adjustZoom: (slotId, delta) => ipcRenderer.invoke("pq:adjust-zoom", { slotId, delta }),
  renameSlot: (slotId, name) => ipcRenderer.invoke("pq:rename-slot", { slotId, name }),
  toggleEco: () => ipcRenderer.invoke("pq:toggle-eco"),
  trimRam: () => ipcRenderer.invoke("pq:trim-ram"),
  hideToTray: () => ipcRenderer.invoke("pq:hide-to-tray"),
  onState: (cb) => {
    const handler = (_ev, state) => cb(state);
    ipcRenderer.on("pq:state", handler);
    return () => ipcRenderer.removeListener("pq:state", handler);
  }
});
