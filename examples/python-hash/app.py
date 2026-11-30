"""示例：目录文件指纹（Python 宿主）。

一个 150 行的小工具，把 Velluwork 里的东西几乎全用了一遍：
  环境自检 + 修复动作、镜像设置、任务、双进度、日志、结果卡片、文件下载。

它本身也有用：给一个素材目录算 SHA-256，产出 manifest.json / manifest.csv，
用来做「这个文件拷过去还是不是同一个」这种核对。

跑起来：  python velluwork-kit/examples/python-hash/app.py
依赖：    无（Python 3.10+ 标准库）
"""

from __future__ import annotations

import csv
import hashlib
import os
import time
from pathlib import Path
from urllib.parse import quote

import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))

import velluwork as kit
from velluwork import envcheck, files

st = kit.Studio(
    name="文件指纹",
    subtitle="目录 → SHA-256 清单 · 本地运行",
    icon="bi-fingerprint",
    version=kit.__version__,
    settings={"port": 8091},
    # 导航：左侧那一列入口，右侧是当前入口的内容。
    # 「运行设置」平时不动，单独一页，不跟每天都要看的流程挤在一起。
    pages=[
        {"id": "work", "label": "工作台", "icon": "bi-speedometer2", "group": "工作"},
        {"id": "settings", "label": "运行设置", "icon": "bi-sliders", "group": "配置"},
    ],
)

# 作业控制条：开始 / 停止 / 强制停止。开始要跨面板取值，所以写 from。
st.jobbar(
    start={"id": "hash", "label": "开始计算", "icon": "bi-play-fill", "from": ["input"]},
    page="work",
    hint="任务在服务端跑：刷新页面、关标签页都不影响，重新打开还能接上进度。",
)

# ---------------------------------------------------------------- 环境自检
checks = st.checks(title="环境自检", col="main", page="work")
checks.add("python", "Python 解释器", envcheck.check_python)
checks.add("output", "输出目录可写", lambda: envcheck.check_writable(st.paths.output))
checks.add("disk", "磁盘空间", lambda: envcheck.check_disk(st.paths.root, 2))
# 一个「缺了也能用、但提示你补」的例子：带修复按钮，点了只打印安装方法
checks.add("ffmpeg", "FFmpeg", lambda: envcheck.check_command("ffmpeg", hint="可选，本工具不需要"),
           action="hint:ffmpeg", action_label="安装方法")
st.action("hint:ffmpeg", lambda p: st.view.log_line(
    "Windows: winget install Gyan.FFmpeg ｜ macOS: brew install ffmpeg ｜ Linux: apt install ffmpeg") or
    {"toast": {"text": "安装方法已打印到日志", "tone": "ok"}})

# ---------------------------------------------------------------- 设置（镜像）
settings = st.form(
    "settings", "运行设置", col="main", page="settings",
    hint="设置项只影响本程序拉起的下载与安装，不改系统环境。",
    # save=True：表单底部自带一颗「保存设置」，只存这一块。
    save=True,
    fields=[
        st.mirrors.field("pypi", "pkg_source", "Python 包源"),
        {
            "type": "number", "key": "chunk_mb", "label": "读取块大小（MB）",
            "value": 4, "min": 1, "max": 64, "step": 1,
            "hint": "大文件按块读，块越大越快、占用内存越高。",
        },
        {
            "type": "text", "key": "out_dir", "label": "输出目录", "pick": "folder",
            "value": str(st.paths.output),
        },
    ],
)
st.settings.ensure("chunk_mb", 4)
st.settings.ensure("out_dir", str(st.paths.output))

# 存完要把镜像开关写回环境变量（地址换了要立刻生效）
@st.on_save
def _after_save(changed: list[str], scope: str):
    st.apply_env()
    return None

# ---------------------------------------------------------------- 输入
intro = st.notice("intro", "三步", "填一个目录（或把文件拖进来）→ 开始 → 下载清单。"
                  "任务跑在服务端，关掉页面不会中断，重开还会接上进度。",
                  tone="accent", icon="bi-lightbulb", page="work",
                  actions=[{"id": "open_path", "label": "打开工作目录",
                            "icon": "bi-folder2-open", "style": "ghost"}])

# 开始 / 停止 / 强制停止都在首页的作业控制条上，这里只管填参数
st.form(
    "input", "输入", col="main", page="work",
    fields=[
        {"type": "text", "key": "path", "label": "目录或单个文件", "pick": "folder",
         "value": str(st.paths.input), "placeholder": "例如 D:/素材"},
        {"type": "text", "key": "exts", "label": "只处理这些扩展名", "optional": True,
         "placeholder": "jpg,png,wav（留空 = 全部）"},
        {"type": "file", "key": "upload", "target": "path", "label": "或者直接传一个文件",
         "accept_label": "任意文件", "hint": "上传后路径会自动填到上面。"},
    ],
)

st.progress("progress", page="work", overall_label="总进度", current_label="当前文件")
results = st.results("results", title="清单", page="work")

# ---------------------------------------------------------------- 任务

def _iter_chunks(fh, size: int):
    while True:
        chunk = fh.read(size)
        if not chunk:
            return
        yield chunk


@st.job("hash", title="计算指纹")
def _hash(emit, cancel, params):
    raw = str(params.get("path") or "").strip()
    if not raw:
        emit("log", "[失败] 先填一个目录或文件")
        return False
    root = Path(raw).expanduser()
    if not root.exists():
        emit("log", f"[失败] 路径不存在：{root}")
        return False

    exts = None
    for token in str(params.get("exts") or "").replace("，", ",").split(","):
        token = token.strip().lower().lstrip(".")
        if token:
            exts = (exts or ()) + (f".{token}",)

    targets = files.scan(root, exts)
    if not targets:
        emit("log", "[失败] 这个目录里没有符合条件的文件")
        return False

    out_dir = Path(st.settings.get("out_dir") or st.paths.output)
    out_dir.mkdir(parents=True, exist_ok=True)
    chunk = max(1, int(st.settings.get("chunk_mb", 4))) * 1024 * 1024

    total_bytes = sum(p.stat().st_size for p in targets) or 1
    done_bytes = 0
    rows = []
    t_all = time.time()
    emit("log", f"扫描到 {len(targets)} 个文件 · {files.human_size(total_bytes)} · 块 {chunk // 1048576} MB")

    for i, path in enumerate(targets, start=1):
        if cancel.is_set():
            emit("log", "已取消，剩余文件不再处理。")
            break
        digest = hashlib.sha256()
        size = path.stat().st_size
        read = 0
        emit("log", f"[{i}/{len(targets)}] {path.name}")
        with open(path, "rb") as fh:
            for buf in _iter_chunks(fh, chunk):
                if cancel.is_set():
                    break
                digest.update(buf)
                read += len(buf)
                done_bytes_est = done_bytes + read
                emit("progress", {
                    "overall": min(1.0, done_bytes_est / total_bytes),
                    "overall_text": f"{i}/{len(targets)} · {files.human_size(done_bytes_est)} / "
                                    f"{files.human_size(total_bytes)}",
                    "current": read / size if size else 1.0,
                    "current_text": f"{path.name} · {files.human_size(read)}"
                                    + (f" / {files.human_size(size)}" if size else ""),
                })
        if cancel.is_set():
            emit("log", "已取消。")
            break
        done_bytes += size
        rows.append({
            "path": str(path.relative_to(root) if root.is_dir() else path.name),
            "size": size,
            "sha256": digest.hexdigest(),
            "mtime": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(path.stat().st_mtime)),
        })

    if not rows:
        emit("log", "[失败] 没有产出任何结果")
        return False

    stamp = time.strftime("%Y%m%d-%H%M%S")
    base = out_dir / f"manifest-{stamp}"
    js = base.with_suffix(".json")
    csv_path = base.with_suffix(".csv")
    js.write_text(__import__("json").dumps({"root": str(root), "count": len(rows),
                                            "files": rows}, ensure_ascii=False, indent=1),
                  encoding="utf-8")
    with open(csv_path, "w", newline="", encoding="utf-8-sig") as fh:
        writer = csv.DictWriter(fh, fieldnames=["path", "size", "sha256", "mtime"])
        writer.writeheader()
        writer.writerows(rows)

    elapsed = time.time() - t_all
    speed = total_bytes / elapsed / 1048576 if elapsed else 0
    emit("log", f"✓ {len(rows)} 个文件 · {files.human_size(total_bytes)} · {elapsed:.1f}s · {speed:.0f} MB/s")
    emit("result", {
        "name": f"{root.name or root} · {len(rows)} 个文件",
        "meta": [
            {"text": files.human_size(total_bytes)},
            {"text": f"{elapsed:.1f}s · {speed:.0f} MB/s", "tone": "ok"},
        ],
        "links": [
            {"label": "JSON", "href": f"/api/file?path={quote(str(js))}",
             "icon": "bi-filetype-json", "download": True},
            {"label": "CSV", "href": f"/api/file?path={quote(str(csv_path))}",
             "icon": "bi-filetype-csv", "download": True},
        ],
        "body": {
            "type": "table",
            "columns": ["文件", "大小", "SHA-256"],
            "rows": [[r["path"], files.human_size(r["size"]), r["sha256"][:20] + "…"]
                     for r in rows[:15]],
        },
    })
    if len(rows) > 15:
        emit("log", f"（表格只显示前 15 条，完整清单见 CSV）")
    return True


@st.on_finish
def _after(job):
    if job.kind == "hash":
        label = {"done": "完成", "failed": "失败", "cancelled": "已取消",
                 "stopped": "已停止", "interrupted": "已中断"}.get(job.status, job.status)
        st.view.badge("last", f"上次 {label}", "ok" if job.status == "done" else "warn",
                      icon="bi-clock-history")
        intro.hide()   # 跑过一次就不用再教了


if __name__ == "__main__":
    checks.refresh()
    st.view.badge("mode", "本地", icon="bi-hdd", mono=True)
    raise SystemExit(st.run_from_cli())
