// Helper settings: port and pairing token, stored in the user's home folder.
//   Windows: C:\Users\<name>\.premiere-claude-panel\helper.json
//   macOS:   /Users/<name>/.premiere-claude-panel/helper.json
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const CONFIG_DIR = join(homedir(), ".premiere-claude-panel");
export const CONFIG_FILE = join(CONFIG_DIR, "helper.json");
export const WORK_DIR = join(CONFIG_DIR, "work");
export const DEFAULT_PORT = 8765;

function newToken() {
  return randomBytes(16).toString("hex");
}

export function loadConfig({ rotateToken = false } = {}) {
  mkdirSync(CONFIG_DIR, { recursive: true });
  mkdirSync(WORK_DIR, { recursive: true });
  let config = {};
  if (existsSync(CONFIG_FILE)) {
    try {
      config = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
    } catch {
      config = {};
    }
  }
  let changed = false;
  if (!config.token || rotateToken) {
    config.token = newToken();
    changed = true;
  }
  if (!Number.isInteger(config.port)) {
    config.port = DEFAULT_PORT;
    changed = true;
  }
  const envPort = parseInt(process.env.PCP_PORT || "", 10);
  if (Number.isInteger(envPort) && envPort > 0) config.port = envPort;
  if (changed) writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), { mode: 0o600 });
  return config;
}
