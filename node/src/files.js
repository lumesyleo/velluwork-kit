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
