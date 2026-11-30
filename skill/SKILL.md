---
name: velluwork-kit
description: 给没有界面的本地工具（Python / Node.js 命令行项目）加一个本地网页工作台。当用户想把 `python xxx.py` / `node xxx.js` / `ffmpeg ...` 变成「点几下就能用」、要给脚本加进度条与取消按钮、要做带环境自检和镜像切换的设置页、或者要把一个带 NiceGUI/Gradio 界面的项目换成零依赖方案时使用。关键词：加界面、套界面、包一层命令行、本地 GUI、工作台、Velluwork、velluwork、NiceGUI 迁移。
metadata:
  version: "0.6.1"
  date: "2026-11-29"
---

# Velluwork

一套**协议驱动的本地工作台**：宿主（Python 或 Node）把「界面现在长什么样」输出成 JSON，
`web/` 里那份原生 HTML/CSS/JS 负责画。八种面板（`checks / list / form / progress /
results / notice / html / console`）覆盖了本地工具的全部结构。零第三方依赖。

## 先找代码

**这个项目不发布包，用法是 clone 仓库，把需要的目录拷进宿主项目。**
所以代码位置不固定，动手前先用 `Glob` 搜 `**/velluwork-kit/web/studio.js` 定位仓库根，
记为 `<repo>`。已安装 Skill 的副本在 `~/.workbuddy/skills/velluwork-kit`，
但它只是这份文档的副本，完整代码（examples / templates / web / docs）在 clone 的仓库里。

| 想知道 | 读哪个 |
| --- | --- |
| 怎么接、接完怎么验 | `<repo>/docs/agent/README.md` |
| 每个 API 的签名 | `<repo>/docs/agent/组件清单.md` |
| 常见需求的成品代码 | `<repo>/docs/agent/配方.md`（23 条，含跨面板按钮、统计格、拉起本地服务、调本地模型、双击启动、折叠侧栏、命令行封装） |
| 端点与面板字段 | `<repo>/docs/协议.md` |
| 为什么这么设计 | `<repo>/docs/设计说明.md` |
| 完整可跑的例子 | `<repo>/examples/python-hash/app.py`、`<repo>/examples/node-hash/app.js` |
| 把一条命令包成工作台 | `<repo>/templates/wrap-cli/app.py`（ffmpeg 抽音轨，改三处就能用） |
| 给用户双击的启动脚本 | `<repo>/templates/start.bat`、`<repo>/templates/start.sh` |

**动手前先读 `<repo>/docs/agent/README.md`**，里面讲了硬约束和验收清单。
**安装方式**：把 `<repo>/python/velluwork/`（或 `<repo>/node/src/`）和 `<repo>/web/` 
拷进宿主项目，与 `app.py` 同级；不要改这两处拷贝里的内容，改了下次同步会丢。

## 什么时候用

满足全部才用：

- 本地命令行工具，用户在自己机器上跑
- 有耗时操作（几秒以上），需要「开始 / 看进度 / 取消」
- 有一组设置项（路径、源、参数）
- 希望用户不用记命令行参数

如果程序本身就是一条命令（`ffmpeg -i …`、`llama-server -m …`、一个只认参数的脚本），
用 `cli.Spec` 声明「模板 + 字段」，别手写 job 里的拼参数和转义。

写 job 时守一条：**业务函数不收 `emit`**。把逻辑收进 `run_one(p) -> 结果`，`emit` 只在
回调里用。判据是删掉 `import velluwork` 后那个函数还跑得动。这条挡住的是「壳长进业务里，
以后想脱离框架复用或者单测就撕不开」。

不要用：Web 服务、一次性脚本、要远程访问（它只监听 `127.0.0.1`，没有用户系统）、
移动端。

## 怎么用：五步

### 1. 引入

Python（3.10+，零依赖）：

```python
import sys; sys.path.insert(0, "路径/velluwork-kit/python")
import velluwork as kit
from velluwork import envcheck, files
```

Node（18+，只用 `node:http` / `node:fs`）：

```js
import { Studio, checkNode } from "路径/velluwork-kit/node/src/index.js";
```

前端目录 `web/` 必须能被找到：包内 / 项目里 / `--web` / 环境变量 `VELLUWORK_WEB`。

### 2. 骨架

```python
st = kit.Studio(name="项目名", subtitle="一句话", icon="bi-box-seam")
st.progress()      # 没它就没有日志框
st.results()
if __name__ == "__main__":
    raise SystemExit(st.run_from_cli())
```

先跑通这个，再往下加东西。

### 3. 自检 + 设置

```python
checks = st.checks()
checks.add("python", "Python", envcheck.check_python)
checks.add("out", "输出目录可写", lambda: envcheck.check_writable(st.paths.output))
checks.refresh()

st.settings.ensure("chunk_mb", 4)
st.form("settings", "运行设置", col="left", fields=[
    st.mirrors.field("pypi", "pkg_source", "包源"),
    {"type": "number", "key": "chunk_mb", "label": "块大小（MB）",
     "value": st.settings.get("chunk_mb"), "min": 1, "max": 64},
], submit={"id": "save", "label": "保存", "kind": "act", "style": "outline"})
```

### 4. 输入 + 任务

```python
st.form("input", "输入", col="main", fields=[
    {"type": "text", "key": "path", "label": "目录", "pick": "folder",
     "value": str(st.paths.input)},
    {"type": "file", "key": "upload", "target": "path", "label": "或者直接传"},
], submit={"id": "go", "label": "开始", "kind": "job", "icon": "bi-play-fill"},
   buttons=[{"id": "cancel", "control": "cancel", "label": "取消", "style": "danger"},
            {"id": "stop", "control": "hard", "label": "强制停止", "style": "warn"}])

@st.job("go", title="处理")
def _go(emit, cancel, params):
    items = gather(params)
    for i, item in enumerate(items, 1):
        if cancel.is_set():
            return False
        emit("log", f"[{i}/{len(items)}] {item}")
        emit("progress", {"overall": i / len(items), "overall_text": f"{i}/{len(items)}"})
        handle(item)
    emit("result", {"name": f"{len(items)} 项完成",
                    "meta": [{"text": "ok", "tone": "ok"}]})
    return True

@st.on_finish
def _after(job):
    if job.kind == "go":
        checks.refresh()
```

### 5. 验收

按 `docs/agent/README.md` 第四节逐条过。至少确认：

- 页面能开，面板位置对
- 自检有结果（不是「尚未检测」）
- 改设置不点保存直接跑任务，任务用的是界面上的值
- 任务跑时「开始」禁用、「取消/强制停止」可用
- 日志在滚且自动跟随（不跳回顶部）
- 取消后状态是「已取消」不是「失败」
- 关掉页面任务继续跑，重开接上进度
- 结果卡片能下载

### 6. 终端（可选）

如果这个项目本身就是「一条命令驱动底层工具」（mpv / ffmpeg / 某个 CLI），除了表单，
再给一个终端——它让用户能看见、能改、能手敲：

```python
con = st.console(prompt="proj>", cwd=ROOT)   # 一个应用一个
con.set_command("ffmpeg -i a.wav -c:a aac b.m4a")   # 表单变了就更新这条命令
```

默认执行器是「拆词 → 子进程 → 逐行回显 → 退出码」，不用写任何代码。
输出走独立游标，不淹日志；命令走任务中心，所以和别的任务互斥、能取消。
要自己解析命令就用 `@con.on_run`（签名 `(command, emit, cancel) -> bool`）。

不要给纯 Python 库调用的项目硬塞终端（比如“调模型转写”），那是 `progress` + 日志的活。

## 七条硬约束

1. **任务里不要碰面板对象**，只 `emit`。任务可能在页面关掉之后还在跑。
2. **探针里不要 `import` 重库**（torch/tensorflow 要 2–15 秒），用 `check_package()` 读元数据。
3. **一个进程一个 `Studio`**，不写模块级单例。
4. **动作要快**（> 200ms 做成任务），前端在转按钮等它返回。
5. **镜像开关关掉时要删环境变量**，不是「不写」。用户 shell 里可能早就 export 了
   `HF_ENDPOINT` / `PIP_INDEX_URL`，不删就等于开关没关。`Channel.env()` 返回 `None` 即删除。
6. **镜像地址有两种形态，别自己拼**：`prefix`（原链接前拼接，github）、`origin`（换官方域名，
   hf）、`base`（目录基址，pypi/torch）。用 `st.mirrors.map(url, ch)` 或 `st.mirrors.url(ch, rest)`；
   `base` 型的子路径也会变，从完整 URL 反推必然错。
7. **配置分两份存，别合成一份**。出厂值写 `app_settings.example.json`（入库、脱敏、当文档读），
   本机配置 `app_settings.json` 由首次运行按模板生成、写进 `.gitignore`。构造时传
   `settings_template="app_settings.example.json"`（Node 是 `configTemplate`）。`.gitignore`
   里必须写 `/app_settings.json`（**带前导斜杠**）——不带斜杠会连 `examples/*/app_settings.json`
   一起忽略，示例目录的配置就悄悄没了。模板只搬 `defaults` 里认识的键，写多了也不会崩。

## 三个容易漏的能力

接项目前先确认用不用得上，不然容易自己造一遍：

| 需求 | 用什么 |
| --- | --- |
| 配置拆成几块放侧栏，「开始」只有一个按钮 | 按钮/`submit` 写 `"from": ["cfg","model","prompt"]` 跨面板取值 |
| 总数/成功/失败/用时这类读数 | `emit("progress", {..., "stats": [{label, value, tone}]})`，别另开面板 |
| 起一个一直跑着的服务（模型、dev server） | `st.proc.spawn(cmd, sink=st.view.log_line)`，**不要**用任务 |
| 调本机模型接口，要能取消 | `net.post_json(url, payload, cancel=cancel, retries=n)` |
| 按 OpenAI / Anthropic / Gemini 格式调模型 | `llm.chat()` / `llm.models()`，payload 和鉴权头按格式生成 |
| 模型列表要探测 + 手填、选择、试跑 | `models.Catalog` + `list` 面板的 `actions` 多按钮；`models.probe()` 试跑 |
| 模型要调顺序、存多套方案 | `Catalog.move()/sort()` + `save_scheme()/load_scheme()`；方案名不能重复 |
| 宿主改表单里的值（套用预设/恢复默认） | `panel.set_values(**kw)`，前端才会回填 |
| 让用户挑本机目录/文件 | 字段写 `"pick": "folder"` / `"file"`，前端自带弹层逐级浏览，走框架内置 `browse_path` |
| 产物写到项目外，结果要能下载 | `st.paths.allow(output_dir)` |
| 从旧版 `config.json` 接手 | `st.settings.seed_from("config.json")` |
| 左栏比一屏还长，要滚三屏 | `panel.collapsible(collapsed=True, summary="…")` 收掉低频面板 |
| 把一条现成的命令包成任务 | `cli.Spec(模板, fields=…)` + `spec.run(params, emit, cancel, procs=st.proc, on_line=…)`；进度用 `cli.parse_percent` / `parse_ratio` |
| 要切 pip / hf / npm / github 源，还要能测速 | `st.mirrors.bind_all({...})` + `*st.mirrors.fields([...])`；每个源自带「启用」开关，没绑的通道不出现 |
| 宿主有自己的配置文件，不想多一个 studio.json | `Studio(mirror_store=薄适配器)`，只要 get/set/ensure/save/data |

## 常见坑

| 症状 | 修法 |
| --- | --- |
| 页面全空 / 404 | `web/` 没找到：放到项目里，或 `--web 路径` |
| 面板一直「尚未检测」 | 忘了 `refresh()`（Node 要 `await`） |
| 点了没反应 | `submit.kind` 不是 `"job"` |
| 日志跳回顶部 | `progress` 面板的 `title/note/labels/stats 标签` 每轮在变 |
| 输入的字符被冲掉 | 面板签名每轮在变：只改 `value`，别改结构字段 |
| 改了 `value` 界面不动 | 用 `panel.set_values()`，光改 `data` 里的字段值前端不会回填 |
| 侧栏填了值，主区按钮拿不到 | 给 `submit`/按钮加 `"from": [...]` |
| 本地服务一起就永远「运行中」 | 用了 `proc.stream`（跑完才返回），常驻服务要用 `proc.spawn` |
| 取消后请求还在后台跑 | 直接用 `net.post_json(..., cancel=cancel)`，它会在取消时关掉连接 |
| `<script>` 不执行 | `html` 面板用 `innerHTML`，只能放静态 HTML/SVG |
| 左栏太长，滚动把主区进度一起带走 | `.rail` 太高的老问题：用 `collapsible()` 收掉低频面板，再给 `.rail` 加 `position:sticky + max-height:100vh + overflow-y:auto` |
| 中文乱码 | Windows 终端 GBK；日志写文件用 UTF-8；`.bat` 里别写中文（cmd 按 936 读） |
| 双击 `.bat` 窗口一闪而过 | 里面只有 `python xxx.py`：换个缺依赖的解释器就 1 秒退出，cmd 跟着关窗。用 `templates/start.bat`，它会挑能 `import` 的解释器并 `pause` |

## 不要做的事

- 不要把 `host` 改成 `0.0.0.0`（它能读 `root` 下任意文件、起任意子进程）
- 不要在 `on_finish` 里做资源清理（强停时线程可能还卡在 C 扩展里）
- 不要为了加界面引入第三方依赖——这套的全部价值就在「零依赖」
