// 把一条命令行包成「表单 → 任务 → 日志」。与 Python 侧 `velluwork/cli.py` 同构。
//
//   const spec = new Spec("ffmpeg -y -i {src} -vn -c:a {codec} -b:a {bitrate}k {dst}", [
//     { key: "src", label: "源文件", type: "file" },
//     { key: "codec", label: "编码", type: "select",
//       options: [{ value: "aac", label: "AAC" }, { value: "libmp3lame", label: "MP3" }] },
//     { key: "bitrate", label: "码率", type: "number", value: 192 },
//     { key: "dst", label: "输出", value: "out.m4a" },
//   ]);
//
//   studio.job("go", "转码", async (emit, cancel, params) =>
//     spec.run(params, emit, cancel, { procs: studio.proc, onLine: (l) => {
//       const p = parsePercent(l);
//       return p == null ? null : { overall: p };
//     } }));
//
// 为什么先切词再替换：先替换就要给值加引号、再指望分词器解析对，Windows 路径
// 一带反斜杠就坏。先 splitCmd 把模板切成 argv，再在每个 token 里替换占位符，
// 空格和反斜杠天生在同一个元素里，一个引号都不用写。
//
// `[[...]]` 是按条件去留的片段：块里占位符全填了才保留；`[[?overwrite --yes]]`
// 这种带 `?字段` 开头的块，字段为真才保留（布尔开关的写法）。

import { Procs, splitCmd } from "./proc.js";

const PLACEHOLDER = /\{([A-Za-z_][\w]*)\}/g;
const COND = /\[\[([\s\S]*?)\]\]/g;
const FLAG = /^\?\s*([A-Za-z_]\w*)\s*/;
const PCT = /(\d{1,3}(?:\.\d+)?)\s*%/;
const RATIO = /(?<![\w.])(\d{1,6})\s*\/\s*(\d{1,6})(?![\w.])/;

const TRUTHY = new Set(["1", "true", "yes", "on", "y", "t"]);

function truthy(value) {
  if (typeof value === "boolean") return value;
  if (value === null || value === undefined) return false;
  if (typeof value === "number") return value !== 0;
  return TRUTHY.has(String(value).trim().toLowerCase());
}

/** `45.2%` → 0.452；没有就 null。 */
export function parsePercent(line) {
  const m = PCT.exec(String(line ?? ""));
  if (!m) return null;
  const v = Number(m[1]);
  if (!Number.isFinite(v)) return null;
  return Math.max(0, Math.min(1, v / 100));
}

/** `3/10` → [3, 10]；`1920/1080` 这种分母比分子小的会被过滤掉。 */
export function parseRatio(line) {
  const m = RATIO.exec(String(line ?? ""));
  if (!m) return null;
  const done = Number(m[1]);
  const total = Number(m[2]);
  if (!total || done > total) return null;
  return [done, total];
}

function texts(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "1" : "";
  return String(value).trim();
}

export class Spec {
  constructor(template, fields = [], opts = {}) {
    this.template = template;
    this.fields = [...fields];
    this.cwd = opts.cwd ?? null;
    this.env = { ...(opts.env || {}) };
    this.timeout = opts.timeout ?? null;
  }

  /** 字段初始值，直接喂给 st.form({ fields }) 用同一份声明。 */
  defaults() {
    const out = {};
    for (const f of this.fields) if ("value" in f) out[f.key] = f.value;
    return out;
  }

  /** 没填的必填项（optional: true 与布尔开关不算）。 */
  missing(params) {
    const out = [];
    for (const f of this.fields) {
      if (f.optional || f.type === "bool") continue;
      if (!texts((params || {})[f.key])) out.push(f.label || f.key);
    }
    return out;
  }

  /** `[[...]]` 的去留：`?flag` 开头按布尔判定，其余看块里占位符是否都填了。 */
  _block(params, inner) {
    let body = inner;
    const flag = FLAG.exec(inner);
    if (flag) {
      if (!truthy((params || {})[flag[1]])) return "";
      body = inner.slice(flag[0].length);
    }
    const keys = [...body.matchAll(PLACEHOLDER)].map((m) => m[1]);
    return keys.every((k) => texts((params || {})[k])) ? body : "";
  }

  /** 模板 → argv。`[[...]]` 块按条件去留，空的 token 也丢掉。 */
  argv(params) {
    const text = String(this.template ?? "").replace(COND, (_, inner) => this._block(params, inner));
    const out = [];
    for (const token of splitCmd(text)) {
      const filled = token.replace(PLACEHOLDER, (_, k) => texts((params || {})[k]));
      if (filled) out.push(filled);
    }
    return out;
  }

  /** 给人看的命令行（带引号）。 */
  preview(params) {
    return this.argv(params).map((a) => (a.includes(" ") ? `"${a}"` : a)).join(" ");
  }

  /**
   * 跑完返回 true/false。缺参数抛 Error（任务中心会记成 [异常]）。
   * onLine(line) 返回 progress 对象就顺手推一次进度，返回 null 就只当日志。
   * skip(line) 返回 true 的行不写进日志（-progress 那种键值刷屏），但仍然先过 onLine。
   */
  async run(params, emit, cancel = null, opts = {}) {
    const lack = this.missing(params);
    if (lack.length) throw new Error("还缺：" + lack.join("、"));

    const argv = this.argv(params);
    if (!argv.length) throw new Error("命令是空的：模板里的占位符一个都没填上");

    const procs = opts.procs || new Procs();
    const onLine = opts.onLine || null;
    const skip = opts.skip || null;
    const throttle = opts.throttle ?? 0.15;
    let last = 0;

    const tap = (kind, payload) => {
      if (kind === "log") {
        if (onLine) {
          let upd = null;
          try {
            upd = onLine(String(payload));
          } catch {
            upd = null;
          }
          // { overall: null } 这种半边空的不能推：emit 会把 null 当 0，进度条被打回原点
          if (upd && typeof upd === "object") {
            upd = Object.fromEntries(Object.entries(upd).filter(([, v]) => v !== null && v !== undefined));
          }
          if (upd && Object.keys(upd).length) {
            const now = Date.now() / 1000;
            if (now - last >= throttle || Number(upd.overall || 0) >= 1) {
              last = now;
              emit("progress", upd);
            }
          }
        }
        if (skip) {
          let hide = false;
          try {
            hide = !!skip(String(payload));
          } catch {
            hide = false;
          }
          if (hide) return;
        }
      }
      emit(kind, payload);
    };

    const code = await procs.stream(argv, tap, cancel, {
      cwd: this.cwd,
      env: this.env,
      timeout: this.timeout,
    });
    if (cancel && cancel.isSet()) return false;
    if (code !== 0) {
      emit("log", `[失败] 退出码 ${code}`);
      return false;
    }
    return true;
  }
}
