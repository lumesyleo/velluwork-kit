// 文件工具：格式化、扫描、打开、类型判断
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const AUDIO_EXTS = [".wav", ".mp3", ".flac", ".ogg", ".m4a", ".aiff", ".aif", ".opus"];
export const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg", ".avif"];

export function humanSize(num) {
  let n = Number(num) || 0;
  for (const unit of ["B", "KB", "MB", "GB", "TB"]) {
    if (Math.abs(n) < 1024 || unit === "TB") {
      return ["B", "KB"].includes(unit) ? `${Math.round(n)} ${unit}` : `${n.toFixed(1)} ${unit}`;
    }
    n /= 1024;
  }
  return `${n.toFixed(1)} TB`;
}

export function humanTime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  if (s < 60) return `${Math.round(s)} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分 ${String(Math.round(s % 60)).padStart(2, "0")} 秒`;
  const h = Math.floor(m / 60);
  return `${h} 小时 ${String(m % 60).padStart(2, "0")} 分`;
}

export function fmtTime(d = new Date()) {
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

export function scan(root, exts = null, recursive = true) {
  const base = path.resolve(String(root).replace(/^~/, process.env.HOME || process.env.USERPROFILE || ""));
  let stat;
  try { stat = fs.statSync(base); } catch { return []; }
  if (stat.isFile()) {
    return !exts || exts.includes(path.extname(base).toLowerCase()) ? [base] : [];
  }
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { if (recursive) walk(full); }
      else if (ent.isFile() && (!exts || exts.includes(path.extname(full).toLowerCase()))) out.push(full);
    }
  };
  walk(base);
  return out;
}

export function openPath(target) {
  const p = String(target);
  const stat = fs.statSync(p);
  const dir = stat.isDirectory() ? p : path.dirname(p);
  const opener = process.platform === "win32" ? ["explorer", [dir]]
    : process.platform === "darwin" ? ["open", [dir]] : ["xdg-open", [dir]];
  execFile(opener[0], opener[1], () => {});
  return dir;
}

// ---------------------------------------------------------------- 目录的读写

function isUnder(child, parent) {
  const c = path.resolve(String(child));
  const p = path.resolve(String(parent));
  if (c === p) return true;
  const rel = path.relative(p, c);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function protectedRoots() {
  const out = [];
  const home = process.env.HOME || process.env.USERPROFILE || "";
  if (home) {
    out.push(home);
    out.push(path.dirname(home));
  }
  out.push(process.execPath);
  if (process.platform === "win32") {
    for (const k of ["ProgramFiles", "ProgramFiles(x86)", "ProgramData", "SystemRoot", "windir"]) {
      if (process.env[k]) out.push(process.env[k]);
    }
  } else {
    for (const x of ["/etc", "/usr", "/bin", "/sbin", "/lib", "/lib64", "/boot",
      "/dev", "/proc", "/sys", "/var", "/opt", "/root",
      "/Users", "/Applications", "/System", "/Library", "/Volumes"]) out.push(x);
  }
  return out;
}

export function removable(target, { protect = [] } = {}) {
  let p;
  try { p = fs.realpathSync(path.resolve(String(target || ""))); }
  catch { return [false, "目录不存在"]; }
  let stat;
  try { stat = fs.lstatSync(p); } catch { return [false, "目录不存在"]; }
  if (stat.isSymbolicLink()) return [false, "这是软链接，不动它"];
  if (!stat.isDirectory()) return [false, "这不是目录"];
  if (path.parse(p).root === p) return [false, "这是磁盘根目录，不能删"];
  for (const q of protectedRoots()) {
    if (isUnder(q, p)) return [false, `里面放着系统或用户目录（${q}），不能删`];
  }
  for (const q of [process.cwd(), ...protect]) {
    if (q && isUnder(path.resolve(String(q)), p)) return [false, `删了会连带干掉 ${q}`];
  }
  return [true, ""];
}

export function browse(target, { foldersOnly = true, protect = [] } = {}) {
  let p = path.resolve(String(target || "").replace(/^~/, process.env.HOME || process.env.USERPROFILE || ""));
  let stat = null;
  try { stat = fs.statSync(p); } catch { stat = null; }
  if (stat && stat.isFile()) p = path.dirname(p);
  if (!stat || !stat.isDirectory()) p = process.cwd();
  const entries = [];
  try {
    for (const ent of fs.readdirSync(p, { withFileTypes: true })) {
      if (ent.name.startsWith(".")) continue;
      const isDir = ent.isDirectory();
      if (!isDir && foldersOnly) continue;
      entries.push({ name: ent.name, path: path.resolve(path.join(p, ent.name)), dir: isDir });
    }
  } catch { /* 读不到就空着 */ }
  entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : (a.dir ? -1 : 1)));
  const parent = path.dirname(p);
  const [can, reason] = removable(p, { protect });
  return {
    path: p,
    parent: parent === p ? "" : parent,
    entries,
    can_remove: can,
    reason,
  };
}

export function makeDir(parent, name) {
  const raw = String(name || "").trim();
  if (!raw) throw new Error("名字不能为空");
  if (raw === "." || raw === "..") throw new Error("名字不能是 . 或 ..");
  if (raw.includes("/") || raw.includes("\\")) throw new Error("名字里不能带路径分隔符");
  if ([...raw].some((c) => c.charCodeAt(0) < 32)) throw new Error("名字里不能有控制字符");
  if (process.platform === "win32") {
    const stem = raw.split(".")[0].toUpperCase();
    if (["CON", "PRN", "AUX", "NUL"].includes(stem) || /^(COM|LPT)[0-9]$/.test(stem)) {
      throw new Error(`「${raw}」是 Windows 保留名，换一个`);
    }
  }
  const target = path.join(path.resolve(String(parent || "")), raw);
  if (fs.existsSync(target)) throw new Error(`已经有同名的了：${raw}`);
  fs.mkdirSync(target);
  return path.resolve(target);
}

export function removeDir(target, { recursive = false, dryRun = false, protect = [] } = {}) {
  const [ok, why] = removable(target, { protect });
  if (!ok) return { error: why };
  const p = path.resolve(String(target || ""));
  let entries = [];
  try { entries = fs.readdirSync(p); } catch (err) {
    return { error: `读不了这个目录：${err.message}` };
  }
  if (dryRun) {
    return {
      items: entries.length,
      can_remove: true,
      message: entries.length
        ? `这个目录里有 ${entries.length} 项，删掉就没了。`
        : "这个目录是空的。",
    };
  }
  if (entries.length && !recursive) {
    return {
      needs_confirm: true,
      items: entries.length,
      message: `这个目录里有 ${entries.length} 项，删掉就没了。`,
    };
  }
  try {
    fs.rmSync(p, { recursive: true, force: false });
  } catch (err) {
    return { error: `删不掉：${err.message}` };
  }
  return { removed: p, items: entries.length };
}

const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".gif": "image/gif", ".woff2": "font/woff2", ".woff": "font/woff",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".mp4": "video/mp4", ".pdf": "application/pdf",
  ".csv": "text/csv; charset=utf-8", ".txt": "text/plain; charset=utf-8",
  ".mid": "audio/midi", ".midi": "audio/midi",
};

export function mimeOf(p) {
  return MIME[path.extname(String(p)).toLowerCase()] || "application/octet-stream";
}

export function safeName(name, fallback = "file") {
  const base = path.basename(String(name).replace(/\\/g, "/")).trim();
  return base.replace(/\0/g, "") || fallback;
}
