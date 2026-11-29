// 配置：一个 JSON 文件、一份默认值、一条「界面值先于配置文件」的规矩
// template 是仓库里的 *.example.json：首次运行按它生成本机配置（前者入库、后者忽略）
import fs from "node:fs";
import path from "node:path";

export class Settings {
  constructor(studio, defaults, opts = {}) {
    this.studio = studio;
    this.defaults = { ...defaults };
    this.bounds = opts.bounds || {};
    this.path = path.join(studio.paths.root, opts.filename || "app_settings.json");
    this.fresh = !fs.existsSync(this.path);
    this.data = this.load();
    if (opts.template) this.useTemplate(opts.template);
  }

  load() {
    const data = { ...this.defaults };
    try {
      if (fs.existsSync(this.path)) {
        const raw = JSON.parse(fs.readFileSync(this.path, "utf8"));
        for (const [k, v] of Object.entries(raw)) {
          if (k in this.defaults) data[k] = this.coerce(k, v);
        }
      }
    } catch {
      // 坏文件就用默认值，别让程序起不来
    }
    return data;
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.path), { recursive: true });
      const tmp = `${this.path}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
      fs.renameSync(tmp, this.path);
    } catch (err) {
      this.studio.log("config", `保存失败：${err.message}`);
    }
  }

  get(key, fallback = null) {
    const v = key in this.data ? this.data[key] : this.defaults[key];
    return v === undefined || v === null ? fallback : v;
  }

  set(values) {
    const changed = [];
    for (const [k, v] of Object.entries(values)) {
      if (!(k in this.defaults)) this.defaults[k] = v;
      const coerced = this.coerce(k, v);
      if (this.data[k] !== coerced) {
        this.data[k] = coerced;
        changed.push(k);
      }
    }
    return changed;
  }

  ensure(key, def) {
    if (key in this.defaults) return;
    this.defaults[key] = def;
    this.data[key] = this.coerce(key, this.data[key] ?? def);
    this.save();
  }

  // 首次运行时按模板（*.example.json）生成本机配置。
  // schema 以代码里的 defaults 为准：模板多出来的键不认，少的键用默认值，
  // 所以模板可以当文档读、随手改，改坏了也不会让程序起不来。
  // 生成后 fresh 仍为 true，紧随其后的 seedFrom() 还能用真实旧值覆盖模板值。
  useTemplate(template) {
    if (!this.fresh) return [];
    const p = path.isAbsolute(template) ? template : path.join(this.studio.paths.root, template);
    if (!fs.existsSync(p)) return [];
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {
      return [];
    }
    if (!raw || typeof raw !== "object") return [];
    const picked = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k in this.defaults) picked[k] = v;
    }
    if (!Object.keys(picked).length) return [];
    this.set(picked);
    this.save();
    this.studio.log("config", `首次运行，已按模板 ${path.basename(p)} 初始化 ${Object.keys(picked).length} 项`);
    return Object.keys(picked).sort();
  }

  // 第一次运行时，从旧版配置文件把同名项抄过来（不覆盖已有配置）
  seedFrom(file, keys = null) {
    if (!this.fresh) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      const picked = {};
      for (const [k, v] of Object.entries(raw || {})) {
        if (k in this.defaults && (!keys || keys.includes(k))) picked[k] = v;
      }
      if (!Object.keys(picked).length) return [];
      this.set(picked);
      this.save();
      return Object.keys(picked);
    } catch {
      return [];
    }
  }

  absorb(params) {
    const picked = {};
    for (const [k, v] of Object.entries(params || {})) {
      if (k in this.defaults) picked[k] = v;
    }
    const changed = this.set(picked);
    if (changed.length) {
      this.save();
      this.studio.applyEnv();
      this.studio.view.logLine(`界面上未保存的改动已生效：${changed.join("、")}`);
    }
    return changed;
  }

  coerce(key, value) {
    const def = this.defaults[key];
    if (typeof def === "boolean") {
      if (typeof value === "string") return ["1", "true", "yes", "on", "是"].includes(value.trim().toLowerCase());
      return Boolean(value);
    }
    if (typeof def === "number") {
      let n = Number(value);
      if (!Number.isFinite(n)) return def;
      if (!Number.isInteger(def)) return n;
      n = Math.round(n);
      const [lo, hi] = this.bounds[key] || [];
      if (lo !== undefined) n = Math.max(lo, n);
      if (hi !== undefined) n = Math.min(hi, n);
      return n;
    }
    if (typeof def === "string") return value == null ? "" : String(value);
    return value;
  }

  asObject() { return { ...this.data }; }
}
