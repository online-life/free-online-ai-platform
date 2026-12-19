"use strict";

const { app, BrowserWindow, ipcMain, shell, dialog } = require("electron");
const { spawn } = require("node:child_process");
const { promisify } = require("node:util");
const { execFile } = require("node:child_process");
const execFileAsync = promisify(execFile);
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { access } = require("node:fs/promises");
const { validateServerUrl, readSettings, writeSettings, bundledCliPath } = require("./connection.cjs");

let serviceOrigin = null;
let mainWindow;
let cliCommand = process.platform === "win32" ? "free-ai.cmd" : "free-ai";
let operation = null;
let platformHome = null;

let cliIsBundled = false;

function runCli(args, timeout = 15 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    // The bundled CLI is a plain Node script: run it with Electron's own Node, so no system Node or npm is needed.
    const child = cliIsBundled ? spawn(process.execPath, [cliCommand, ...args], {
      windowsHide: true,
      env: { ...process.env, CI: "1", ELECTRON_RUN_AS_NODE: "1", ...(platformHome ? { FREE_AI_HOME: platformHome } : {}) },
      stdio: ["ignore", "pipe", "pipe"]
    }) : spawn(cliCommand, args, {
      shell: process.platform === "win32",
      windowsHide: true,
      env: { ...process.env, CI: "1", ...(platformHome ? { FREE_AI_HOME: platformHome } : {}) },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), timeout);
    child.stdout.on("data", chunk => { stdout += chunk.toString(); });
    child.stderr.on("data", chunk => { stderr += chunk.toString(); });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => {
      clearTimeout(timer);
      if (code === 0) resolve({ code, stdout, stderr });
      else reject(new Error((stderr || stdout || `free-ai exited with code ${code}`).trim()));
    });
  });
}

async function findCli() {
  const bundled = bundledCliPath({ resourcesPath: process.resourcesPath, isPackaged: app.isPackaged, repoRoot: path.join(__dirname, "..", "..", "..") });
  try { await access(bundled); cliCommand = bundled; cliIsBundled = true; return bundled; } catch {}
  cliIsBundled = false;
  if (process.env.FREE_AI_CLI_PATH) {
    cliCommand = process.env.FREE_AI_CLI_PATH;
    return cliCommand;
  }
  const candidates = process.platform === "win32"
    ? [["where.exe", ["free-ai.cmd"]], ["where.exe", ["free-ai"]]]
    : [["which", ["free-ai"]]];
  for (const [command, args] of candidates) {
    try {
      const result = await execFileAsync(command, args, { windowsHide: true });
      const found = result.stdout.trim().split(/\r?\n/)[0];
      if (found) { cliCommand = found; return found; }
    } catch { /* try next command name */ }
  }
  throw new Error("The free-ai CLI is not installed.");
}

async function ensureCli() {
  try { await findCli(); } catch {
    throw new Error("The platform command-line component is missing from this installation. Reinstall the desktop application, or connect to a server instead.");
  }
}

async function health(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1200) });
    return response.ok;
  } catch { return false; }
}

async function getServiceUrls() {
  const web = (await runCli(["url"], 30000)).stdout.trim();
  const api = (await runCli(["api-url"], 30000)).stdout.trim();
  const webUrl = new URL(web);
  const apiUrl = new URL(api);
  if (webUrl.protocol !== "http:" || webUrl.hostname !== "127.0.0.1" ||
      apiUrl.protocol !== "http:" || apiUrl.hostname !== "127.0.0.1") {
    throw new Error("The CLI returned a non-loopback service URL; refusing to open it in the desktop app.");
  }
  return { web: webUrl.origin, api: apiUrl.origin };
}

async function waitForPlatform() {
  const started = Date.now();
  while (Date.now() - started < 180000) {
    const urls = await getServiceUrls();
    if (await health(urls.web + "/health") && await health(urls.api + "/api/v1/health")) {
      serviceOrigin = urls.web;
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new Error("The platform did not become healthy within 3 minutes. Run 'free-ai status' and 'free-ai logs' in a terminal.");
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440, height: 940, minWidth: 960, minHeight: 640,
    title: "Free Online AI Platform", icon: path.join(__dirname, "..", "build", "icon.png"), backgroundColor: "#0b1020", show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, allowRunningInsecureContent: false
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  const onboardingUrl = pathToFileURL(path.join(__dirname, "onboarding.html")).href;
  mainWindow.webContents.on("will-navigate", (event, url) => {
    let allowed = url === onboardingUrl;
    try { allowed = allowed || (serviceOrigin !== null && new URL(url).origin === serviceOrigin); } catch {}
    if (!allowed) event.preventDefault();
  });
  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.loadFile(path.join(__dirname, "onboarding.html"));
  mainWindow.on("closed", () => { mainWindow = null; });
}

ipcMain.handle("platform:status", async () => {
  await loadPlatformHome();
  const cli = Boolean(await findCli().catch(() => null));
  const urls = cli ? await getServiceUrls().catch(() => null) : null;
  return {
    cli,
    bootstrapAvailable: cli,
    web: urls ? await health(urls.web + "/health") : false,
    api: urls ? await health(urls.api + "/api/v1/health") : false,
    platform: process.platform, arch: process.arch, platformHome
  };
});

async function loadPlatformHome() {
  platformHome = (await readSettings(app.getPath("userData"))).platformHome;
  return platformHome;
}

ipcMain.handle("platform:choose-folder", async () => {
  const result = await dialog.showOpenDialog(mainWindow, { title: "Choose the Free Online AI Platform folder", properties: ["openDirectory"] });
  if (result.canceled || !result.filePaths[0]) return { ok: false };
  const folder = result.filePaths[0];
  try { await access(path.join(folder, "scripts", "free-ai.mjs")); } catch { throw new Error("That folder is not a Free Online AI Platform checkout (scripts/free-ai.mjs is missing)."); }
  await writeSettings(app.getPath("userData"), { platformHome: folder });
  platformHome = folder;
  return { ok: true, folder };
});

ipcMain.handle("platform:install-and-start", async () => {
  if (operation) throw new Error("Another platform operation is already running.");
  operation = (async () => {
    await ensureCli();
    await loadPlatformHome();
    await runCli(["setup"]);
    await runCli(["start"]);
    await waitForPlatform();
    return { ok: true };
  })();
  try { return await operation; } finally { operation = null; }
});

ipcMain.handle("platform:start", async () => {
  if (operation) throw new Error("Another platform operation is already running.");
  operation = (async () => {
    await findCli();
    await loadPlatformHome();
    await runCli(["start"]);
    await waitForPlatform();
    return { ok: true };
  })();
  try { return await operation; } finally { operation = null; }
});

ipcMain.handle("platform:stop", async () => { await findCli(); await loadPlatformHome(); return runCli(["stop"], 120000); });
ipcMain.handle("platform:diagnostics", async () => { await findCli(); await loadPlatformHome(); return runCli(["doctor"], 120000); });
ipcMain.handle("platform:open-web", async () => {
  await findCli();
  await loadPlatformHome();
  const urls = await getServiceUrls();
  if (!(await health(urls.web + "/health"))) throw new Error("The local web console is not running. Start the platform first.");
  serviceOrigin = urls.web;
  await mainWindow.loadURL(urls.web);
  return { ok: true };
});

ipcMain.handle("platform:get-settings", async () => readSettings(app.getPath("userData")));

ipcMain.handle("platform:connect-server", async (_event, address) => {
  const origin = validateServerUrl(address);
  let ok = false;
  try { ok = (await fetch(origin + "/api/v1/health", { redirect: "error", signal: AbortSignal.timeout(8000) })).ok; } catch { ok = false; }
  if (!ok) throw new Error("That server did not answer its health check. Check the address and that the platform is running.");
  await writeSettings(app.getPath("userData"), { serverUrl: origin });
  serviceOrigin = origin;
  await mainWindow.loadURL(origin);
  return { ok: true, origin };
});

ipcMain.handle("platform:forget-server", async () => { await writeSettings(app.getPath("userData"), { serverUrl: null }); return { ok: true }; });

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
// Closing the UI intentionally leaves local services running to preserve active work.
