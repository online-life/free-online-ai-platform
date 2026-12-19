#!/usr/bin/env node
// Native launcher for Free Online AI Platform (Linux, macOS, Windows). No Docker.
// Needs: Node.js 22+, pnpm 9, and a reachable PostgreSQL (DATABASE_URL). Secrets live only in the private .env file.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envFile = join(root, ".env");
const runDir = join(root, ".run");
const isWin = process.platform === "win32";
const pnpm = isWin ? "pnpm.cmd" : "pnpm";

function readEnv() {
  const out = {};
  if (!existsSync(envFile)) return out;
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  return out;
}
const cfg = () => ({ API_PORT: "3000", WEB_PORT: "4173", API_HOST: "127.0.0.1", WEB_HOST: "127.0.0.1", ...readEnv() });
const run = (cmd, args, env = {}) => spawnSync(cmd, args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env }, shell: isWin && cmd.endsWith(".cmd") });
const fail = (message) => { console.error(message); process.exit(2); };

function writeEnv(values) {
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v}`);
  writeFileSync(envFile, lines.join("\n") + "\n", { mode: 0o600 });
  try { chmodSync(envFile, 0o600); } catch { /* not supported on this filesystem */ }
}

function setup() {
  if (Number(process.versions.node.split(".")[0]) < 22) fail("NODE_22_OR_NEWER_REQUIRED");
  if (spawnSync(pnpm, ["-v"], { shell: isWin }).status !== 0) fail("PNPM_REQUIRED (corepack enable, or npm i -g pnpm@9)");
  const existing = readEnv();
  const databaseUrl = process.env.DATABASE_URL || existing.DATABASE_URL;
  if (!databaseUrl || !/^postgres(ql)?:\/\//.test(databaseUrl)) fail("DATABASE_URL_REQUIRED: export DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/DBNAME and run setup again. PostgreSQL itself is not installed by this tool.");
  const apiPort = existing.API_PORT ?? "3000", webPort = existing.WEB_PORT ?? "4173";
  writeEnv({
    NODE_ENV: "production",
    APP_URL: existing.APP_URL ?? `http://127.0.0.1:${webPort}`,
    API_HOST: existing.API_HOST ?? "127.0.0.1", API_PORT: apiPort,
    WEB_HOST: existing.WEB_HOST ?? "127.0.0.1", WEB_PORT: webPort,
    WEB_ORIGIN: existing.WEB_ORIGIN ?? `http://127.0.0.1:${webPort}`,
    API_BASE_URL: existing.API_BASE_URL ?? `http://127.0.0.1:${apiPort}`,
    DATABASE_URL: databaseUrl,
    BOOTSTRAP_TOKEN: existing.BOOTSTRAP_TOKEN || randomBytes(32).toString("hex"),
    SECRETS_MASTER_KEY: existing.SECRETS_MASTER_KEY || randomBytes(32).toString("base64"),
    SECRETS_KEY_VERSION: existing.SECRETS_KEY_VERSION ?? "v1",
  });
  console.log("Private .env written (mode 600). BACK IT UP with the database: stored provider keys cannot be decrypted without SECRETS_MASTER_KEY.");
  const env = readEnv();
  for (const step of [["install", "--frozen-lockfile"], ["prisma:validate"], ["prisma:generate"], ["prisma:migrate:deploy"], ["api:build"], ["web:build"]]) {
    if (step[0] === "install" && existsSync(join(root, "node_modules"))) continue;
    console.log(`> pnpm ${step.join(" ")}`);
    if (run(pnpm, step, env).status !== 0) fail(`SETUP_STEP_FAILED: pnpm ${step.join(" ")}`);
  }
  console.log("Setup complete. Next: node scripts/free-ai.mjs start");
}

const pidFile = (name) => join(runDir, `${name}.pid`);
const readPid = (name) => { try { return Number(readFileSync(pidFile(name), "utf8")); } catch { return 0; } };
const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };

function startOne(name, args, env) {
  if (alive(readPid(name))) { console.log(`${name}: already running (pid ${readPid(name)})`); return; }
  mkdirSync(runDir, { recursive: true });
  const log = openSync(join(runDir, `${name}.log`), "a");
  const child = spawn(process.execPath, args, { cwd: root, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", log, log], windowsHide: true });
  child.unref(); closeSync(log);
  writeFileSync(pidFile(name), String(child.pid));
  console.log(`${name}: started (pid ${child.pid})`);
}

async function health(url) { try { const r = await fetch(url, { signal: AbortSignal.timeout(2500) }); return r.ok; } catch { return false; } }

async function start() {
  if (!existsSync(envFile)) fail("NOT_SET_UP: run `node scripts/free-ai.mjs setup` first.");
  const env = readEnv(), c = cfg();
  if (!existsSync(join(root, "apps/api/dist/apps/api/src/main.js"))) fail("NOT_BUILT: run setup first.");
  startOne("api", ["apps/api/dist/apps/api/src/main.js"], env);
  startOne("web", ["apps/web/server.mjs"], env);
  for (let i = 0; i < 20; i++) { if (await health(`http://127.0.0.1:${c.API_PORT}/health`)) break; await new Promise((r) => setTimeout(r, 500)); }
  console.log(`Console: http://127.0.0.1:${c.WEB_PORT}   API health: ${(await health(`http://127.0.0.1:${c.API_PORT}/health`)) ? "OK" : "NOT HEALTHY (check logs; is PostgreSQL reachable?)"}`);
}

function stop() {
  for (const name of ["web", "api"]) {
    const pid = readPid(name);
    if (alive(pid)) { try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ } console.log(`${name}: stopped (pid ${pid})`); } else console.log(`${name}: not running`);
    rmSync(pidFile(name), { force: true });
  }
}

async function status() {
  const c = cfg();
  for (const [name, port] of [["api", c.API_PORT], ["web", c.WEB_PORT]]) console.log(`${name}: ${alive(readPid(name)) ? "running" : "stopped"}  health=${(await health(`http://127.0.0.1:${port}/health`)) ? "OK" : "no"}`);
}

function logs() {
  for (const name of ["api", "web"]) {
    const f = join(runDir, `${name}.log`);
    if (!existsSync(f)) { console.log(`--- ${name}: no log`); continue; }
    const fd = openSync(f, "r"); const size = readFileSync(f).length; const len = Math.min(size, 6000); const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len); closeSync(fd);
    console.log(`--- ${name} (last lines)\n${buf.toString("utf8")}`);
  }
}

function doctor() {
  let bad = 0;
  const check = (label, ok, hint = "") => { console.log(`  [${ok ? "OK" : "MISSING"}] ${label}${ok ? "" : ` - ${hint}`}`); if (!ok) bad++; };
  check("Node.js 22+", Number(process.versions.node.split(".")[0]) >= 22, "install Node.js 22 or newer");
  check("pnpm", spawnSync(pnpm, ["-v"], { shell: isWin }).status === 0, "corepack enable");
  check(".env", existsSync(envFile), "run setup");
  const e = readEnv();
  check("DATABASE_URL", /^postgres(ql)?:\/\//.test(e.DATABASE_URL ?? ""), "set it, then run setup");
  check("BOOTSTRAP_TOKEN (32+ chars)", (e.BOOTSTRAP_TOKEN ?? "").length >= 32, "run setup");
  check("SECRETS_MASTER_KEY (32 bytes, base64)", Buffer.from(e.SECRETS_MASTER_KEY ?? "", "base64").length === 32, "run setup");
  check("built API", existsSync(join(root, "apps/api/dist/apps/api/src/main.js")), "run setup");
  check("built web", existsSync(join(root, "apps/web/dist")), "run setup");
  process.exit(bad ? 1 : 0);
}

function viaScript(script, args) {
  const e = readEnv(); if (!e.DATABASE_URL) fail("DATABASE_URL_REQUIRED (run setup first)");
  if (isWin) fail("backup/restore use bash and the PostgreSQL client tools; run them from WSL or Git Bash.");
  process.exit(run("bash", [join(root, "scripts", script), ...args], e).status ?? 1);
}

const [cmd = "help", ...rest] = process.argv.slice(2);
switch (cmd) {
  case "setup": case "install": setup(); break;
  case "start": await start(); break;
  case "stop": stop(); break;
  case "restart": stop(); await new Promise((r) => setTimeout(r, 800)); await start(); break;
  case "status": await status(); break;
  case "logs": logs(); break;
  case "doctor": doctor(); break;
  case "url": console.log(`http://127.0.0.1:${cfg().WEB_PORT}`); break;
  case "api-url": console.log(`http://127.0.0.1:${cfg().API_PORT}`); break;
  case "backup": viaScript("backup-postgres.sh", rest); break;
  case "restore": viaScript("restore-postgres.sh", rest); break;
  default:
    console.log(`Free Online AI Platform (native, no Docker)
Usage: node scripts/free-ai.mjs <command>
  setup     write the private .env, install, migrate and build (needs DATABASE_URL)
  start     start API and web in the background
  stop      stop them
  restart   stop then start
  status    process and health state
  logs      last log lines
  doctor    check prerequisites
  url       console address
  backup FILE | restore FILE   database dump through pg_dump/pg_restore`);
}
