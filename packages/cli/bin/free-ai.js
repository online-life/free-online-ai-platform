#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_NAME = "Free Online AI Platform";
const USER_AGENT = "free-online-ai-platform-cli";
const LAUNCHER = ["setup", "install", "start", "stop", "restart", "status", "logs", "doctor", "url", "api-url", "backup", "restore"];

function help() {
  process.stdout.write(`
${APP_NAME} (native, no Docker)

Usage: free-ai <command>

Platform (run inside a checkout, or set FREE_AI_HOME to it):
  setup | start | stop | restart | status | logs | doctor | url | api-url | backup | restore

Chat:
  chat <prompt> [--model auto|<provider>/<model>]
      Needs FREE_AI_API_URL (default http://127.0.0.1:3000), FREE_AI_PROJECT_ID and FREE_AI_PROJECT_TOKEN.
      The token is read from the environment only and is never sent over plain HTTP to a non-loopback host.

  version | help
`);
}

async function chat(args) {
  let model = "auto"; const words = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--model") { model = args[++i] ?? ""; continue; }
    words.push(args[i]);
  }
  const prompt = words.join(" ").trim();
  if (!prompt) throw new Error("Usage: free-ai chat <prompt> [--model auto|<provider>/<model>]");
  const base = new URL(process.env.FREE_AI_API_URL || "http://127.0.0.1:3000");
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname);
  if (base.protocol !== "https:" && !(base.protocol === "http:" && loopback)) throw new Error("FREE_AI_API_URL must be https, or http on a loopback host.");
  const project = process.env.FREE_AI_PROJECT_ID || "";
  const token = process.env.FREE_AI_PROJECT_TOKEN || "";
  if (!/^[a-zA-Z0-9_-]+$/.test(project) || !token) throw new Error("Set FREE_AI_PROJECT_ID and FREE_AI_PROJECT_TOKEN (create a project API token in the platform).");
  const response = await fetch(new URL(`/p/${project}/v1/messages`, base), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(120_000),
    headers: { "content-type": "application/json", "x-api-key": token, "user-agent": USER_AGENT },
    body: JSON.stringify({ model, max_tokens: 1024, messages: [{ role: "user", content: prompt }] }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`The platform refused the request (HTTP ${response.status}${body?.error?.message ? `: ${String(body.error.message).slice(0, 80)}` : ""}).`);
  const text = (body?.content ?? []).filter(part => part?.type === "text").map(part => part.text).join("");
  process.stdout.write(`${text}\n`);
}


function findHome() {
  const candidates = [process.env.FREE_AI_HOME, process.cwd(), path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")].filter(Boolean);
  return candidates.find((dir) => existsSync(path.join(dir, "scripts", "free-ai.mjs"))) ?? null;
}

async function main() {
  const args = process.argv.slice(2);
  const command = args.shift() || "help";
  if (command === "help" || command === "--help" || command === "-h") return help();
  if (command === "chat") return chat(args);
  if (command === "version") {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    process.stdout.write(`${APP_NAME} CLI ${manifest.version}\n`);
    return;
  }
  if (!LAUNCHER.includes(command)) throw new Error(`Unknown command: ${command}. Run 'free-ai --help'.`);
  const home = findHome();
  if (!home) throw new Error("Platform checkout not found. Run from the repository folder or set FREE_AI_HOME.");
  const result = spawnSync(process.execPath, [path.join(home, "scripts", "free-ai.mjs"), command, ...args], { stdio: "inherit", windowsHide: true });
  process.exitCode = result.status ?? 1;
}

main().catch((error) => {
  process.stderr.write(`free-ai: ${error.message}\n`);
  process.exitCode = 1;
});
