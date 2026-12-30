const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("fbApp", {
  saveExportFile: (payload) => ipcRenderer.invoke("save-export-file", payload),
  exportProfileBundle: (payload) => ipcRenderer.invoke("export-profile-bundle", payload),
  onProfileExportProgress: (cb) => ipcRenderer.on("profile-export-progress", (_e, d) => cb(d)),
  openOutputFolder: (subPath) => ipcRenderer.invoke("open-output-folder", subPath),
  openExternalUrl: (url) => ipcRenderer.invoke("open-external-url", url),
  loadBatchesCache: () => ipcRenderer.invoke("load-batches-cache"),
  saveBatchesCache: (payload) => ipcRenderer.invoke("save-batches-cache", payload),
  getAppMeta: () => ipcRenderer.invoke("get-app-meta"),
  saveUpdateConfig: (cfg) => ipcRenderer.invoke("save-update-config", cfg),
  checkUpdate: (repo) => ipcRenderer.invoke("check-update", repo),
  applyUpdate: (info) => ipcRenderer.invoke("apply-update", info),
  onUpdateProgress: (cb) => ipcRenderer.on("update-download-progress", (_e, d) => cb(d))
});
