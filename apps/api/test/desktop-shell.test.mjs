import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, mkdtempSync, readFileSync as read, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const desktop = (f) => new URL(`../../desktop/${f}`, import.meta.url);
const { validateServerUrl, readSettings, writeSettings, bundledCliPath } = require(desktop("src/connection.cjs").pathname);

test("server addresses: https anywhere, http only on loopback, no credentials, reduced to an origin", () => {
  assert.equal(validateServerUrl("https://ai.example.com/some/path?x=1"), "https://ai.example.com");
  assert.equal(validateServerUrl(" http://127.0.0.1:3000 "), "http://127.0.0.1:3000");
  assert.equal(validateServerUrl("http://localhost:8080/"), "http://localhost:8080");
  for (const bad of ["http://ai.example.com", "http://192.168.1.5", "ftp://x.example.com", "file:///etc/passwd", "javascript:alert(1)", "https://user:pw@ai.example.com", "not a url", "", "https://" + "a".repeat(400) + ".com", 5, null])
    assert.throws(() => validateServerUrl(bad), undefined, String(bad).slice(0, 30));
});

test("settings store only the server address, privately, and ignore tampered files", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "desk-"));
  assert.deepEqual(await readSettings(dir), { serverUrl: null });
  await writeSettings(dir, { serverUrl: "https://ai.example.com/x" });
  assert.deepEqual(await readSettings(dir), { serverUrl: "https://ai.example.com" });
  const file = path.join(dir, "desktop-settings.json");
  assert.deepEqual(JSON.parse(read(file, "utf8")), { serverUrl: "https://ai.example.com" });
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o077, 0, "not readable by others");
  await assert.rejects(writeSettings(dir, { serverUrl: "http://evil.example.com" }));
  const { writeFileSync } = await import("node:fs");
  writeFileSync(file, JSON.stringify({ serverUrl: "http://evil.example.com", token: "secret" }));
  assert.deepEqual(await readSettings(dir), { serverUrl: null });
  await writeSettings(dir, { serverUrl: null }); assert.deepEqual(await readSettings(dir), { serverUrl: null });
});

test("the CLI ships inside the app: no npm bootstrap, packaged path under resources, extraResources configured", () => {
  assert.equal(bundledCliPath({ resourcesPath: "/r", isPackaged: true, repoRoot: "/repo" }), path.join("/r", "cli", "bin", "free-ai.js"));
  assert.equal(bundledCliPath({ resourcesPath: "/r", isPackaged: false, repoRoot: "/repo" }), path.join("/repo", "packages", "cli", "bin", "free-ai.js"));
  const main = readFileSync(desktop("src/main.cjs"), "utf8");
  assert.ok(!/install["'],\s*["']--global|npm\.cmd|npm_config_prefix/.test(main), "must not depend on a published npm package");
  const pkg = JSON.parse(readFileSync(desktop("package.json"), "utf8"));
  assert.ok(pkg.build.extraResources.some((r) => r.to === "cli" && r.from.endsWith("packages/cli")));
  for (const f of ["bin/free-ai.js", "package.json"]) assert.ok(statSync(new URL(`../../../packages/cli/${f}`, import.meta.url)).isFile());
});

test("Electron hardening: isolated, sandboxed, no node integration, validated navigation, narrow IPC", () => {
  const main = readFileSync(desktop("src/main.cjs"), "utf8");
  for (const needle of ["contextIsolation: true", "nodeIntegration: false", "sandbox: true", "webSecurity: true", "allowRunningInsecureContent: false", "setWindowOpenHandler", "will-navigate"]) assert.ok(main.includes(needle), needle);
  assert.ok(!/enableRemoteModule|webviewTag:\s*true|nodeIntegrationInSubFrames:\s*true/.test(main));
  const html = readFileSync(desktop("src/onboarding.html"), "utf8");
  assert.match(html, /Content-Security-Policy[^>]*script-src 'self'/); assert.ok(!/<script>[^<]/i.test(html) && !/onclick=/.test(html), "no inline script");
  const preload = readFileSync(desktop("src/preload.cjs"), "utf8");
  assert.ok(!/ipcRenderer\.(send|on)\(|require\("fs"\)|child_process/.test(preload));
  assert.ok([...preload.matchAll(/invoke\("([^"]+)"/g)].every((m) => m[1].startsWith("platform:")));
  const ipcMain = [...main.matchAll(/ipcMain\.handle\("([^"]+)"/g)].map((m) => m[1]).sort();
  const exposed = [...preload.matchAll(/invoke\("([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(exposed, ipcMain, "every handler is reachable only through the preload bridge, and vice versa");
});
