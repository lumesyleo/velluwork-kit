// 视图：宿主侧唯一真相。字段名与 Python 侧完全一致，前端不区分宿主。
import { fmtTime } from "./files.js";

export class View {
  constructor(app) {
    this.rev = 1;
    this.app = app || {};
    this.panels = new Map();
    this.job = {};
    this.log = [];
    this.logSeq = 0;
    this.toasts = [];
    this.logCap = 1500;
    // 导航（与 Python 侧同名字段）：每项 {id,label,icon,group,disabled}
    this.pages = [];
    // 作业控制条：{page,start:{id,label,icon,from},hint}
    this.jobbar = {};
  }

  bump() { this.rev += 1; }

  badge(key, text, tone = "", icon = "", mono = false) {
    const list = this.app.badges || [];
    const item = { key, text, tone, icon, mono };
    const i = list.findIndex((b) => b.key === key);
    if (i >= 0) {
      if (JSON.stringify(list[i]) !== JSON.stringify(item)) {
        list[i] = item;
        this.app.badges = list;
        this.bump();
      }
      return;
    }
    list.push(item);
    this.app.badges = list;
    this.bump();
  }

  addPanel(panel) {
    this.panels.set(panel.id, panel);
    this.bump();
  }

  panel(id) { return this.panels.get(id); }

  setJob(data) {
    if (JSON.stringify(data) !== JSON.stringify(this.job)) {
      this.job = data;
      this.bump();
    }
  }

  // 只推进日志游标，不动 rev：日志是独立通道，前端自己 append。
  // （早先这里 bump 了 rev，等于每行日志都让浏览器重收整棵面板树。）
  logLine(text, tone = "") {
    this.logSeq += 1;
    this.log.push({ seq: this.logSeq, time: fmtTime(), text: String(text), tone });
    if (this.log.length > this.logCap) this.log.splice(0, this.log.length - this.logCap);
  }

  logSince(seq) {
    return { seq: this.logSeq, lines: this.log.filter((e) => e.seq > seq) };
  }

  toast(text, tone = "info") {
    this.toasts.push({ text: String(text), tone });
  }

  takeToasts() {
    const out = this.toasts;
    this.toasts = [];
    return out;
  }

  snapshot() {
    const panels = [];
    for (const p of this.panels.values()) {
      const built = p.build();
      if (built) panels.push(built);
    }
    return { app: this.app, panels, job: this.job, pages: this.pages, jobbar: this.jobbar };
  }
}
