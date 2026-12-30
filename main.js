const { app, BrowserWindow, ipcMain, dialog, shell, session } = require("electron");
const fs = require("fs");
const path = require("path");
const { checkGithubUpdate, applyHotAsarUpdate } = require("./updater");

// Lưu toàn bộ dữ liệu phiên đăng nhập & output ngay trên ổ E: (bên cạnh file .exe khi đóng gói)
const baseDir = app.isPackaged ? path.dirname(app.getPath("exe")) : __dirname;
const dataRoot = path.join(baseDir, "data");
const profileDir = path.join(dataRoot, "electron-profile");
const outputDir = path.join(baseDir, "output");
fs.mkdirSync(profileDir, { recursive: true });
fs.mkdirSync(outputDir, { recursive: true });

app.setPath("userData", profileDir);

let mainWindow = null;

function getUpdateConfigPath() {
  return path.join(dataRoot, "update-config.json");
}

function readUpdateConfig() {
  const userCfgPath = getUpdateConfigPath();
  const defaultCfgPath = path.join(__dirname, "update-config.json");
  let cfg = { githubRepo: "", autoCheckOnStartup: true };
  try {
    if (fs.existsSync(defaultCfgPath)) {
      cfg = { ...cfg, ...JSON.parse(fs.readFileSync(defaultCfgPath, "utf8")) };
    }
    if (fs.existsSync(userCfgPath)) {
      cfg = { ...cfg, ...JSON.parse(fs.readFileSync(userCfgPath, "utf8")) };
    }
  } catch {
    // Giữ mặc định
  }
  return cfg;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1500,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    title: `FB Scanner Pro v${app.getVersion()} — Hội Nhóm & Trang Cá Nhân (AI Ready)`,
    icon: path.join(__dirname, "assets", "app.ico"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true
    }
  });

  mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));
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

// ====== LƯU FILE XUẤT ĐƠN ======
ipcMain.handle("save-export-file", async (event, { defaultName, content, filters, autoSave }) => {
  try {
    let targetPath = "";
    if (autoSave) {
      targetPath = path.join(outputDir, defaultName);
    } else {
      const res = await dialog.showSaveDialog(mainWindow, {
        title: "Lưu file xuất dữ liệu",
        defaultPath: path.join(outputDir, defaultName),
        filters: filters || [{ name: "All Files", extensions: ["*"] }]
      });
      if (res.canceled || !res.filePath) {
        return { ok: false, canceled: true };
      }
      targetPath = res.filePath;
    }

    fs.writeFileSync(targetPath, content, "utf8");
    return { ok: true, filePath: targetPath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ====== XUẤT GÓI HỒ SƠ TRANG CÁ NHÂN (MARKDOWN AI + JSON + TẢI ẢNH THẬT QUA PHIÊN FB) ======
ipcMain.handle("export-profile-bundle", async (event, payload) => {
  try {
    const { folderName, mdFilename, mdContent, jsonContent, imageTasks = [] } = payload;
    const bundleDir = path.join(outputDir, folderName);
    const imgDir = path.join(bundleDir, "images");
    fs.mkdirSync(bundleDir, { recursive: true });
    if (imageTasks.length > 0) fs.mkdirSync(imgDir, { recursive: true });

    fs.writeFileSync(path.join(bundleDir, mdFilename), mdContent, "utf8");
    fs.writeFileSync(path.join(bundleDir, "du_lieu.json"), jsonContent, "utf8");

    let okCount = 0;
    let failCount = 0;
    const fbSession = session.fromPartition("persist:fb_session");

    // Tải ảnh song song 4 luồng bằng session đã đăng nhập Facebook (không bị chặn CORS/Auth)
    const concurrency = 4;
    let idx = 0;

    async function worker() {
      while (idx < imageTasks.length) {
        const task = imageTasks[idx++];
        try {
          const resp = await fbSession.fetch(task.url);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const arrBuf = await resp.arrayBuffer();
          fs.writeFileSync(path.join(imgDir, task.fileName), Buffer.from(arrBuf));
          okCount += 1;
        } catch {
          failCount += 1;
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("profile-export-progress", {
            done: okCount + failCount,
            total: imageTasks.length,
            okCount,
            failCount
          });
        }
      }
    }

    const workers = [];
    for (let i = 0; i < Math.min(concurrency, imageTasks.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    return { ok: true, bundleDir, okCount, failCount };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("open-output-folder", async (event, subPath) => {
  const target = subPath && fs.existsSync(subPath) ? subPath : outputDir;
  await shell.openPath(target);
  return { ok: true, outputDir: target };
});

ipcMain.handle("open-external-url", async (event, url) => {
  if (url && /^https?:\/\//i.test(url)) {
    await shell.openExternal(url);
  }
  return { ok: true };
});

// ====== CACHE CÁC ĐỢT HỘI NHÓM ======
const batchesFile = path.join(dataRoot, "batches_cache.json");

ipcMain.handle("load-batches-cache", async () => {
  try {
    if (!fs.existsSync(batchesFile)) return { ok: true, data: null };
    return { ok: true, data: JSON.parse(fs.readFileSync(batchesFile, "utf8")) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("save-batches-cache", async (event, payload) => {
  try {
    fs.writeFileSync(batchesFile, JSON.stringify(payload, null, 2), "utf8");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ====== CẬP NHẬT TỪ XA QUA GITHUB RELEASES ======
ipcMain.handle("get-app-meta", async () => {
  const cfg = readUpdateConfig();
  return {
    version: app.getVersion(),
    isPackaged: app.isPackaged,
    githubRepo: cfg.githubRepo || "",
    autoCheckOnStartup: cfg.autoCheckOnStartup !== false
  };
});

ipcMain.handle("save-update-config", async (event, { githubRepo, autoCheckOnStartup }) => {
  try {
    const cfg = {
      githubRepo: String(githubRepo || "").trim(),
      autoCheckOnStartup: autoCheckOnStartup !== false
    };
    fs.writeFileSync(getUpdateConfigPath(), JSON.stringify(cfg, null, 2), "utf8");
    return { ok: true, cfg };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("check-update", async (event, overrideRepo) => {
  try {
    const cfg = readUpdateConfig();
    const repo = overrideRepo !== undefined ? overrideRepo : cfg.githubRepo;
    return await checkGithubUpdate(repo, app.getVersion());
  } catch (err) {
    return { ok: false, currentVersion: app.getVersion(), error: err.message };
  }
});

ipcMain.handle("apply-update", async (event, { asarUrl, fallbackDownloadUrl }) => {
  try {
    if (!asarUrl) {
      if (fallbackDownloadUrl) await shell.openExternal(fallbackDownloadUrl);
      return { ok: true, openedBrowser: true };
    }
    const res = await applyHotAsarUpdate({
      asarUrl,
      dataRoot,
      exePath: app.getPath("exe"),
      isPackaged: app.isPackaged,
      onProgress: (percent) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("update-download-progress", { percent });
        }
      }
    });
    if (res.ok && res.relaunching) {
      setTimeout(() => app.quit(), 400);
    }
    return res;
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
