"""模板：把一条命令行包成工作台。

这个例子用 ffmpeg 抽音轨，因为它是最典型的「有本事但没界面」的工具。
换成你的命令行工具，只要改三处（都标了 `←`）：

    1. TEMPLATE   命令行模板
    2. FIELDS     参数表（同一份声明 = 界面 + 校验 + 命令拼装）
    3. job 里的收尾（产物卡片）

用法：
    把 velluwork/ 和 web/ 从框架拷到本文件旁边，然后
        python app.py
    或者在仓库里直接跑
        python velluwork-kit/templates/wrap-cli/app.py

依赖：无（标准库）。要真能转码得有 ffmpeg 在 PATH 里，没有的话
自检会标黄，界面照常打开——「缺东西」应该是看得见的提示，不是打不开的页面。
"""

from __future__ import annotations

import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))                            # velluwork/ 拷到旁边时
sys.path.insert(0, str(HERE.parents[1] / "python"))       # 在框架仓库里直接跑时

import velluwork as kit
from velluwork import cli, envcheck, files, proc

# ------------------------------------------------------------------ 1. 命令模板 ←
# `{名字}` 从表单取值；`[[...]]` 里的占位符没填时整块消失；
# `[[?开关 ...]]` 是布尔参数，勾上才出现。
# 一个占位符只替换一个 argv 元素，别往一个 `{x}` 里塞两个参数
TEMPLATE = (
    'ffmpeg -y -hide_banner -i {src} -vn -c:a {codec} [[-b:a {bitrate}k]] '
    '[[?mono -ac 1]] [[?overwrite -nostdin]] -progress pipe:1 {dst}'
)

FIELDS = [   # ←
    {"type": "file", "key": "src", "label": "源文件", "pick": "file",
     "placeholder": r"D:\media\a.mp4"},
    {"type": "select", "key": "codec", "label": "编码",
     "options": [{"value": "aac", "label": "AAC（m4a）"},
                 {"value": "libmp3lame", "label": "MP3"},
                 {"value": "flac", "label": "FLAC（无损）"}],
     "value": "aac"},
    {"type": "number", "key": "bitrate", "label": "码率 kbps", "value": 192,
     "min": 64, "max": 512, "step": 32, "optional": True},
    {"type": "bool", "key": "mono", "label": "混成单声道", "value": False},
    {"type": "bool", "key": "overwrite", "label": "覆盖同名文件", "value": False},
]

EXT = {"aac": "m4a", "libmp3lame": "mp3", "flac": "flac"}

st = kit.Studio(
    name="抽音轨",
    subtitle="ffmpeg 包一层 · 选文件点开始",
    icon="bi-music-note-beamed",
    version=kit.__version__,
    settings={"port": 8095},
)

# ------------------------------------------------------------------ 环境自检
checks = st.checks()
checks.add("python", "Python", envcheck.check_python)
checks.add("ffmpeg", "ffmpeg", lambda: envcheck.check_command(
    "ffmpeg", hint="安装后把 bin 目录加进 PATH"))
checks.add("ffprobe", "ffprobe", lambda: envcheck.check_command("ffprobe"))
checks.add("output", "输出目录可写", lambda: envcheck.check_writable(st.paths.output))

checks.collapsible(collapsed=True)

# ------------------------------------------------------------------ 面板
st.form("input", "输入", col="left", fields=FIELDS,
        submit={"id": "go", "label": "开始", "kind": "job", "icon": "bi-play-fill"},
        buttons=[{"id": "ctl:cancel", "label": "取消", "control": "cancel", "style": "ghost"}])

# 日志框长在进度面板里，不需要单独声明
st.progress("progress", overall_label="总进度", current_label="当前文件")
results = st.results("results", title="产物")

# ------------------------------------------------------------------ 业务
spec = cli.Spec(TEMPLATE, FIELDS)


def duration_of(path: str) -> float | None:
    """总时长，用来把 `out_time_us` 换算成百分比。拿不到就返回 None。"""
    out = proc.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                    "-of", "default=nw=1:nk=1", str(path)], timeout=10)
    try:
        return float((out or "").strip())
    except ValueError:
        return None


@st.job("go", title="抽音轨")
def job_go(emit, cancel, params):
    src = Path(str(params.get("src") or ""))
    if not src.exists():
        raise ValueError(f"文件不存在：{src}")

    codec = params.get("codec") or "aac"
    dst = st.paths.output / f"{src.stem}.{EXT.get(codec, 'm4a')}"
    total = duration_of(src)
    emit("log", f"总时长 {total:.1f}s" if total else "总时长未知，进度按不确定显示")

    # 表单字段 + 算出来的输出路径，就是命令的参数表
    fields = dict(params, dst=str(dst))

    def on_line(line: str):
        # ffmpeg 的 -progress 把进度写成 `out_time_us=1234567` 这种键值行
        if not total or not line.startswith("out_time_us="):
            return None
        try:
            done = float(line.split("=", 1)[1]) / 1_000_000
        except ValueError:
            return None
        return {"overall": min(1.0, done / total),
                "overall_text": f"{done:.1f}s / {total:.1f}s"}

    # 这些行只喂进度条，不写进日志；不滤的话一秒十几行键值把有用的输出顶没了
    def skip(line: str) -> bool:
        return line.startswith(("out_time_us=", "out_time_ms=", "out_time=", "bitrate=",
                                "total_size=", "dup_frames=", "drop_frames=", "speed=",
                                "progress=", "frame=", "fps=", "q=", "size="))

    ok = spec.run(fields, emit, cancel, procs=st.proc, on_line=on_line, skip=skip)
    if not ok:
        return False

    size = files.human_size(dst.stat().st_size) if dst.exists() else "?"
    emit("log", f"✓ {dst.name} · {size}")
    # ------------------------------------------------------------------ 3. 收尾 ←
    emit("result", {
        "name": dst.name,
        "meta": [{"text": size, "tone": "ok"}, {"text": codec, "tone": ""}],
        "body": {"type": "text", "text": str(dst)},
        "links": [{"href": st.file_url(dst), "label": "下载", "icon": "bi-download",
                   "download": True}],
    })
    return True


@st.on_finish
def _refresh():
    checks.refresh()


checks.refresh()
raise SystemExit(st.run_from_cli())
