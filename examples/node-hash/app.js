// 示例：目录文件指纹（Node 宿主）
//
// 与 examples/python-hash 是同一个工具、同一套界面，只是宿主换成了 Node。
// 用来证明：界面不认识宿主，协议是两侧共用的。
//
// 跑起来：node velluwork-kit/examples/node-hash/app.js
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  Studio, checkNode, checkWritable, checkDisk, checkCommand,
  humanSize, scan,
} from "../../node/src/index.js";

const st = new Studio({
  name: "文件指纹",
  subtitle: "目录 → SHA-256 清单 · 本地运行",
  icon: "bi-fingerprint",
  version: "0.1.0",
  settings: { port: 8093 },
  // 导航：左侧那一列入口，右侧是当前入口的内容
  pages: [
    { id: "work", label: "工作台", icon: "bi-speedometer2", group: "工作" },
    { id: "settings", label: "运行设置", icon: "bi-sliders", group: "配置" },
  ],
});

// 作业控制条：开始 / 停止 / 强制停止。开始要跨面板取值，所以写 from。
st.jobbar(
  { id: "hash", label: "开始计算", icon: "bi-play-fill", from: ["input"] },
  { page: "work", hint: "任务在服务端跑：刷新页面、关标签页都不影响。" },
);

// ---------------------------------------------------------------- 环境自检
const checks = st.checks({ title: "环境自检", col: "main", page: "work" });
checks.add("node", "Node.js", checkNode);
checks.add("output", "输出目录可写", () => checkWritable(st.paths.output));
checks.add("disk", "磁盘空间", () => checkDisk(st.paths.root, 2));
checks.add("git", "Git", () => checkCommand("git", "可选，用于检查自身提交"), { tag: "可选" });
await checks.refresh();

// ---------------------------------------------------------------- 设置
st.settings.ensure("chunk_mb", 4);
st.settings.ensure("out_dir", st.paths.output);
st.form("settings", {
  title: "运行设置",
  col: "main",
  page: "settings",
  hint: "设置项只影响本程序，不改系统环境。",
  // save: true —— 表单底部自带一颗「保存设置」，只存这一块
  save: true,
  fields: [
    st.mirrors.field("npm", "npm_registry", "npm 源"),
    {
      type: "number", key: "chunk_mb", label: "读取块大小（MB）",
      value: st.settings.get("chunk_mb"), min: 1, max: 64, step: 1,
      hint: "大文件按块读，块越大越快、占用内存越高。",
    },
    {
      type: "text", key: "out_dir", label: "输出目录", pick: "folder",
      value: st.settings.get("out_dir"),
    },
  ],
});

// 存完要把镜像开关写回环境变量（地址换了要立刻生效）
st.onSave(() => {
  st.applyEnv();
});

// ---------------------------------------------------------------- 输入
const intro = st.notice("intro", {
  title: "三步",
  text: "填一个目录（或把文件拖进来）→ 开始 → 下载清单。任务跑在服务端，关掉页面不会中断。",
  icon: "bi-lightbulb",
  tone: "accent",
  page: "work",
  actions: [{ id: "open_path", label: "打开工作目录", icon: "bi-folder2-open", style: "ghost" }],
});

// 开始 / 停止 / 强制停止都在首页的作业控制条上，这里只管填参数
st.form("input", {
  title: "输入",
  col: "main",
  page: "work",
  fields: [
    {
      type: "text", key: "path", label: "目录或单个文件", pick: "folder",
      value: st.paths.input, placeholder: "例如 D:/素材",
    },
    {
      type: "text", key: "exts", label: "只处理这些扩展名", optional: true,
      placeholder: "jpg,png,wav（留空 = 全部）",
    },
    { type: "file", key: "upload", target: "path", label: "或者直接传一个文件",
      accept_label: "任意文件", hint: "上传后路径会自动填到上面。" },
  ],
});

st.progress("progress", { page: "work" });
st.results("results", { title: "清单", page: "work" });

// ---------------------------------------------------------------- 任务
const sha256 = (file, emit, cancel, state) => new Promise((resolve, reject) => {
  const hash = crypto.createHash("sha256");
  const size = fs.statSync(file).size;
  const chunk = Math.max(1, Number(st.settings.get("chunk_mb", 4))) * 1024 * 1024;
  let read = 0;
  const stream = fs.createReadStream(file, { highWaterMark: chunk });
  stream.on("data", (buf) => {
    if (cancel.isSet()) { stream.destroy(); resolve(null); return; }
    hash.update(buf);
    read += buf.length;
    state.done += buf.length;
    emit("progress", {
      overall: Math.min(1, state.done / (state.total || 1)),
      overall_text: `${state.index}/${state.count} · ${humanSize(state.done)} / ${humanSize(state.total)}`,
      current: size ? read / size : 1,
      current_text: `${path.basename(file)} · ${humanSize(read)}${size ? ` / ${humanSize(size)}` : ""}`,
    });
  });
  stream.on("error", reject);
  stream.on("end", () => resolve(hash.digest("hex")));
});

st.job("hash", "计算指纹", async (emit, cancel, params) => {
  const raw = String(params.path || "").trim();
  if (!raw) { emit("log", "[失败] 先填一个目录或文件"); return false; }
  const root = path.resolve(raw);
  if (!fs.existsSync(root)) { emit("log", `[失败] 路径不存在：${root}`); return false; }

  const exts = String(params.exts || "")
    .replace(/，/g, ",").split(",").map((s) => s.trim().toLowerCase())
    .filter(Boolean).map((s) => (s.startsWith(".") ? s : `.${s}`));
  const targets = scan(root, exts.length ? exts : null);
  if (!targets.length) { emit("log", "[失败] 这个目录里没有符合条件的文件"); return false; }

  const outDir = st.settings.get("out_dir") || st.paths.output;
  fs.mkdirSync(outDir, { recursive: true });
  const total = targets.reduce((sum, p) => sum + fs.statSync(p).size, 0) || 1;
  const state = { done: 0, total, index: 0, count: targets.length };
  const rows = [];
  const t0 = Date.now();
  emit("log", `扫描到 ${targets.length} 个文件 · ${humanSize(total)}`);

  for (let i = 0; i < targets.length; i += 1) {
    if (cancel.isSet()) { emit("log", "已取消，剩余文件不再处理。"); break; }
    const file = targets[i];
    state.index = i + 1;
    emit("log", `[${i + 1}/${targets.length}] ${path.basename(file)}`);
    const digest = await sha256(file, emit, cancel, state);
    if (digest === null) { emit("log", "已取消。"); break; }
    rows.push({
      path: path.relative(root, file),
      size: fs.statSync(file).size,
      sha256: digest,
      mtime: new Date(fs.statSync(file).mtime).toLocaleString("sv-SE"),
    });
  }

  if (!rows.length) { emit("log", "[失败] 没有产出任何结果"); return false; }

  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const jsonPath = path.join(outDir, `manifest-${stamp}.json`);
  const csvPath = path.join(outDir, `manifest-${stamp}.csv`);
  fs.writeFileSync(jsonPath, JSON.stringify({ root, count: rows.length, files: rows }, null, 1), "utf8");
  const csv = ["path,size,sha256,mtime",
    ...rows.map((r) => [r.path, r.size, r.sha256, r.mtime].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")),
  ].join("\n");
  fs.writeFileSync(csvPath, `\uFEFF${csv}`, "utf8");

  const elapsed = (Date.now() - t0) / 1000;
  const speed = total / elapsed / 1048576;
  emit("log", `✓ ${rows.length} 个文件 · ${humanSize(total)} · ${elapsed.toFixed(1)}s`);
  emit("result", {
    name: `${path.basename(root) || root} · ${rows.length} 个文件`,
    meta: [{ text: humanSize(total) }, { text: `${elapsed.toFixed(1)}s · ${speed.toFixed(0)} MB/s`, tone: "ok" }],
    links: [
      { label: "JSON", href: `/api/file?path=${encodeURIComponent(jsonPath)}`, icon: "bi-filetype-json", download: true },
      { label: "CSV", href: `/api/file?path=${encodeURIComponent(csvPath)}`, icon: "bi-filetype-csv", download: true },
    ],
    body: {
      type: "table",
      columns: ["文件", "大小", "SHA-256"],
      rows: rows.slice(0, 15).map((r) => [r.path, humanSize(r.size), `${r.sha256.slice(0, 20)}…`]),
    },
  });
  return true;
});

st.onFinish((job) => {
  if (job.kind !== "hash") return;
  const label = { done: "完成", failed: "失败", cancelled: "已取消", stopped: "已停止" }[job.status] || job.status;
  st.view.badge("last", `上次 ${label}`, job.status === "done" ? "ok" : "warn", "bi-clock-history");
  intro.hide();
});

st.view.badge("mode", "本地", "", "bi-hdd", true);
await st.runFromCli();
