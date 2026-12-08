const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desk", {
  get: () => ipcRenderer.invoke("win:get"),
  pin: (on) => ipcRenderer.send("win:pin", on),
  opacity: (v) => ipcRenderer.send("win:opacity", v),
  minimize: () => ipcRenderer.send("win:min"),
  close: () => ipcRenderer.send("win:close"),
  autostart: (on) => ipcRenderer.send("win:autostart", on),
  open: (url) => ipcRenderer.send("open:url", url),
});
