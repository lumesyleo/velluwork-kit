// 任务中心：同一时刻只跑一个任务，页面只是观众
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export class CancelToken {
  constructor() { this.flag = false; }
  set() { this.flag = true; }
  isSet() { return this.flag; }
}

export class Job {
  constructor(id, kind, title, meta) {
    this.id = id;
    this.kind = kind;
    this.title = title;
    this.meta = meta || {};
    this.status = "running";
    this.message = "";
    this.started = Date.now() / 1000;
    this.finished = null;
    this.progress = { overall: 0, overall_text: "准备中", current: 0, current_text: "", stats: [] };
    this.results = [];
    this.cancel = new CancelToken();
  }

  state() {
    return {
      id: this.id, kind: this.kind, title: this.title, status: this.status,
      started: this.started, finished: this.finished, message: this.message,
      progress: { ...this.progress }, results: this.results.length,
    };
  }
}

export class Jobs {
  constructor(studio) {
    this.studio = studio;
    this.current = null;
    this.last = null;
    this.interrupted = null;
    this.loadLast();
  }

  file() { return path.join(this.studio.paths.state, "job.json"); }

  loadLast() {
    try {
      const p = this.file();
      if (!fs.existsSync(p)) return;
      const data = JSON.parse(fs.readFileSync(p, "utf8"));
      if (data.status === "running") {
        data.status = "interrupted";
        data.message = "上次退出时任务没跑完，无法从中途恢复";
        this.interrupted = data;
        fs.writeFileSync(p, JSON.stringify(data, null, 1), "utf8");
      }
    } catch { /* 快照坏了不影响启动 */ }
  }

  persist(job) {
    try {
      fs.writeFileSync(this.file(), JSON.stringify(job.state(), null, 1), "utf8");
    } catch { /* 忽略 */ }
  }

  running() {
    return this.current && this.current.status === "running" ? this.current : null;
  }

  latest() { return this.current || this.last; }

  display() {
    const job = this.latest();
    if (!job) {
      return {
        label: "就绪", running: false, attach: "",
        overall: 0, overall_text: "等待任务", current: 0, current_text: "", stats: [],
      };
    }
    const labels = {
      running: job.title, done: "完成", failed: "失败",
      cancelled: "已取消", stopped: "已强制停止", interrupted: "已中断",
    };
    return {
      label: labels[job.status] || job.status,
      running: job.status === "running",
      attach: job.status === "running" ? "任务在服务端运行 · 可关闭页面" : "",
      overall: job.progress.overall || 0, overall_text: job.progress.overall_text || "",
      current: job.progress.current || 0, current_text: job.progress.current_text || "",
      stats: job.progress.stats || [],
      id: job.id, kind: job.kind, title: job.title,
    };
  }

  start(kind, title, fn, meta) {
    if (this.running()) return null;
    const job = new Job(crypto.randomBytes(4).toString("hex"), kind, title, meta);
    this.current = job;
    this.interrupted = null;
    this.sync(job);
    this.studio.log("jobs", `任务开始 [${job.id}] ${title}`);
    this.run(job, fn);
    return job;
  }

  async run(job, fn) {
    const emit = this.makeEmit(job);
    try {
      const result = await fn(emit, job.cancel);
      if (job.status === "running") {
        // 取消优先于返回值：用户按了取消，就不该再报「失败」
        if (job.cancel.isSet()) job.status = "cancelled";
        else if (result === false) job.status = "failed";
        else job.status = "done";
      }
    } catch (err) {
      job.status = "failed";
      job.message = err?.message || String(err);
      this.studio.log("jobs", `任务失败 [${job.id}]：${job.message}`);
      emit("log", `[异常] ${job.message}`);
    } finally {
      job.finished = Date.now() / 1000;
      if (job.status === "done") {
        job.progress = {
          overall: 1,
          overall_text: job.progress.overall_text || "完成",
          current: 1,
          current_text: job.progress.current_text || "完成",
          stats: job.progress.stats || [],     // 收尾时统计格不能丢
        };
      }
      this.last = job;
      this.current = null;
      this.sync(job);
      this.persist(job);
      this.studio.log("jobs", `任务结束 [${job.id}] ${job.status}`);
      for (const cb of this.studio.finishHooks) {
        try { await cb(job); } catch { /* 回调失败不影响任务结论 */ }
      }
    }
  }

  sync(job) {
    if (!job) { this.studio.view.setJob({}); return; }
    // started / finished 一起带上：前端要显示「已用多久」
    this.studio.view.setJob({
      id: job.id, kind: job.kind, title: job.title,
      running: job.status === "running", status: job.status,
      started: job.started, finished: job.finished,
    });
  }

  makeEmit(job) {
    const view = this.studio.view;
    return (kind, payload) => {
      try {
        if (kind === "log") {
          const text = String(payload);
          const tone = text.startsWith("[失败]") || text.startsWith("[异常]") ? "err"
            : text.startsWith("✓") ? "ok" : "";
          view.logLine(text, tone);
        } else if (kind === "progress") {
          const d = payload || {};
          job.progress = {
            overall: Number(d.overall ?? job.progress.overall) || 0,
            overall_text: String(d.overall_text || job.progress.overall_text),
            current: Number(d.current ?? job.progress.current) || 0,
            current_text: String(d.current_text || job.progress.current_text),
            // stats: [{label, value, tone}] 整组替换；不传则沿用
            stats: d.stats || job.progress.stats || [],
          };
          view.bump();
        } else if (kind === "stage") {
          const [label, frac] = payload;
          job.progress.current = Math.max(0, Math.min(1, Number(frac) || 0));
          job.progress.current_text = String(label);
          view.bump();
        } else if (kind === "result") {
          job.results.push(payload);
          this.studio.result(payload);
        } else if (kind === "file_error") {
          view.logLine(`文件失败：${payload}`, "err");
        } else {
          view.logLine(String(payload));
        }
      } catch { /* 事件推不动就算了，任务本身更重要 */ }
    };
  }

  cancel(hard = false) {
    const job = this.running();
    if (!job) return false;
    job.cancel.set();
    if (hard) {
      // Node 无法像 CPython 那样往线程注入异常；能做到的是置标志 + 掐掉子进程。
      // 纯 JS 的密集循环只能靠循环里自己检查 cancel.isSet()。
      this.studio.proc.killAll();
      this.studio.view.logLine("[强制停止] 已置取消标志并终止外部进程", "err");
    }
    return true;
  }

  shutdown() {
    const job = this.running();
    if (!job) return 0;
    job.status = "interrupted";
    job.message = "程序退出，任务中断";
    job.cancel.set();
    this.persist(job);
    return 1;
  }
}
