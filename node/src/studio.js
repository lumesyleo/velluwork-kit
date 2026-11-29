// Studio：把路径、配置、任务、面板、镜像装在一起
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Settings } from "./config.js";
import { Jobs } from "./jobs.js";
import { Mirrors, CHANNELS } from "./mirrors.js";
import { Packages } from "./pkg.js";
import { Paths } from "./paths.js";
import { Procs } from "./proc.js";
import { View } from "./view.js";
import { fmtTime, openPath } from "./files.js";
import { Checks } from "./envcheck.js";
import {
  HtmlPanel, NoticePanel, FormPanel, ListPanel, ProgressPanel, ResultsPanel,
} from "./panels.js";
import { serve } from "./server.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_SETTINGS = {
  host: "127.0.0.1",
  port: 8090,
  open_browser: true,
  max_upload_mb: 512,
  pkg_timeout: 60,
  pkg_retries: 5,
};

const BOUNDS = {
  port: [1024, 65535],
  max_upload_mb: [1, 65536],
  pkg_timeout: [5, 3600],
  pkg_retries: [1, 50],
};

export class Studio {
  constructor(opts = {}) {
    this.verbose = !!opts.verbose;
    this.paths = new Paths(opts.root);
    this.app = {
      name: opts.name || "Studio",
      subtitle: opts.subtitle || "",
      icon: opts.icon || "bi-grid-1x2",
      version: opts.version || "",
      badges: [],
    };
    this.view = new View(this.app);
    this.actions = new Map();
    this.jobsSpec = new Map();
    this.finishHooks = [];
    this.envHooks = [];
    this.resultsPanels = [];
    this.envVars = {};
    this.url = "";

    this.settings = new Settings(this, { ...DEFAULT_SETTINGS, ...(opts.settings || {}) }, {
      bounds: { ...BOUNDS, ...(opts.bounds || {}) },
      filename: opts.configFile,
      template: opts.configTemplate,
    });
    this.proc = new Procs(this);
    this.jobs = new Jobs(this);
    this.mirrors = new Mirrors(this, opts.channels || CHANNELS);
    this.packages = new Packages(this);
    this.webRoot = Studio.findWeb(opts.webRoot);

    this.action("open_path", (params) => this.actOpenPath(params));
  }

  // ---------------------------------------------------------------- 基础设施
  static findWeb(explicit) {
    const cands = [];
    if (explicit) cands.push(path.resolve(explicit));
    if (process.env.VELLUWORK_WEB) cands.push(path.resolve(process.env.VELLUWORK_WEB));
    cands.push(path.join(HERE, "web"));
    cands.push(path.resolve(HERE, "../../web"));
    cands.push(path.resolve(HERE, "../../../web"));
    cands.push(path.join(process.cwd(), "web"));
    for (const c of cands) {
      if (fs.existsSync(path.join(c, "index.html"))) return c;
    }
    throw new Error("找不到前端资源 web/。把 velluwork-kit/web 放到项目里，或用 VELLUWORK_WEB 指向它。");
  }

  log(scope, message) {
    const line = `${fmtTime()} [${scope}] ${message}`;
    if (this.verbose) console.log(line);
    try {
      const file = path.join(this.paths.logs, `studio-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}.log`);
      fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`, "utf8");
    } catch { /* 日志写不进去不该拖垮程序 */ }
  }

  action(id, fn) { this.actions.set(id, fn); }

  job(id, title, fn) {
    this.jobsSpec.set(id, { title: title || id, fn });
    return fn;
  }

  onFinish(fn) { this.finishHooks.push(fn); return fn; }

  envHook(fn) { this.envHooks.push(fn); return fn; }

  setEnv(values) {
    Object.assign(this.envVars, values);
    this.applyEnv();
  }

  applyEnv() {
    for (const [k, v] of Object.entries(this.envVars)) {
      if (v === null) delete process.env[k];
      else process.env[k] = String(v);
    }
    this.mirrors.applyEnv();
    for (const fn of this.envHooks) {
      try { fn(this); } catch { /* 钩子失败不影响启动 */ }
    }
  }

  result(item) {
    if (this.resultsPanels.length) this.resultsPanels[0].add(item);
  }

  // 结果卡片里的下载链接（中文、空格、反斜杠都要转义）
  fileUrl(p) {
    return `/api/file?path=${encodeURIComponent(String(p))}`;
  }

  setUrl(url) { this.url = url; }

  // ---------------------------------------------------------------- 面板
  checks(opts = {}) {
    return new Checks(this, opts);
  }

  form(id, opts = {}) {
    const p = new FormPanel(this, id, opts);
    this.view.addPanel(p);
    return p;
  }

  list(id, opts = {}) {
    const p = new ListPanel(this, id, opts);
    this.view.addPanel(p);
    return p;
  }

  progress(id = "progress", opts = {}) {
    const p = new ProgressPanel(this, id, opts);
    this.view.addPanel(p);
    return p;
  }

  results(id = "results", opts = {}) {
    const p = new ResultsPanel(this, id, opts);
    this.view.addPanel(p);
    this.resultsPanels.push(p);
    return p;
  }

  notice(id = "notice", opts = {}) {
    const p = new NoticePanel(this, id, { visible: true, ...opts });
    this.view.addPanel(p);
    return p;
  }

  html(id, html = "", opts = {}) {
    const p = new HtmlPanel(this, id, html, opts);
    this.view.addPanel(p);
    return p;
  }

  // ---------------------------------------------------------------- 协议
  state(sinceV = -1, sinceLog = 0) {
    const v = this.view;
    const reset = sinceV > v.rev || sinceLog > v.logSeq;
    const needView = reset || sinceV !== v.rev;
    return {
      v: v.rev,
      reset,
      view: needView ? v.snapshot() : null,
      log: v.logSince(sinceLog),
      toasts: v.takeToasts(),
    };
  }

  async runRequest(body = {}) {
    const kind = String(body.kind || "act").toLowerCase();
    const id = String(body.id || "");
    const params = body.params && typeof body.params === "object" ? body.params : {};

    if (kind === "job") {
      const spec = this.jobsSpec.get(id);
      if (!spec) return { error: `未注册的任务：${id}` };
      if (this.jobs.running()) return { error: "已有任务在运行，先等它结束或停止" };
      // 界面上的当前值先并进配置，免得「改了没保存」导致参数与预期不一致
      this.settings.absorb(params);
      const job = this.jobs.start(id, spec.title, (emit, cancel) => spec.fn(emit, cancel, params),
                                   { params });
      return job ? { ok: true, job: job.id } : { error: "启动失败：已有任务在运行" };
    }

    const fn = this.actions.get(id);
    if (!fn) return { error: `未注册的动作：${id}` };
    try {
      const res = await fn(params);
      if (res == null) return { ok: true };
      if (typeof res === "string") return { ok: true, toast: res };
      return { ok: true, ...res };
    } catch (err) {
      this.log("app", `动作失败 ${id}：${err.message}`);
      return { error: `${err.name}：${err.message}` };
    }
  }

  actOpenPath(params) {
    try {
      openPath(params?.path || this.paths.root);
      return { toast: { text: "已在文件管理器中打开", tone: "ok" } };
    } catch (err) {
      return { error: `打不开：${err.message}` };
    }
  }

  // ---------------------------------------------------------------- 启动
  async run(opts = {}) {
    this.applyEnv();
    this.settings.save();
    this.log("app", `${this.app.name} 启动 · ${this.paths.root}`);
    return serve(this, {
      host: opts.host || this.settings.get("host"),
      port: opts.port || this.settings.get("port"),
      openBrowser: opts.openBrowser,
    });
  }

  async runFromCli(argv = process.argv.slice(2)) {
    const args = { port: null, host: null, openBrowser: null, web: null };
    for (let i = 0; i < argv.length; i += 1) {
      const a = argv[i];
      if (a === "--port") args.port = Number(argv[++i]);
      else if (a === "--host") args.host = argv[++i];
      else if (a === "--no-browser") args.openBrowser = false;
      else if (a === "-v" || a === "--verbose") this.verbose = true;
      else if (a === "--web") args.web = argv[++i];
    }
    if (args.web) this.webRoot = path.resolve(args.web);
    return this.run(args);
  }
}
