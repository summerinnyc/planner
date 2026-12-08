// Summer 데스크메이트 — a small always-on-top window for the Summer planner.
const { app, BrowserWindow, ipcMain, shell, screen } = require("electron");
const path = require("path");
const fs = require("fs");

const W = 380, H = 620;
const prefsFile = () => path.join(app.getPath("userData"), "window.json");
function readPrefs() {
  try { return JSON.parse(fs.readFileSync(prefsFile(), "utf8")); } catch (e) { return {}; }
}
function writePrefs(p) {
  try { fs.writeFileSync(prefsFile(), JSON.stringify(Object.assign(readPrefs(), p))); } catch (e) {}
}
// keep the saved position only if it is still on one of the screens
function onScreen(b) {
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x >= a.x - 40 && b.y >= a.y - 10 && b.x + 80 <= a.x + a.width && b.y + 40 <= a.y + a.height;
  });
}

let win = null;
function createWindow() {
  const prefs = readPrefs();
  const opts = {
    width: W, height: H, minWidth: 340, minHeight: 460,
    frame: false, transparent: true, backgroundColor: "#00000000",
    resizable: true, maximizable: false, fullscreenable: false,
    alwaysOnTop: prefs.pinned !== false,
    skipTaskbar: false, show: false,
    title: "Summer 데스크메이트",
    icon: path.join(__dirname, "renderer", "icon.png"),
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false },
  };
  if (prefs.bounds && onScreen(prefs.bounds)) Object.assign(opts, prefs.bounds);
  else {
    const a = screen.getPrimaryDisplay().workArea;
    opts.x = a.x + a.width - W - 24; opts.y = a.y + 24;
  }
  win = new BrowserWindow(opts);
  if (typeof prefs.opacity === "number") win.setOpacity(prefs.opacity);
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
  win.once("ready-to-show", () => win.show());

  let t = null;
  const save = () => { clearTimeout(t); t = setTimeout(() => { if (win && !win.isDestroyed() && !win.isMinimized()) writePrefs({ bounds: win.getBounds() }); }, 400); };
  win.on("move", save);
  win.on("resize", save);
  // links open in the normal browser, never inside the little window
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith("file://")) { e.preventDefault(); if (/^https:\/\//.test(url)) shell.openExternal(url); } });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
  app.whenReady().then(() => {
    app.setAppUserModelId("io.github.summerinnyc.deskmate");
    createWindow();
  });
  app.on("window-all-closed", () => app.quit());
}

ipcMain.handle("win:get", () => {
  return {
    pinned: win ? win.isAlwaysOnTop() : true,
    opacity: win ? win.getOpacity() : 1,
    autostart: app.getLoginItemSettings().openAtLogin,
    version: app.getVersion(),
    portable: !!process.env.PORTABLE_EXECUTABLE_FILE,
  };
});
ipcMain.on("win:pin", (_, on) => { if (win) { win.setAlwaysOnTop(!!on); writePrefs({ pinned: !!on }); } });
ipcMain.on("win:opacity", (_, v) => {
  const x = Math.max(0.35, Math.min(1, Number(v) || 1));
  if (win) win.setOpacity(x);
  writePrefs({ opacity: x });
});
ipcMain.on("win:min", () => win && win.minimize());
ipcMain.on("win:close", () => win && win.close());
ipcMain.on("win:autostart", (_, on) => {
  // the portable .exe moves around, so start-at-login points at the file the person ran
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  app.setLoginItemSettings({ openAtLogin: !!on, path: exe });
});
ipcMain.on("open:url", (_, url) => { if (/^https:\/\//.test(String(url))) shell.openExternal(String(url)); });
