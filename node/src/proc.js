// 子进程：输出实况转发 + 退出时整棵树掐掉
import { spawn } from "node:child_process";

/* 把一行命令拆成参数。只认双引号分组，不做反斜杠转义——
   Windows 路径里的 \(比如 C:\models\) 一旦被当转义符就废了。 */
export function splitCmd(line) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(String(line || ""))) !== null) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}

export class Procs {
  constructor(studio) {
    this.studio = studio;
    this.active = new Set();
  }

  async run(cmd, timeout = 8000, cwd = null) {
    return new Promise((resolve) => {
      const child = spawn(cmd[0], cmd.slice(1), { cwd, windowsHide: true });
      let out = "";
      const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } resolve(null); }, timeout);
      child.stdout.on("data", (b) => { out += b.toString("utf8"); });
      child.on("error", () => { clearTimeout(timer); resolve(null); });
      child.on("close", (code) => { clearTimeout(timer); resolve(code === 0 ? out.trim() : null); });
    });
  }

  stream(cmd, emit, cancel = null, opts = {}) {
    const shown = cmd.map((c) => (c.includes(" ") ? `"${c}"` : c)).join(" ");
    emit("log", `$ ${shown}`);
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(cmd[0], cmd.slice(1), {
          cwd: opts.cwd || this.studio.paths.root,
          env: { ...process.env, ...(opts.env || {}) },
          windowsHide: true,
          shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd[0]),
        });
      } catch (err) {
        emit("log", `[失败] 无法启动 ${cmd[0]}：${err.message}`);
        resolve(126);
        return;
      }
      this.active.add(child);
      const flush = (text) => {
        const line = text.replace(/\r$/, "");
        if (line.trim()) emit("log", line);
      };
      // stdout 和 stderr 各有各的缓冲。以前共用一个 buffer：两条流的分片交替拼进去，
      // 半个 UTF-8 字符或半行会跟另一半粘成一行乱码（pip 的下载条 + 警告最容易撞上）。
      // 共用缓冲还制造过一个更隐蔽的现象：进度百分比永远解析不出来。
      const pump = (stream) => {
        let buf = "";
        stream.on("data", (b) => {
          buf += b.toString("utf8");
          const parts = buf.split(/\r?\n/);
          buf = parts.pop();
          for (const line of parts) flush(line);
        });
        return () => {
          if (buf.trim()) flush(buf);
          buf = "";
        };
      };
      const flushOut = pump(child.stdout);
      const flushErr = pump(child.stderr);
      const watchdog = setInterval(() => {
        if (cancel && cancel.isSet()) {
          this.kill(child);
          emit("log", "已取消。");
          clearInterval(watchdog);
        }
      }, 250);
      // 硬超时：有的 CLI 会卡在不该卡的地方（等 stdin、等一个连不上的地址），
      // 不给上限就是一个再也退不出来的任务。Python 侧一直有，这里补齐。
      const deadline = opts.timeout
        ? setTimeout(() => {
            this.kill(child);
            emit("log", `[失败] 命令超时（${opts.timeout}s）`);
          }, opts.timeout * 1000)
        : null;
      child.on("error", (err) => {
        emit("log", `[失败] ${err.message}`);
        clearInterval(watchdog);
        if (deadline) clearTimeout(deadline);
        this.active.delete(child);
        resolve(127);
      });
      child.on("close", (code) => {
        flushOut();
        flushErr();
        clearInterval(watchdog);
        if (deadline) clearTimeout(deadline);
        this.active.delete(child);
        resolve(code ?? -1);
      });
    });
  }

  /* 常驻进程：起完立刻返回，输出逐行进 sink。不占任务槽。
     与 stream 的分工：stream = 跑完才继续（pip / ffmpeg）；spawn = 一直跑着
     （模型服务、dev server）。后者塞进任务里，任务就永远不结束了。 */
  spawn(cmd, sink, opts = {}) {
    const shown = cmd.map((c) => (c.includes(" ") ? `"${c}"` : c)).join(" ");
    let child;
    try {
      child = spawn(cmd[0], cmd.slice(1), {
        cwd: opts.cwd || this.studio.paths.root,
        env: { ...process.env, ...(opts.env || {}) },
        windowsHide: true,
        shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd[0]),
      });
    } catch (err) {
      if (sink) sink(`[失败] 无法启动 ${cmd[0]}：${err.message}`);
      return null;
    }
    this.active.add(child);
    if (sink) sink(`$ ${shown}`);
    let buffer = "";
    const pump = (b) => {
      buffer += b.toString("utf8");
      const parts = buffer.split(/\r?\n/);
      buffer = parts.pop();
      for (const line of parts) if (line.trim() && sink) sink(line.replace(/\r$/, ""));
    };
    child.stdout.on("data", pump);
    child.stderr.on("data", pump);
    child.on("error", (err) => {
      if (sink) sink(`[失败] ${err.message}`);
      this.active.delete(child);
    });
    child.on("close", (code) => {
      if (buffer.trim() && sink) sink(buffer);
      this.active.delete(child);
      if (sink) sink(`[进程退出] ${opts.name || cmd[0]} · 退出码 ${code}`);
    });
    return child;
  }

  alive(child) {
    return !!child && child.exitCode === null;
  }

  killAll() {
    let killed = 0;
    for (const child of [...this.active]) {
      if (child.exitCode === null) {
        this.kill(child);
        killed += 1;
      }
    }
    return killed;
  }

  kill(child) {
    try {
      if (process.platform === "win32") {
        spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], { windowsHide: true });
      } else {
        child.kill("SIGTERM");
        setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* ignore */ } }, 2500);
      }
    } catch { /* ignore */ }
  }
}
