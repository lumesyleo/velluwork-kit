// 目录约定：与 Python 侧保持同一套结构，方便两个宿主的项目互换
import fs from "node:fs";
import path from "node:path";

export class Paths {
  constructor(root, envVar = "VELLUWORK_HOME") {
    this.root = Paths.resolve(root, envVar);
    // root 之外额外放行下载的目录（产物目录常由用户自己挑，不在项目里）
    this.allowed = [];
  }

  static resolve(root, envVar) {
    if (root) return path.resolve(root);
    if (process.env[envVar]) return path.resolve(process.env[envVar]);
    let dir = process.cwd();
    for (let i = 0; i < 6; i += 1) {
      if (["package.json", "pyproject.toml", ".git"].some((m) => fs.existsSync(path.join(dir, m)))) {
        return dir;
      }
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
    return process.cwd();
  }

  ensure(p) {
    fs.mkdirSync(p, { recursive: true });
    return p;
  }

  get state() { return this.ensure(path.join(this.root, ".state")); }
  get cache() { return this.ensure(path.join(this.root, ".cache")); }
  get tmp() { return this.ensure(path.join(this.root, ".cache", "partial")); }
  get logs() { return this.ensure(path.join(this.root, "logs")); }
  get input() { return this.ensure(path.join(this.root, "input")); }
  get output() { return this.ensure(path.join(this.root, "output")); }
  get models() { return this.ensure(path.join(this.root, "models")); }

  allow(p) {
    const raw = String(p || "").trim();
    if (!raw) return this;
    try {
      const abs = path.resolve(raw);
      if (fs.existsSync(abs) && fs.statSync(abs).isDirectory() && !this.allowed.includes(abs)) {
        this.allowed.push(abs);
      }
    } catch { /* 路径无效就不放行 */ }
    return this;
  }

  contains(p) {
    const abs = path.resolve(p);
    for (const base of [this.root, ...this.allowed]) {
      const rel = path.relative(base, abs);
      if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) return true;
    }
    return false;
  }
}
