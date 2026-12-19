"use strict";
const { mkdir, readFile, rename, writeFile } = require("node:fs/promises");
const path = require("node:path");

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Accepts only an origin the app may talk to: https anywhere, or http on a loopback host. No credentials, no path. */
function validateServerUrl(input) {
  if (typeof input !== "string" || input.length > 300) throw new Error("Enter a server address.");
  let url;
  try { url = new URL(input.trim()); } catch { throw new Error("That is not a valid address. Example: https://ai.example.com"); }
  if (url.username || url.password) throw new Error("Do not put credentials in the address.");
  const secure = url.protocol === "https:";
  if (!secure && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) throw new Error("Use https, or http only for this computer (localhost).");
  return url.origin;
}

const settingsFile = (dir) => path.join(dir, "desktop-settings.json");

async function readSettings(dir) {
  try {
    const parsed = JSON.parse(await readFile(settingsFile(dir), "utf8"));
    const serverUrl = typeof parsed.serverUrl === "string" ? validateServerUrl(parsed.serverUrl) : null;
    const platformHome = typeof parsed.platformHome === "string" && path.isAbsolute(parsed.platformHome) && parsed.platformHome.length < 1000 ? parsed.platformHome : null;
    return { serverUrl, platformHome };
  } catch { return { serverUrl: null, platformHome: null }; }
}

/** Stores the non-secret server address and platform folder only. Never stores keys, tokens or passwords. */
async function writeSettings(dir, patch) {
  const current = await readSettings(dir);
  const next = { ...current, ...patch };
  const value = next.serverUrl === null ? null : validateServerUrl(next.serverUrl);
  const platformHome = typeof next.platformHome === "string" && path.isAbsolute(next.platformHome) ? next.platformHome : null;
  await mkdir(dir, { recursive: true });
  const target = settingsFile(dir); const temp = `${target}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify({ serverUrl: value, platformHome }), { mode: 0o600 });
  await rename(temp, target);
}

/** Where the CLI that ships inside the application lives; nothing is fetched from npm. */
function bundledCliPath({ resourcesPath, isPackaged, repoRoot }) {
  return isPackaged ? path.join(resourcesPath, "cli", "bin", "free-ai.js") : path.join(repoRoot, "packages", "cli", "bin", "free-ai.js");
}

module.exports = { validateServerUrl, readSettings, writeSettings, bundledCliPath };
