// 检查更新：npm registry 版本 + GitHub 提交
import { execFileSync } from "node:child_process";
import { npmVersionOf } from "./pkg.js";
import { ListPanel } from "./panels.js";

export const STATUS = { OK: "ok", NEW: "new", UNKNOWN: "unknown", MISSING: "missing" };

const UA = "velluwork-kit/updates";

export function verKey(text) {
  const core = String(text).split("+")[0].trim().toLowerCase().replace(/[_\-]/g, ".");
  const out = [];
  for (const chunk of core.split(".")) {
    if (!chunk) continue;
    const m = /^(\d+)(.*)$/.exec(chunk);
    if (m) {
      out.push([1, Number(m[1]), ""]);
      if (m[2]) out.push([0, 0, m[2]]);
    } else {
      out.push([0, 0, chunk]);
    }
  }
  return out;
}

export function verGt(a, b) {
  const ka = verKey(a);
  const kb = verKey(b);
  const n = Math.max(ka.length, kb.length);
  const pad = [1, 0, ""];
  for (let i = 0; i < n; i += 1) {
    const x = ka[i] || pad;
    const y = kb[i] || pad;
    for (let j = 0; j < 3; j += 1) {
      if (x[j] === y[j]) continue;
      return x[j] > y[j];
    }
  }
  return false;
}

export function latestOf(versions) {
  const stable = versions.filter((v) => !/(a|b|rc|dev|alpha|beta)[.\-]?\d*$/.test(v.toLowerCase()));
  const pool = stable.length ? stable : versions;
  return pool.sort((a, b) => (verGt(a, b) ? 1 : verGt(b, a) ? -1 : 0)).at(-1) || null;
}

export async function indexVersions(registry, name) {
  const base = String(registry || "").replace(/\/$/, "");
  const res = await fetch(`${base}/${encodeURIComponent(name)}`, { headers: { "user-agent": UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return Object.keys(data.versions || {});
}

export async function checkNpm(registry, name, installed, label = null) {
  label = label || name;
  try {
    const versions = await indexVersions(registry, name);
    const latest = latestOf(versions);
    if (!installed) {
      return { key: name, label, installed: null, latest, status: STATUS.MISSING, detail: "未安装" };
    }
    if (!latest) {
      return { key: name, label, installed, latest: null, status: STATUS.UNKNOWN, detail: "registry 里没有可用版本" };
    }
    if (verGt(latest, installed)) {
      return { key: name, label, installed, latest, status: STATUS.NEW, detail: `可更新 ${installed} → ${latest}` };
    }
    return { key: name, label, installed, latest, status: STATUS.OK, detail: "已是最新" };
  } catch (err) {
    return { key: name, label, installed, latest: null, status: STATUS.UNKNOWN,
             detail: `查不到最新版本（${err.message}）` };
  }
}

export async function githubHead(repo, proxy = "", timeout = 12000) {
  const slug = String(repo).replace("https://github.com/", "").replace(/\.git$/, "").replace(/^\/|\/$/g, "");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(`${proxy}https://github.com/${slug}/commits/main.atom`,
                            { signal: ctl.signal, headers: { "user-agent": UA } });
    const body = await res.text();
    const m = /Grit::Commit\/([0-9a-f]{40})/.exec(body);
    if (m) {
      const entry = body.split("<entry>")[1] || body;
      const date = /<updated>([^<]+)<\/updated>/.exec(entry)?.[1] || "";
      const title = (/<title[^>]*>\s*(.+?)\s*<\/title>/s.exec(entry)?.[1] || "").replace(/<[^>]+>/g, "").trim();
      return { sha: m[1], date, title, source: "atom" };
    }
  } catch { /* 落到 API */ } finally { clearTimeout(timer); }

  try {
    const res = await fetch(`https://api.github.com/repos/${slug}/commits?per_page=1`,
                            { headers: { "user-agent": UA, accept: "application/vnd.github+json" } });
    const data = await res.json();
    const item = data[0];
    return {
      sha: item.sha,
      date: item.commit?.committer?.date || "",
      title: (item.commit?.message || "").split("\n")[0],
      source: "api",
    };
  } catch {
    return null;
  }
}

export class Updates {
  constructor(studio, opts = {}) {
    this.studio = studio;
    this.readonly = !!opts.readonly;
    this.specs = [];
    this.last = [];
    this.panel = new ListPanel(studio, opts.pid || "updates", {
      title: opts.title || "依赖更新", col: opts.col || "left", empty: "尚未检查",
      actions: [],
    });
    studio.view.addPanel(this.panel);
    studio.action("updates:check", () => this.checkAction());
    studio.action("updates:install", () => this.installAction());
    studio.action("__update_one", (params) => this.installOne(params));
  }

  npm(name, label = null) {
    this.specs.push({ kind: "npm", name, label: label || name });
    return this;
  }

  github(repo, label = null) {
    this.specs.push({ kind: "github", repo, label: label || repo });
    return this;
  }

  async check(emit = null) {
    const registry = this.studio.mirrors.value("npm");
    const proxy = this.studio.mirrors.value("github");
    const root = this.studio.paths.root;
    if (emit) emit("log", `检查依赖更新 · registry ${registry}`);
    const items = await Promise.all(this.specs.map(async (spec) => {
      if (spec.kind === "npm") {
        return checkNpm(registry, spec.name, npmVersionOf(spec.name, root), spec.label);
      }
      const head = await githubHead(spec.repo, proxy);
      if (!head) {
        return { key: spec.repo, label: spec.label, installed: null, latest: null,
                 status: STATUS.UNKNOWN, detail: "暂时连不上 GitHub", kind: "github" };
      }
      const local = this._gitHead(this.studio.paths.root);
      const same = local && head.sha.startsWith(local.slice(0, 7));
      return {
        key: spec.repo, label: spec.label, kind: "github",
        installed: local ? local.slice(0, 7) : null,
        latest: head.sha.slice(0, 7),
        status: same ? STATUS.OK : STATUS.NEW,
        detail: same ? `已是最新（提交 ${head.sha.slice(0, 7)}）`
          : `有新提交 ${head.sha.slice(0, 7)}${head.date ? `（${head.date.slice(0, 10)}）` : ""}`,
      };
    }));
    this.last = items;
    this.render();
    if (emit) {
      const news = items.filter((u) => u.status === STATUS.NEW);
      emit("log", `检查完成：${news.length} 项可更新 / 共 ${items.length} 项`);
      news.forEach((u) => emit("log", `  · ${u.label}  ${u.detail}`));
    }
    return items;
  }

  _gitHead(root) {
    try {
      return execFileSync("git", ["rev-parse", "HEAD"],
                          { cwd: root, encoding: "utf8", windowsHide: true }).trim();
    } catch { return null; }
  }

  render() {
    const items = this.last.map((u) => {
      const entry = {
        label: u.label,
        status: { ok: "", new: "warn", unknown: "", missing: "fail" }[u.status] || "",
        detail: u.detail,
      };
      if (!this.readonly && (u.status === STATUS.NEW || u.status === STATUS.MISSING)) {
        entry.action = "__update_one";
        entry.action_label = "更新";
        entry.params = { spec: u.key, kind: u.kind, latest: u.latest };
      } else {
        entry.value = u.installed || "—";
      }
      return entry;
    });
    const news = this.last.filter((u) => u.status === STATUS.NEW).length;
    this.panel.setItems(items, news ? `${news} 项可更新` : (this.last.length ? "全部为最新" : ""));
    const actions = [{ id: "updates:check", label: "检查", icon: "bi-arrow-repeat", style: "ghost", needs_idle: true }];
    if (news && !this.readonly) {
      actions.push({ id: "updates:install", label: "全部更新", icon: "bi-cloud-download", style: "outline", needs_idle: true });
    }
    this.panel.data.actions = actions;
    this.panel.bump();
  }

  checkAction() {
    const job = this.studio.jobs.start("update-check", "检查更新", async (emit) => {
      await this.check(emit);
      return true;
    });
    return job ? {} : { error: "已有任务在运行" };
  }

  async installOne(params) {
    const { spec, latest, kind } = params || {};
    if (!spec) return { error: "缺少目标" };
    const job = this.studio.jobs.start("update", `更新 ${spec}`, async (emit, cancel) => {
      const ok = kind === "npm"
        ? await this.studio.packages.install([latest ? `${spec}@${latest}` : spec], emit, cancel)
        : await this.studio.packages.install([`git+https://github.com/${spec}`], emit, cancel);
      if (ok) emit("log", "✓ 更新完成。重启程序后新版本才会生效。");
      await this.check();
      return ok;
    });
    return job ? {} : { error: "已有任务在运行" };
  }

  async installAction() {
    const pending = this.last.filter((u) => u.status === STATUS.NEW);
    if (!pending.length) return { error: "没有可更新的项" };
    const job = this.studio.jobs.start("update", "更新依赖", async (emit, cancel) => {
      let all = true;
      for (let i = 0; i < pending.length; i += 1) {
        if (cancel.isSet()) return false;
        const u = pending[i];
        emit("progress", {
          overall: i / pending.length,
          overall_text: `更新 ${i + 1}/${pending.length} · ${u.label}`,
          current: 0, current_text: u.label,
        });
        emit("log", `──── ${u.label}（当前 ${u.installed || "未安装"}）────`);
        const spec = u.kind === "npm"
          ? [u.latest ? `${u.key}@${u.latest}` : u.key]
          : [`git+https://github.com/${u.key}`];
        const ok = await this.studio.packages.install(spec, emit, cancel);
        all = all && ok;
      }
      await this.check(emit);
      return all;
    });
    return job ? {} : { error: "已有任务在运行" };
  }
}
