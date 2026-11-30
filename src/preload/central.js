"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("pokeCentral", {
  get: () => ipcRenderer.invoke("pqc:get"),
  close: () => ipcRenderer.invoke("pqc:close"),
  focus: (slotId) => ipcRenderer.invoke("pqc:focus", { slotId }),
  copy: () => ipcRenderer.invoke("pqc:copy"),
  setHud: (patch) => ipcRenderer.invoke("pqc:set-hud", patch),
  clearDiary: () => ipcRenderer.invoke("pqc:clear-diary"),
  onData: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("pqc:data", handler);
    return () => ipcRenderer.removeListener("pqc:data", handler);
  }
});
