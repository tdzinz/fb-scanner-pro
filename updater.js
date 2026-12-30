// Hệ thống tự động cập nhật từ xa qua GitHub Releases (tải nóng app.asar ~5MB trong 3 giây, giữ nguyên phiên đăng nhập)
const https = require("https");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

function compareVersions(a, b) {
  const pa = String(a || "0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          "User-Agent": "FB-Group-Scanner-Pro-Updater",
          Accept: "application/vnd.github+json"
        }
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          return httpGetJson(res.headers.location).then(resolve, reject);
        }
        if (res.statusCode !== 200) {
          return reject(new Error(`GitHub trả về HTTP ${res.statusCode}`));
        }
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on("error", reject);
    req.setTimeout(15000, () => {
      req.destroy(new Error("Quá thời gian kết nối GitHub"));
    });
  });
}

function downloadFileWithProgress(url, destPath, onProgress) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { "User-Agent": "FB-Group-Scanner-Pro-Updater" } },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          return downloadFileWithProgress(res.headers.location, destPath, onProgress).then(resolve, reject);
        }
        if (res.statusCode !== 200) {
          return reject(new Error(`Tải bản cập nhật thất bại (HTTP ${res.statusCode})`));
        }
        const total = parseInt(res.headers["content-length"] || "0", 10);
        let received = 0;
        const file = fs.createWriteStream(destPath);
        res.on("data", (chunk) => {
          received += chunk.length;
          if (onProgress && total > 0) {
            onProgress(Math.round((received / total) * 100));
          }
        });
        res.pipe(file);
        file.on("finish", () => {
          file.close(() => resolve(destPath));
        });
        file.on("error", (err) => {
          fs.unlink(destPath, () => {});
          reject(err);
        });
      }
    );
    req.on("error", reject);
  });
}

async function checkGithubUpdate(githubRepo, currentVersion) {
  const repo = String(githubRepo || "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\/+$/, "");
  if (!repo || !repo.includes("/")) {
    return {
      ok: false,
      notConfigured: true,
      currentVersion,
      error: "Chưa cấu hình GitHub Repo (dạng 'ten-user/ten-repo')."
    };
  }

  const release = await httpGetJson(`https://api.github.com/repos/${repo}/releases/latest`);
  const latestVersion = String(release.tag_name || release.name || "").replace(/^v/i, "").trim();
  const hasUpdate = compareVersions(latestVersion, currentVersion) > 0;

  const assets = Array.isArray(release.assets) ? release.assets : [];
  const asarAsset = assets.find((a) => /^app\.asar$/i.test(a.name));
  const exeOrZipAsset = assets.find((a) => /\.(exe|zip)$/i.test(a.name));

  return {
    ok: true,
    hasUpdate,
    currentVersion,
    latestVersion,
    releaseNotes: release.body || "",
    releaseUrl: release.html_url || `https://github.com/${repo}/releases`,
    asarUrl: asarAsset ? asarAsset.browser_download_url : "",
    asarSize: asarAsset ? asarAsset.size : 0,
    fallbackDownloadUrl: exeOrZipAsset ? exeOrZipAsset.browser_download_url : release.html_url
  };
}

async function applyHotAsarUpdate({ asarUrl, dataRoot, exePath, isPackaged, onProgress }) {
  if (!isPackaged) {
    return {
      ok: false,
      error: "Bạn đang chạy bản dev (start.bat). Tính năng thay nóng app.asar chỉ áp dụng cho bản đã đóng gói .exe."
    };
  }
  if (!asarUrl) {
    return { ok: false, error: "Bản phát hành trên GitHub không có file app.asar." };
  }

  const pendingAsar = path.join(dataRoot, "pending_update.asar");
  await downloadFileWithProgress(asarUrl, pendingAsar, onProgress);

  const appDir = path.dirname(exePath);
  const targetAsar = path.join(appDir, "resources", "app.asar");
  const backupAsar = path.join(appDir, "resources", "app.asar.bak");
  const helperBat = path.join(dataRoot, "apply_update.bat");

  // Script tự đợi app thoát -> thay app.asar -> khởi động lại app (giữ nguyên 100% thư mục data/ đăng nhập)
  const batContent = [
    "@echo off",
    "timeout /t 2 /nobreak >nul",
    `if exist "${targetAsar}" copy /y "${targetAsar}" "${backupAsar}" >nul`,
    `move /y "${pendingAsar}" "${targetAsar}" >nul`,
    `start "" "${exePath}"`,
    "del \"%~f0\""
  ].join("\r\n");

  fs.writeFileSync(helperBat, batContent, "utf8");

  const child = spawn("cmd.exe", ["/c", helperBat], {
    detached: true,
    stdio: "ignore",
    windowsHide: true
  });
  child.unref();

  return { ok: true, relaunching: true };
}

module.exports = { checkGithubUpdate, applyHotAsarUpdate };
