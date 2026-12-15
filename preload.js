const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("companion", {
  snapshot: () => ipcRenderer.invoke("companion:snapshot"),
  syncArmory: () => ipcRenderer.invoke("companion:sync-armory"),
  syncLogs: () => ipcRenderer.invoke("companion:sync-logs"),
  addReport: text => ipcRenderer.invoke("companion:add-report", text),
  openReport: code => ipcRenderer.invoke("companion:open-report", code),
  play: () => ipcRenderer.invoke("companion:play"),
  bluePost: id => ipcRenderer.invoke("companion:blue-post", id),
  markBlueRead: id => ipcRenderer.invoke("companion:blue-read", id),
  openUrl: url => ipcRenderer.invoke("companion:open-url", url),
  updateSettings: patch => ipcRenderer.invoke("companion:settings", patch),
  saveKeys: (service, keys) => ipcRenderer.invoke("companion:keys", service, keys),
  browseFolder: () => ipcRenderer.invoke("companion:browse"),
  openLink: id => ipcRenderer.invoke("companion:open", id),
  checkUpdates: () => ipcRenderer.invoke("companion:check-updates"),
  installUpdate: () => ipcRenderer.invoke("companion:install-update"),
  onChange: listener => ipcRenderer.on("companion:changed", (_, snapshot) => listener(snapshot)),
  onNewBluePost: listener => ipcRenderer.on("companion:new-blue-post", (_, post, count) => listener(post, count)),
  onOpenBluePost: listener => ipcRenderer.on("companion:open-blue-post", (_, id) => listener(id)),
});
