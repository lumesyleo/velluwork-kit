// HTTP 服务：只用 node:http。协议与 Python 侧逐字相同。
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { mimeOf, safeName } from "./files.js";

const MAX_JSON = 4 * 1024 * 1024;

function send(res, code, body = "", type = "application/json; charset=utf-8", extra = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
  res.writeHead(code, {
    "content-type": type,
    "content-length": buf.length,
    "cache-control": "no-store",
    ...extra,
  });
  res.end(buf);
}

const json = (res, data, code = 200) => send(res, code, JSON.stringify(data), undefined);

function readBody(req, limit = MAX_JSON) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("请求体过大")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.length) return {};
  try {
    const data = JSON.parse(raw.toString("utf8"));
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

function serveStatic(studio, res, rel) {
  const root = studio.webRoot;
  const target = path.resolve(root, rel || "index.html");
  // 用 relative 判断，别用 startsWith：后者会把 web2/ 认成 web/ 的子目录
  const inside = path.relative(root, target);
  const outside = inside.startsWith("..") || path.isAbsolute(inside);
  if (outside || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
    send(res, 404, "未找到", "text/plain; charset=utf-8");
    return;
  }
  // vendor 里的图标字体走长缓存（384 KB，每次刷新重下太浪费），其余保持 no-store
  const extra = inside.startsWith(`vendor${path.sep}`)
    ? { "cache-control": "public, max-age=604800" }
    : {};
  send(res, 200, fs.readFileSync(target), mimeOf(target), extra);
}

function serveFile(studio, req, res, raw) {
  if (!raw) return send(res, 400, JSON.stringify({ error: "缺少 path" }), undefined);
  let p = raw;
  if (!path.isAbsolute(p)) p = path.join(studio.paths.root, p);
  p = path.resolve(p);
  if (!studio.paths.contains(p) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
    return json(res, { error: "不允许访问该路径" }, 403);
  }
  const size = fs.statSync(p).size;
  const rng = req.headers.range;
  let start = 0;
  let end = size - 1;
  let partial = false;
  if (rng && rng.startsWith("bytes=")) {
    const [lo, hi] = rng.slice(6).split(",")[0].split("-");
    if (lo) { start = Number(lo); end = hi ? Number(hi) : size - 1; }
    else if (hi) start = Math.max(0, size - Number(hi));
    partial = true;
    end = Math.min(end, size - 1);
    if (start > end) {
      res.writeHead(416, { "content-range": `bytes */${size}` });
      return res.end();
    }
  }
  const headers = {
    "content-type": mimeOf(p),
    "content-length": end - start + 1,
    "accept-ranges": "bytes",
    "cache-control": "no-store",
  };
  if (partial) headers["content-range"] = `bytes ${start}-${end}/${size}`;
  res.writeHead(partial ? 206 : 200, headers);
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(p, { start, end }).pipe(res);
}

function upload(studio, req, res, query) {
  const name = safeName(query.get("name") || "upload.bin");
  const dest = path.join(studio.paths.input, name);
  const limit = Number(studio.settings.get("max_upload_mb", 512)) * 1024 * 1024;
  let size = 0;
  const out = fs.createWriteStream(dest);
  req.on("data", (chunk) => {
    size += chunk.length;
    if (size > limit) { req.destroy(); out.destroy(); }
  });
  req.pipe(out);
  out.on("finish", () => {
    studio.log("server", `已接收上传：${dest}（${size} 字节）`);
    json(res, { path: dest, size });
  });
  out.on("error", (err) => json(res, { error: `写入失败：${err.message}` }, 500));
}

export function createServer(studio) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const route = url.pathname;
    try {
      if (req.method === "GET" || req.method === "HEAD") {
        if (route === "/api/state") {
          // HEAD 不该有副作用：state() 会 takeToasts()，顺手把提示取走
          if (req.method === "HEAD") return send(res, 200, "");
          const v = Number(url.searchParams.get("v") ?? -1);
          const log = Number(url.searchParams.get("log") ?? 0);
          return json(res, studio.state(Number.isFinite(v) ? v : -1, Number.isFinite(log) ? log : 0));
        }
        if (route === "/api/file") return serveFile(studio, req, res, url.searchParams.get("path"));
        return serveStatic(studio, res, route === "/" ? "index.html" : decodeURIComponent(route.slice(1)));
      }

      if (req.method === "POST") {
        if (route === "/api/run") {
          return json(res, await studio.runRequest(await readJson(req)));
        }
        if (route === "/api/control") {
          const body = await readJson(req);
          const hard = (body.op || "cancel") === "hard";
          const ok = studio.jobs.cancel(hard);
          return json(res, ok
            ? { ok: true, toast: { text: hard ? "已强制停止" : "已请求取消", tone: "warn" } }
            : { error: "没有正在运行的任务" });
        }
        return json(res, { error: "未知端点" }, 404);
      }

      if (req.method === "PUT" && route === "/api/upload") {
        return upload(studio, req, res, url.searchParams);
      }
      return json(res, { error: "未知端点" }, 404);
    } catch (err) {
      studio.log("server", `${req.method} ${route} 失败：${err.message}`);
      if (!res.headersSent) json(res, { error: `${err.name}：${err.message}` }, 500);
      else res.end();
    }
  });
}

function openBrowser(url) {
  const cmd = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  execFile(cmd[0], cmd[1], () => {});
}

export function serve(studio, opts = {}) {
  const host = opts.host || studio.settings.get("host", "127.0.0.1");
  const start = Number(opts.port || studio.settings.get("port", 8090));
  const wantBrowser = opts.openBrowser ?? studio.settings.get("open_browser", true);

  return new Promise((resolve) => {
    let port = start;
    const attempt = () => {
      const server = createServer(studio);
      server.once("error", (err) => {
        if (err.code === "EADDRINUSE" && port - start < 30) {
          port += 1;
          attempt();
        } else {
          studio.log("server", `启动失败：${err.message}`);
          resolve(1);
        }
      });
      server.listen(port, host, () => {
        const url = `http://${host}:${port}`;
        studio.setUrl(url);
        console.log(`  ${studio.app.name || "Studio"}  →  ${url}`);
        console.log("  按 Ctrl+C 停止。");
        studio.log("server", `服务已启动：${url}`);
        if (wantBrowser) setTimeout(() => openBrowser(url), 700);

        const stop = (signal) => {
          studio.log("server", `收到 ${signal}，正在停止`);
          try { studio.jobs.shutdown(); studio.proc.killAll(); } catch { /* ignore */ }
          server.close(() => resolve(0));
          setTimeout(() => resolve(0), 1500);
        };
        process.once("SIGINT", () => stop("SIGINT"));
        process.once("SIGTERM", () => stop("SIGTERM"));
      });
    };
    attempt();
  });
}
