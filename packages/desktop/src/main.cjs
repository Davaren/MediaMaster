const { app, BrowserWindow, dialog, shell } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");

let gatewayProc = null;
const repoRoot = path.resolve(__dirname, "../../..");

function startGateway() {
  // Batch launcher already runs the supervised API; avoid a second process on :8787.
  if (process.env.MEDIAMASTER_EXTERNAL_GATEWAY === "1") return;
  const entry = path.join(repoRoot, "packages", "gateway", "dist", "main.js");
  gatewayProc = spawn(process.execPath, [entry, "--supervised"], {
    cwd: repoRoot,
    env: {
      ...process.env,
      MEDIAMASTER_SUPERVISED: "1",
      ELECTRON_RUN_AS_NODE: "1",
    },
    stdio: "inherit",
    windowsHide: true,
  });
}

async function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
    },
    title: "MediaMaster",
  });

  const devUrl = process.env.MEDIAMASTER_CLIENT_URL || "http://127.0.0.1:5173";
  try {
    await win.loadURL(devUrl);
  } catch {
    await win.loadURL("http://127.0.0.1:8787/");
  }
}

app.whenReady().then(() => {
  startGateway();
  void createWindow();
});

app.on("window-all-closed", () => {
  if (gatewayProc && !gatewayProc.killed) gatewayProc.kill();
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  if (gatewayProc && !gatewayProc.killed) gatewayProc.kill();
});

// Native bridges used by preload
const { ipcMain } = require("electron");
ipcMain.handle("pick-folder", async () => {
  const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
  return result.canceled ? null : result.filePaths[0];
});
ipcMain.handle("reveal-in-folder", async (_e, targetPath) => {
  shell.showItemInFolder(targetPath);
});
ipcMain.handle("open-external", async (_e, targetPath) => {
  await shell.openPath(targetPath);
});
