const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("mediamasterDesktop", {
  clientKind: "desktop",
  pickFolder: () => ipcRenderer.invoke("pick-folder"),
  revealInFolder: (p) => ipcRenderer.invoke("reveal-in-folder", p),
  openExternal: (p) => ipcRenderer.invoke("open-external", p),
});
