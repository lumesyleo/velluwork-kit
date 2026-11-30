// 环境自检：一行一个「装没装对」，原则同样是不做重活
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ChecksPanel } from "./panels.js";

export const OK = "ok";
export const WARN = "warn";
export const FAIL = "fail";

const exec = (cmd, args, timeout = 6000) => new Promise((resolve) => {
  execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) => {
    resolve(err ? null : String(stdout).trim());
  });
});

export function checkNode() {
  return [OK, `${process.version} · ${process.execPath}`];
}

export async function checkCommand(cmd, hint = "") {
  const out = await exec(cmd, ["--version"], 4000);
  if (out) return [OK, out.split("\n")[0]];
  return [WARN, `未找到 ${cmd}` + (hint ? `：${hint}` : "")];
}

export function checkPackage(name, root) {
  const p = path.join(root, "node_modules", name, "package.json");
  try {
    const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
    return [OK, `v${pkg.version}`];
  } catch {
    return [FAIL, "未安装"];
  }
}

export async function checkGpu() {
  const out = await exec("nvidia-smi",
    ["--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"], 6000);
  if (!out) return [WARN, "未检测到 NVIDIA 显卡"];
  const first = out.split("\n")[0].split(",").map((s) => s.trim());
  return [OK, first.length >= 3 ? `${first[0]} · ${first[1]} MiB · 驱动 ${first[2]}` : out.split("\n")[0]];
}

export async function checkDisk(target, minFreeGb = 5) {
  try {
    const st = await fs.promises.statfs(target);
    const free = (st.bavail * st.bsize) / 1024 ** 3;
    return [free >= minFreeGb ? OK : WARN, `剩余 ${free.toFixed(1)} GB`];
  } catch (err) {
    return [WARN, `无法读取磁盘信息：${err.message}`];
  }
}

export async function checkWritable(target) {
  try {
    fs.mkdirSync(target, { recursive: true });
    const probe = path.join(target, ".write_probe");
    fs.writeFileSync(probe, "ok");
    fs.rmSync(probe, { force: true });
    return [OK, target];
  } catch (err) {
    return [FAIL, `不可写：${err.message}`];
  }
}

export class Checks {
  constructor(studio, opts = {}) {
    this.studio = studio;
    this.specs = [];
    this.last = [];
    this.panel = new ChecksPanel(studio, opts.pid || "checks", {
      title: opts.title || "环境自检",
      col: opts.col || "left",
      page: opts.page || "",
      actions: [{ id: "checks:refresh", label: "重新检测", icon: "bi-arrow-clockwise", style: "ghost" }],
    });
    studio.view.addPanel(this.panel);
    studio.action("checks:refresh", async () => { await this.refresh(); return { toast: "已重新检测" }; });
  }

  collapsible(collapsed = false, summary = "") {
    this.panel.collapsible(collapsed, summary);
    return this;
  }

  add(key, label, fn, opts = {}) {
    this.specs.push({ key, label, fn, tag: opts.tag || "", action: opts.action || null,
                      actionLabel: opts.actionLabel || "修复" });
    return this;
  }

  async refresh() {
    const items = await Promise.all(this.specs.map(async (spec) => {
      let status = FAIL;
      let detail = "";
      try {
        const res = await spec.fn();
        [status, detail] = Array.isArray(res) ? res : [OK, String(res)];
      } catch (err) {
        detail = `检测失败：${err.message}`;
      }
      const row = { key: spec.key, label: spec.label, status, detail };
      if (spec.tag) row.tag = spec.tag;
      if (spec.action) { row.action = spec.action; row.action_label = spec.actionLabel; }
      return row;
    }));
    this.last = items;
    const bad = items.filter((c) => c.status !== OK).length;
    this.panel.setItems(items);
    this.panel.note = bad ? `${bad} 项待处理` : "全部就绪";
    this.panel.bump();
    return items;
  }

  get(key) {
    return this.last.find((c) => c.key === key) || null;
  }
}
