// 包管理器：接口与 Python 侧一致，这里给 npm / pnpm 两个实现
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function which(cmd) {
  const exts = process.platform === "win32" ? [".cmd", ".exe", ".bat", ""] : [""];
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    for (const ext of exts) {
      const full = path.join(dir, cmd + ext);
      try { if (fs.statSync(full).isFile()) return full; } catch { /* 继续找 */ }
    }
  }
  return null;
}

export class Provider {
  constructor(key, label) { this.key = key; this.label = label; }
  available() { return which(this.key); }
  indexArgs() { return []; }
  installCmd() { return []; }
}

export class NpmProvider extends Provider {
  constructor() { super("npm", "npm"); }

  indexArgs(index, timeout = 60, retries = 5) {
    return index ? [`--registry=${index}`, `--fetch-timeout=${timeout * 1000}`, `--fetch-retries=${retries}`] : [];
  }

  installCmd(specs, index, timeout, retries) {
    return [this.available() || "npm", "install", "--no-audit", "--no-fund",
            ...this.indexArgs(index, timeout, retries), ...specs];
  }
}

export class PnpmProvider extends Provider {
  constructor() { super("pnpm", "pnpm"); }

  indexArgs(index) {
    return index ? [`--registry=${index}`] : [];
  }

  installCmd(specs, index) {
    return [this.available() || "pnpm", "add", ...this.indexArgs(index), ...specs];
  }
}

export const PROVIDERS = [new NpmProvider(), new PnpmProvider()];

export function bestProvider() {
  return PROVIDERS.find((p) => p.available()) || PROVIDERS[0];
}

export class Packages {
  constructor(studio) {
    this.studio = studio;
  }

  get provider() { return bestProvider(); }

  args(index = null) {
    const url = index || (this.studio.mirrors.channels.npm ? this.studio.mirrors.value("npm") : "");
    return this.provider.indexArgs(url, this.studio.settings.get("pkg_timeout", 60),
                                   this.studio.settings.get("pkg_retries", 5));
  }

  async versions(name, index = null) {
    const { indexVersions } = await import("./updates.js");
    const registry = index || this.studio.mirrors.value("npm");
    return indexVersions(registry, name);
  }

  async install(specs, emit, cancel = null) {
    if (!specs.length) return true;
    const provider = this.provider;
    const cmd = provider.installCmd(specs, this.studio.mirrors.value("npm"),
                                    this.studio.settings.get("pkg_timeout", 60),
                                    this.studio.settings.get("pkg_retries", 5));
    emit("log", `用 ${provider.label} 安装：${specs.join(" ")}`);
    const code = await this.studio.proc.stream(cmd, emit, cancel);
    if (code !== 0) emit("log", `[失败] ${provider.label} 返回 ${code}`);
    return code === 0;
  }
}

export function npmVersionOf(name, root) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "node_modules", name, "package.json"), "utf8"));
    return pkg.version || null;
  } catch { return null; }
}

export function npmPing(version = "--version") {
  try {
    return execFileSync(which("npm") || "npm", [version], { encoding: "utf8", windowsHide: true }).trim();
  } catch { return null; }
}
