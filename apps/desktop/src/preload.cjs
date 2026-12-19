"use strict";
const { contextBridge, ipcRenderer } = require("electron");
if (process.isMainFrame && location.protocol === "file:") contextBridge.exposeInMainWorld("freeAI", Object.freeze({
  status: () => ipcRenderer.invoke("platform:status"),
  installAndStart: () => ipcRenderer.invoke("platform:install-and-start"),
  chooseFolder: () => ipcRenderer.invoke("platform:choose-folder"),
  start: () => ipcRenderer.invoke("platform:start"),
  stop: () => ipcRenderer.invoke("platform:stop"),
  diagnostics: () => ipcRenderer.invoke("platform:diagnostics"),
  openWeb: () => ipcRenderer.invoke("platform:open-web"),
  settings: () => ipcRenderer.invoke("platform:get-settings"),
  connectServer: (address) => ipcRenderer.invoke("platform:connect-server", String(address)),
  forgetServer: () => ipcRenderer.invoke("platform:forget-server")
}));
