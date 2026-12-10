const { app, BrowserWindow, Menu } = require("electron");
const path = require("path");
const fs = require("fs");

Menu.setApplicationMenu(null);

// Dev-only: SENTINEL_SNAPSHOT=<out.png> renders a scene off-screen, saves one
// frame and quits (scene chosen by SENTINEL_SNAPSHOT_QUERY, e.g.
// "mission=prologue&cam=0,44,0,0"). Used to check visuals without a display.
const SNAPSHOT = process.env.SENTINEL_SNAPSHOT;

// Snapshot/test runs get a throwaway profile so they never touch the
// player's saved progress (SENTINEL_SNAPSHOT_REALPROFILE=1 opts out).
if (SNAPSHOT && !process.env.SENTINEL_SNAPSHOT_REALPROFILE) {
  app.setPath("userData", path.join(require("os").tmpdir(), "operation-sentinel-snapshot"));
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: "#0a0b0d",
    autoHideMenuBar: true,
    title: "Operation Sentinel",
    ...(SNAPSHOT ? { x: -4000, y: -4000, skipTaskbar: true, focusable: false } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: !SNAPSHOT,
    },
  });

  const query = SNAPSHOT
    ? { snapshot: "1", ...Object.fromEntries(new URLSearchParams(process.env.SENTINEL_SNAPSHOT_QUERY || "")) }
    : undefined;
  win.loadFile(path.join(__dirname, "renderer", "index.html"), query ? { query } : undefined);

  if (SNAPSHOT) {
    win.webContents.on("console-message", (_e, level, message) => {
      if (level >= 2) console.log("[renderer]", message);
    });
    const wait = Number(process.env.SENTINEL_SNAPSHOT_WAIT || 6000);
    setTimeout(async () => {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(SNAPSHOT, img.toPNG());
      console.log("snapshot saved", SNAPSHOT, img.getSize());
      app.quit();
    }, wait);
  }
}

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
