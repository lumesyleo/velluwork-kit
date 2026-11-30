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
import { browse, fmtTime, makeDir, openPath, removeDir } from "./files.js";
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

// 保存设置的动作 id（同 Python 侧）：每页那颗和顶栏那颗都走它
export const SAVE_ACTION = "settings:save";

// 保存按钮的 spec。save:true 是给前端看的标记：存完它会把「未保存」标记清掉。
// action 默认走框架的 settings:save；宿主的设置存在自己的文件里时可以指到自定义动作。
export function saveButton(scope = "page", label = "保存设置", action = null) {
  return {
    id: action || SAVE_ACTION, label, icon: "bi-check2", style: "outline sm",
    save: true, scope, params: { scope },
  };
}

export class Studio {
  constructor(opts = {}) {
    this.verbose = !!opts.verbose;
    this.paths = new Paths(opts.root);
    // 顶栏和每页保存共用的动作 id。宿主的设置若存在自己的文件里，
    // 传进来指到自己的保存动作；默认还是框架的 settings:save。
    this.saveAction = opts.saveAction || SAVE_ACTION;
    this.app = {
      name: opts.name || "Studio",
      subtitle: opts.subtitle || "",
      icon: opts.icon || "bi-grid-1x2",
      version: opts.version || "",
      badges: [],
    };
    // 顶栏的全局保存：设置拆到好几页以后，「保存」不能只长在某一页上。
    // 每页再各自带一颗「保存本页设置」（form({save:true}) 生成）。
    if (opts.globalSave) {
      this.app.save = {
        id: this.saveAction, label: opts.saveLabel || "保存全部设置", icon: "bi-check2",
      };
    }
    this.view = new View(this.app);
    // 导航：左侧那一列入口。每项 {id,label,icon,group,disabled}；面板用 page= 挂到某一页。
    this.pages = (opts.pages || []).map((p) => ({ ...p }));
    this.view.pages = this.pages;
    this.actions = new Map();
    this.jobsSpec = new Map();
    this.finishHooks = [];
    this.envHooks = [];
    this.saveHooks = [];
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
    this.action("browse_path", (params) => this.actBrowsePath(params));
    this.action("make_dir", (params) => this.actMakeDir(params));
    this.action("remove_dir", (params) => this.actRemoveDir(params));
    this.action(SAVE_ACTION, (params) => this.actSaveSettings(params));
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

  // 保存设置之后的回调：fn(changed: string[], scope: string)
  // 设置存下去之后宿主常有几件事要做：刷新折叠行的摘要、把新输出目录加进
  // 允许访问的路径。返回值可以带 {toast} 把提示语换成宿主自己的说法。
  onSave(fn) { this.saveHooks.push(fn); return fn; }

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
    const o = { ...opts };
    const buttons = [...(o.buttons || [])];
    if (o.save) {
      // 每页一颗「保存设置」：只存这一块表单的字段
      const label = typeof o.save === "string" ? o.save : "保存设置";
      buttons.unshift(saveButton("page", label, this.saveAction));
    }
    o.buttons = buttons;
    const p = new FormPanel(this, id, o);
    if (o.save) {
      // 标成「设置表」：前端据此决定它算不算未保存、要不要进全局保存。
      // 临时表单（补录模型那种）不标，免得顶栏的保存按钮被无关改动点亮。
      p.data.settings = true;
    }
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

  // 作业控制条：开始 / 停止 / 强制停止（同 Python 侧）
  jobbar(start = null, opts = {}) {
    const spec = { page: opts.page || "", hint: opts.hint || "", start: { ...(start || {}) } };
    this.view.jobbar = spec;
    this.view.bump();
    return spec;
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
    if (!fn) {
      // 兜底：id 实际是个作业（面板 actions 没写 kind:"job"，或旧宿主没迁移）。
      if (this.jobsSpec.has(id)) return this.runRequest({ kind: "job", id, params });
      return { error: `未注册的动作：${id}` };
    }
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

  actSaveSettings(params = {}) {
    // 存多大范围由前端决定（它决定发多少字段过来）：每页那颗只发本页表单的
    // 字段，顶栏那颗把所有表单的字段一起发来。只写属于设置的项。
    const p = { ...params };
    const scope = String(p.scope || "page");
    delete p.scope;
    const changed = this.settings.absorb(p);
    // 存完把面板里的声明值对齐到刚落盘的值（详见 Python 侧同名方法的说明）
    this.syncSettingFields(p);
    let extra = {};
    for (const fn of this.saveHooks) {
      try {
        const res = fn(changed, scope);
        if (res && typeof res === "object") extra = { ...extra, ...res };
      } catch (err) {
        this.log("app", `保存后的回调失败：${err.message}`);
      }
    }
    if (extra.toast) return { toast: extra.toast };
    if (!changed.length) return { toast: { text: "没有需要保存的改动", tone: "" } };
    const word = scope === "all" ? "全部设置" : "本页设置";
    const shown = changed.slice(0, 3).join("、") + (changed.length > 3 ? "…" : "");
    return { toast: { text: `已保存${word} ${changed.length} 项：${shown}`, tone: "ok" } };
  }

  // 把刚存下的值写回各表单面板的字段声明。
  // 只改这次存过的那几个键——别的字段用户可能正在改、还没存，
  // 把它按旧值盖回去等于替用户做决定。
  syncSettingFields(params = {}) {
    const keys = Object.keys(params).filter((k) => k in this.settings.defaults);
    if (!keys.length) return;
    for (const panel of this.view.panels.values()) {
      if (panel.type !== "form") continue;
      let touched = false;
      for (const f of panel.data.fields || []) {
        if (keys.includes(f.key)) {
          f.value = this.settings.get(f.key);
          touched = true;
        }
        // 镜像字段：开关是另一个键（<key>_on），存的是开关那个键的值。
        // 开关状态也要跟着更新，否则面板上那个开关停在旧位置。
        if (f.switch_key && keys.includes(f.switch_key)) {
          f.enabled = !!this.settings.get(f.switch_key);
          touched = true;
        }
      }
      if (touched) panel.bump();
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

  actBrowsePath(params) {
    try {
      return {
        browse: browse(params?.path || this.paths.root, {
          foldersOnly: params?.folders_only !== false,
          protect: [this.paths.root],
        }),
      };
    } catch (err) {
      return { error: `读不到这个目录：${err.message}` };
    }
  }

  actMakeDir(params) {
    try {
      const made = makeDir(params?.parent || this.paths.root, params?.name || "");
      this.log("app", `新建目录 ${made}`);
      return { path: made, toast: { text: "已新建目录", tone: "ok" } };
    } catch (err) {
      return { error: err.message };
    }
  }

  actRemoveDir(params) {
    try {
      const dryRun = !!params?.dry_run;
      const res = removeDir(params?.path || "", {
        recursive: !!params?.recursive,
        dryRun,
        protect: [this.paths.root],
      });
      if (res.error) return res;
      if (dryRun) return res;
      this.log("app", `删除目录 ${res.removed}（${res.items} 项）`);
      res.toast = { text: "目录已删除", tone: "ok" };
      return res;
    } catch (err) {
      return { error: err.message };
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
