# Velluwork

**给「已经能跑、但只能敲命令」的本地小程序套一个工作台。**

一句话说清它想解决什么：你手里有个 `python xxx.py --in a --level 3`，
或者 `ffmpeg -i ...`、`llama-server -m ...`。它有本事，但每次都得翻记事本找那行命令、
改路径、盯输出、算跑完没有。它缺的不是算法，是一个**能点、能看进度、出错看得见原因**的入口。

所以这东西的形态是：启动后一个网页，左边一列纵向导航，右边是当前那一项的内容——
输入、进度、结果各占一块，任务跑起来时顶部有一条作业控制条（开始 / 停止 / 强制停止）。
它只做这一件事，算不上 Web 框架或 UI 库。

##  和 Gradio、NiceGUI 等的区别

| | Gradio / Streamlit | NiceGUI | Velluwork |
| --- | --- | --- | --- |
| 出发点 | 我有个函数，想让人点着试 | 我想用 Python 写一个网页 | 我有个能跑的命令，缺个入口 |
| 界面从哪来 | 代码里摆组件 | 代码里摆组件 | 声明面板，前端渲染 |
| 自带什么 | 组件（图表、聊天、上传） | 组件（表格、图表、路由） | 自检、装依赖、换源、下载、更新、子进程、任务中心 |
| 依赖 | 重（含前端栈、科学计算栈） | 中（fastapi、uvicorn、socketio…40+ 个包） | 零（标准库 / `node:http`） |
| 长任务 | 要自己绕 | 绑在页面会话上，刷新即断 | 天生支持：任务在服务端，页面只是观众 |
| 换语言 | 重写 | 不可能 | 照 JSON 协议再实现一个宿主，前端一行不改 |

判断标准很简单：

- **你要从零设计一套交互**（表单、对话、可视化），用 NiceGUI 或 Gradio，它们组件多、写得快。
- **你已经有一个能跑的程序**，缺的是「参数怎么填、依赖装没装、跑到哪了、产物在哪」，
  用这个。它不帮你画图，它帮你把「装环境 → 跑 → 看结果」这条链路补全。

不是要替代上面任何一个，解决的是一个很窄的问题：**让一个只能敲命令的程序，变成能点着用的工具，
而且不为此背上几十个依赖。**

## 它只是外壳

**它不改变你的程序，只给它套一层入口**——
程序还是那个 `python transcribe.py --in a.mp3`，`main()` 一行没动，只是多了 UI。

该项目也不是语法糖。这个是运行时另起一个进程、一个端口，
而且改的是**入口形态**：原来 `main()` 线性执行到底，现在变成「请求进来 → 回调被调用」。
更贴切的类比是装饰器或 shell wrapper：内容不变，结构变了。

这个区别不是修辞问题，它给出一条能验的判据：

> **剥壳测试**：把 `import velluwork` 全删掉，剩下的函数还能不能跑？
> 那些函数的签名里，还有没有 `emit` / `params` / `state` 这类只有壳才懂的东西？

`ask_model(image, prompt)` 能过，`ask_model(image, prompt, emit, cancel)` 不能——后者说明壳渗进了业务。

这条判据有现成的实现，写完宿主跑一下就到手：

```bash
python templates/peel_test.py app.py     # 列出哪些函数能剥壳，哪些已经长在壳上
```

所以这里有两条路，越往下越「贴」，剥起来越费劲：

| 写法 | 壳的厚度 | 你写什么 | 剥壳 |
| --- | --- | --- | --- |
| `cli.Spec("ffmpeg -i {src} …")` | 纯壳 | 一条命令 + 字段声明 | 不用剥，程序根本不知道壳存在 |
| `@st.job` 里调 `run_one(path)` | 半壳 | 回调 + 独立的业务函数 | 删掉回调，业务函数照跑 |
| `@st.job` 里把业务摊开写 | 寄居 | 业务和 `emit` 混在一个循环 | 剥不掉，这段逻辑只存在于壳里 |

**能选第一行就别选第二行。** 命令行的东西（转码、调用 CLI、跑脚本）用 `cli.Spec`，
程序零改动，连 `requirements.txt` 都不用加一行。只有真需要细粒度进度、中途读文件、
在循环里改策略时，才值得写 `@st.job`——而且即便这样，也把业务收进一个不接 `emit` 的函数里。

## 拆成了哪些件

把「一个本地小工具总要做的那几件事」拆成可选的组件，用哪件 import 哪件：

| 组件 | 干什么 | Python | Node |
| --- | --- | --- | --- |
| 核心 | 路径、配置、任务、八个面板、HTTP 服务、日志 | ✅ | ✅ |
| 命令行封装 | 一条命令 → 表单字段 + 校验 + argv + 进度解析 + 取消 | ✅ | ✅ |
| 镜像通道 | pypi / npm / hf / torch / github：预设、测速、自动选最快、独立开关 | ✅ | pypi / npm / github |
| 包管理器 | uv / pip / npm / pnpm 的安装参数与版本查询 | ✅ | npm / pnpm |
| 检查更新 | 索引里的最新版本、GitHub 最新提交 | ✅ | ✅ |
| 环境自检 | Python/Node、命令、包、GPU、磁盘、可写性 | ✅ | ✅ |
| 文件 | 扫描、体积/时间格式化、打开目录、逐级浏览选路径、新建/删除目录、MIME | ✅ | ✅ |
| 本地 HTTP | 可取消的 JSON 请求、重试、探活（本地模型服务用） | ✅ | ✅ |
| 多接口模型 | OpenAI / Anthropic / Gemini：请求、鉴权、解析、列模型；模型不在显存里会自动加载 | ✅ | — |
| 模型清单 | 探测 + 手填、起名写备注、选用、试跑一次 | ✅ | — |
| 子进程 | 短命令逐行进日志；常驻服务后台起停 | ✅ | ✅ |
| 终端 | 一条可编辑命令 + 输出回显，命令走任务中心 | ✅ | — |
| 可续传下载 | Range 206/200/416 + `.part` + 测速 | ✅ | — |
| 远程资源集 | Hugging Face 仓库清单与缓存导入 | ✅ | — |

前端是一份原生 HTML/CSS/JS（`web/`），**不需要构建、不装依赖、不认识业务**。
宿主只输出 JSON，前端只负责画。所以换宿主不用改前端，换前端不用改业务。

### 选目录这件事

表单里写 `{"type": "text", "pick": "folder"}`，字段右边就会出现一个「从目录里选」
按钮。弹出来的那层能做四件事：

- **填路径**——粘一个完整路径进去，回车就转到；路径不存在会明说，不会闷声跳到别处。
- **翻历史**——最近去过的目录记在浏览器里，最多 12 条，能逐条删，也能一键清空。
- **现场建目录**——选目录的时候常常要当场建一个，建完直接进里去。
- **现场删目录**——刚建的空目录顺手删掉；不空的要先确认，得输入目录名才放行。

删目录的护栏在框架这一层：**要删的目录不能包含**用户家目录及其上级、系统目录
（`Program Files` / `System` / `windir`）、当前工作目录及应用根目录、磁盘根、挂载点、
软链接。所以「家目录里的某个文件夹」能删，「家目录本身」不能删。

浏览器拿不到本机绝对路径，这是浏览器的安全边界（`File.path` 早已被移除，
`showDirectoryPicker` 只有桌面 Chromium 有且没有路径），所以只能自己画这一层。
想用系统自己的文件夹对话框，得由服务端进程发起（Windows COM、macOS `osascript`、
Linux `zenity`）——那条路留着，等确认了「一定是在电脑前用」再加。

### 设置散在好几页，怎么存

设置拆到多个导航页以后，「保存」不能只长在某一页上。框架给两层入口：

```python
st = kit.Studio(..., global_save=True)        # 顶栏一颗「保存全部设置」，任何页都能点

cfg = st.form("cfg", page="dirs", save=True,  # 每张设置表单自带一颗「保存设置」
              fields=[...])                   # 只存自己这块
```

改过设置但没存，那一页的导航项上会挂一个小红点，顶栏的保存按钮变成主色；存完清掉。
临时表单（值靠它自己的按钮提交的那种）不参与，免得顶栏一直亮着。

存完要做的事用钩子接：

```python
@st.on_save
def _after_save(changed: list[str], scope: str):
    st.paths.allow(s.get("output_dir"))    # 换了输出目录，重新放行
```

### 模型没在显存里

llama.cpp 的 router 模式（`--models-preset`）里，「有哪些模型」和「此刻哪个在显存里」
是两件事。模型没加载时，服务会把请求直接拒掉：

```json
{"error":{"code":400,"message":"model is not loaded"}}
```

这个错长得像「参数填错了」，其实只是「等一下就好」。所以 `llm.chat()` 会自己把模型
加载上再重试一次（服务根上有 `POST /models/load`），业务代码一行不用改。别的服务没
这个端点，原样放过。

配套的三件事：`llm.model_status()` 查某个模型当前是已加载还是没加载（界面拿它显示
状态）；`llm.ensure_loaded()` 手动加载并等到就绪；接口地址写到 `/v1` 就够，
`llm.chat_endpoint()` 会补上 `/chat/completions`。

---

## 三分钟接入

### Python 宿主

```python
# 需要 Python 3.10+，零第三方依赖
import sys; sys.path.insert(0, "velluwork-kit/python")
import velluwork as kit
from velluwork import envcheck, files

st = kit.Studio(name="文件指纹", subtitle="目录 → 清单", icon="bi-fingerprint")

checks = st.checks()
checks.add("python", "Python", envcheck.check_python)
st.progress("progress", overall_label="总进度", current_label="当前文件")
st.results("results", title="产物")

st.form("input", "输入", fields=[
    {"type": "text", "key": "path", "label": "目录", "pick": "folder", "value": str(st.paths.input)},
], submit={"id": "go", "label": "开始", "kind": "job", "icon": "bi-play-fill"})

@st.job("go", title="处理")
def _go(emit, cancel, params):
    emit("log", f"处理 {params['path']}")
    for i in range(10):
        if cancel.is_set():
            return False
        emit("progress", {"overall": (i + 1) / 10, "overall_text": f"{i + 1}/10"})
    emit("result", {"name": "完成", "meta": [{"text": "10 项", "tone": "ok"}]})
    return True

checks.refresh()
raise SystemExit(st.run_from_cli())
```

```
python app.py                 # 打开 http://127.0.0.1:8090
python app.py --port 8091 --no-browser
```

### 已经支持命令调用？

上面那个例子是「从零写业务」。如果你只是想把一条现成的命令包起来，
`cli` 把拼命令、转义、进度、退出码、取消都收走了：

```python
from velluwork import cli

spec = cli.Spec(
    'ffmpeg -y -i {src} -vn -c:a {codec} [[-b:a {bitrate}k]] [[?mono -ac 1]] {dst}',
    fields=[
        {"key": "src", "label": "源文件", "type": "file"},
        {"key": "codec", "label": "编码", "type": "select",
         "options": [{"value": "aac", "label": "AAC"}, {"value": "libmp3lame", "label": "MP3"}]},
        {"key": "bitrate", "label": "码率", "type": "number", "value": 192, "optional": True},
        {"key": "mono", "label": "单声道", "type": "bool"},
        {"key": "dst", "label": "输出"},
    ])

st.progress("progress")            # 日志框长在进度面板里
st.form("input", "输入", col="left", fields=spec.fields,
        submit={"id": "go", "label": "开始", "kind": "job"})

def pct(line):                     # 逗号没解析出来就返回 None，别推一个空进度
    p = cli.parse_percent(line)
    return {"overall": p} if p is not None else None

@st.job("go")
def go(emit, cancel, params):
    return spec.run(params, emit, cancel, procs=st.proc, on_line=pct)
```

同一份 `fields` 既画界面、又做必填校验、又填命令，改字段不用改两处。
`[[...]]` 里的占位符没填就整块消失；`[[?mono -ac 1]]` 是布尔开关。
`templates/wrap-cli/app.py` 是这个例子的完整可跑版（含产物卡片和自检）。

### 想让人看见命令本身？加一个终端

表单适合「用户不该关心参数长什么样」的场景。但也有另一类：用户需要**看见那条命令**，
改一改再跑，或者顺手敲个 `pip list` 查环境。这时候要的不是表单，是终端。

```python
con = st.console(prompt="proj>", cwd=ROOT)   # 一个应用一个终端
con.set_command("ffmpeg -i a.wav -c:a aac b.m4a")   # 表单改了就更新这条命令
```

什么都不用接：默认执行器就是「拆词 → 子进程 → 逐行回显 → 退出码」。
命令也走任务中心，所以跑长命令时和别的任务互斥、能取消、能强停。

输出走独立游标（和日志一个道理）：`pip install` 刷几千行，页面不会重发整棵面板树；
全局日志里只留一行 `$ pip install …` 和错误摘要，不清空也不淹没。

要拦截命令自己解析，给它一个 runner：

```python
@con.on_run
def _(command, emit, cancel):
    name, *args = command.split()
    if name != "train":
        emit("console", {"text": f"不认识的命令：{name}", "tone": "err"})
        return False
    return do_train(args, emit, cancel)
```

### Node 宿主

```js
// 需要 Node 18+，零依赖（只用 node:http / node:fs）
import { Studio, checkNode, humanSize } from "./velluwork-kit/node/src/index.js";

const st = new Studio({ name: "文件指纹", subtitle: "目录 → 清单", icon: "bi-fingerprint" });

const checks = st.checks({ title: "环境自检" });
checks.add("node", "Node.js", checkNode);
await checks.refresh();          // 首帧之前跑一次，否则面板是空的

st.progress("progress");
st.results("results", { title: "产物" });
st.form("input", {
  col: "main", title: "输入",
  fields: [{ type: "text", key: "path", label: "目录", pick: "folder", value: st.paths.input }],
  submit: { id: "go", label: "开始", kind: "job" },
});

st.job("go", "处理", async (emit, cancel, params) => {
  emit("log", `处理 ${params.path}`);
  for (let i = 0; i < 10; i += 1) {
    if (cancel.isSet()) return false;
    emit("progress", { overall: (i + 1) / 10, overall_text: `${i + 1}/10` });
  }
  emit("result", { name: "完成", meta: [{ text: "10 项", tone: "ok" }] });
  return true;
});

await st.runFromCli();
```

```
node app.js                   # 打开 http://127.0.0.1:8090
node app.js --port 8093 --no-browser
```

两个示例都能直接跑，且是**同一个工具、同一套界面**：

```
python velluwork-kit/examples/python-hash/app.py     # 端口 8091
node   velluwork-kit/examples/node-hash/app.js       # 端口 8093
```

---

## 断线了会告诉你

浏览器每 0.3–1.2 秒问一次「有没有新东西」。问不到的时候（服务崩了、正在重启），
页面顶部会出现一条横幅：**与服务断开 · 正在重连 · 已断开 N 秒**；有任务在跑时补一句
「任务仍在服务端继续跑」，免得以为要重来。恢复后变成绿色「已重新连接」，两秒后自己缩回去。

重连成功时会**强制全量拉一次状态**。服务重启后版本号可能对不上（旧页面手里是 20，
新服务才跑到 8），靠增量判断会一直以为「没变化」，所以这个时机必须全量对齐。

启动阶段是另一回事：那时页面还没画出来，居中显示「本地服务未响应，正在重试…」。

---

## 目录

```
velluwork-kit/
├── README.md                  ← 你在这里
├── web/                       前端（宿主无关，改这里等于给所有项目换皮）
│   ├── index.html  studio.css  studio.js
│   └── vendor/bootstrap-icons/    图标本地化，离线可用，不用 emoji
├── python/velluwork/         Python 宿主 SDK（标准库）
├── node/src/                  Node 宿主 SDK（node:http / node:fs）
├── examples/
│   ├── python-hash/app.py     示例：目录 SHA-256 清单
│   └── node-hash/app.js       同一工具的 Node 版
├── templates/
│   ├── wrap-cli/app.py        把一条命令行包成工作台（ffmpeg 抽音轨，改三处就能用）
│   ├── app_settings.example.json  出厂配置模板：入库、可当文档读；本机配置是它的副本
│   ├── start.bat              双击启动：找解释器 → 起 app.py → 出错不闪退
│   ├── start.sh               同上，sh 版
│   └── README.md              为什么要这一层，以及 .bat 为什么全是英文
├── docs/
│   ├── 协议.md                六个端点 + 八种面板的字段表（接前端必读）
│   ├── 设计说明.md            为什么长这样、边界在哪、原项目踩过的坑
│   ├── 迁移指南.md            旧界面 → Velluwork 模块对照
│   └── agent/                给 AI Agent 的接入说明
│       ├── README.md          接入流程 + 四个硬约束 + 验收清单
│       ├── 组件清单.md        每个 API 的签名与最小片段
│       └── 配方.md            二十三个常见需求的成品代码
└── skill/SKILL.md             Skill 定义：clone 仓库后复制整个目录到 ~/.workbuddy/skills/velluwork-kit/ 即生效
```

---

## 目录约定

工作目录 `root` 按这个顺序判定：显式传入 → 环境变量 `VELLUWORK_HOME` → 从当前目录向上找
`pyproject.toml` / `package.json` / `.git` → 当前目录。

所以把 `velluwork-kit` 拖进任意项目就能跑，不需要配置。目录一律在 `root` 下：

```
root/
├── app_settings.json    本机配置（默认值即类型规则，越界自动夹回）——被 .gitignore 忽略
├── .state/job.json      任务快照，程序重开时知道上次没跑完
├── .cache/partial/      没下完的分片，与成品分开
├── input/               上传落盘
├── output/              产物（也是 /api/file 允许的边界）
├── logs/                日志文件
└── models/              远程资源（如果用了 assets）
```

### 配置分两份

| 文件 | 谁写 | 进版本库 | 内容 |
| --- | --- | --- | --- |
| `app_settings.example.json` | 你（项目作者） | 是 | 出厂值，已脱敏，可以当文档读 |
| `app_settings.json` | 程序（首次运行按模板生成，之后跟着界面走） | **否** | 用户自己的路径、端口、镜像选择 |

分开的理由很实际：合成一份的话，要么把 `D:\Users\某人\...` 提交上去，要么干脆
整个忽略掉、新用户打开全是代码里的默认值。接起来只要一句话：

```python
st = kit.Studio(..., settings_file="app_settings.json",
                     settings_template="app_settings.example.json")
```

首次运行会把模板里**已知的键**写进本机配置；模板多出来的键不认（schema 永远以
代码里的 `defaults` 为准），所以在模板里写注释、删两行、改成别的值都安全。
`.gitignore` 里对应写 `/app_settings.json`（**带前导斜杠**，只忽略根目录那份）——
写成 `app_settings.json` 会连 `examples/*/app_settings.json` 一起忽略，示例就没了。

`/api/file` 和上传都限制在 `root` 之内，越界直接 403。这是故意的：这个服务只监听
`127.0.0.1`，但它仍然不该变成一个「任意读本机文件」的接口。

---

## CLI

两侧参数一致：

| 参数 | 说明 |
| --- | --- |
| `--host` | 默认 `127.0.0.1`。不要随手改成 `0.0.0.0`，见 `docs/设计说明.md` |
| `--port` | 默认 `8090`，被占用会自动 +1 重试（最多 30 次） |
| `--no-browser` | 启动后不打开浏览器 |
| `-v, --verbose` | 终端输出调试日志 |
| `--web` | 指定前端目录（默认自动查找 `web/`，可被 `VELLUWORK_WEB` 覆盖） |

端口**只在一个文件里**：`Studio(settings_file=...)` 指向的那个 JSON。宿主自己的配置文件里
不要再放一份——两处不同步时，改错地方既不报错也不生效，只能靠猜。老项目升级时用
`settings.seed_from("旧配置.json", keys=["host", "port"])` 抄一次，之后单文件为准。

注意端口被占会自动往后找，所以「配置里写 8080」和「浏览器里是 8083」可以同时成立。
换端口等于换 origin，`localStorage` 里存的折叠状态会重置。

---

## 镜像

五个通道，**各管一段网络，各有一个开关**：`pypi` / `npm` / `hf` / `torch` / `github`。
不绑就不存在——不占配置键、不写环境变量、界面上也不出现：

```python
st.mirrors.bind_all({"hf": "hf_endpoint", "pypi": "py_index", "github": "gh_proxy"})
...
fields=[..., *st.mirrors.fields(["hf", "pypi"], {"hf": "hf_endpoint"})]
```

每个字段自带预设下拉、自定义输入、测速、自动选最快，外加一个「启用」开关。关掉是
「暂时不用它」，不是删掉——地址和选择都留着，勾回来立刻生效，期间实际走官方源。

这几个是踩出来的：

| 现象 | 真正的原因 |
| --- | --- |
| 关了开关，环境里还有 `HF_ENDPOINT` | 只「不写」不够。用户 shell 里可能早 export 了，所以关掉时是**显式删除** |
| 换了 pip 源，模型下载没变化 | 本来就互不相干。三条网络路径，三个通道，别指望一个总开关 |
| 老配置升级后镜像失效 | 开关没存过时按「地址是否等于官方」推断，非官方即视为启用 |
| GitHub 反代对 `git clone` 无效 | 多数代理只转 raw / release，不转 git 协议。测速会分开报「可代理 git」和「通但只转文件」 |

**不做自动回退**，这是刻意的。回退是静默的：开了镜像却悄悄走官方，日志里看不出来，
排查只能靠猜；下载到 80% 再回退，整个文件重下，白花流量；torch 从 CUDA 源回退到官方，
会装成 CPU 版，静默降级。要「换一个快的」有「自动选最快」，那是显式的、留痕的。

地址填坏（比如 `ftp://xxx`）会自动退回官方并在日志里写一行 warning。这是**兜底**不是回退策略：
坏地址留在环境里会让所有子进程一起坏，退回官方至少还能跑。

镜像地址实际上有两种形态，填错就是「配了不生效」的最常见原因。所以通道自带 `mode`，
`map()` 按形态变换，不用宿主自己判断：

| 形态 | 长什么样 | 谁用 | 怎么映射 |
| --- | --- | --- | --- |
| `prefix` | `https://gh-proxy.org/https://github.com/x/y.zip` | GitHub 反代 | 原链接前面拼接前缀 |
| `origin` | `https://hf-mirror.com/api/models/gpt2` | HF 镜像 | 只换官方域名，路径和查询串原样保留 |
| `base`（默认） | `https://mirrors.aliyun.com/pypi/simple/pip/` | pypi / torch | 子路径也会变（阿里云把 `/simple` 搬到 `/pypi/simple`），只能 `url(rest)` 拼 |

```python
st.mirrors.map("https://huggingface.co/api/models/gpt2", "hf")
# → https://hf-mirror.com/api/models/gpt2

st.mirrors.map("https://github.com/x/y.zip")            # github 通道，默认参数
# → https://gh-proxy.org/https://github.com/x/y.zip

st.mirrors.url("pypi", "pip/")
# → https://mirrors.aliyun.com/pypi/simple/pip/
```

`map()` 对 `base` 型原样返回——不是偷懒，是这类镜像没法从完整 URL 反推：调用方手上
本来就有相对路径，用 `url(rest)` 比反推可靠。

GitHub 还有一个给 git 用的方法：

```python
args = st.mirrors.git_args()   # ['-c', 'url.https://gh-proxy.org/.insteadOf=https://github.com/']
```

只作用于**这一次** git 调用，不动用户的全局配置。注意多数反代只转 raw / release，
不转 git 协议，测速会分别报「可代理 git」和「通但只转文件」。

`Mirrors(store=...)` 可以换存储：宿主有自己的配置文件时，传一个带
`get / set / ensure / save / data` 的薄适配器，镜像地址和开关就跟其他业务设置睡在同一个文件里，
业务代码读自己的 dict 就行。

---

## 选它之前先问一句

如果答案是「我要从零设计一套交互」，那 Gradio / Streamlit / NiceGUI 都更快，组件多、
文档多，别绕这一圈。这里给的是壳，不是画布。

如果答案是「我这个东西已经能跑了，就差个入口」，继续往下看：

| 问题 | 这里怎么答 |
| --- | --- |
| 用户机器上缺依赖怎么办 | `envcheck` 自检 + 一条 `action` 挂在缺口上，点一下就装；装完自动重检 |
| 装东西慢 / 连不上 | `mirrors` 测速选最快、`pkg` 适配 uv/pip/npm/pnpm |
| 模型权重几百兆 | `download` 断点续传 + 进度；`assets` 管整仓清单 |
| 跑起来要几分钟 | 任务中心：软取消（保住已完成的）+ 强停（秒级）；关页面照样跑 |
| 用户不知道跑到哪了 | 双进度 + 统计格 + 日志；进度从子进程输出里解析 |
| 产物在哪 | `results` 卡片 + 下载链接 + 打开目录 |

四层结构、为什么不用 NiceGUI、哪些东西刻意没做，都在 `docs/设计说明.md`。

---

## 文档

- 想接一个项目 → 本文件 + `docs/agent/README.md`，逐个组件看 `docs/agent/组件清单.md`
- 想改界面 → `docs/协议.md`
- 想改架构 → `docs/设计说明.md`
- 已有手写界面想换过来 → `docs/迁移指南.md`
- 让 Agent 来干 → `skill/SKILL.md`

---

## 引用与致谢

这个项目站在别人的肩上，列一下来源：

- [Bootstrap Icons](https://icons.getbootstrap.com/) — 界面图标用的是它，本地打包了一份，离线也能显示。
- [NiceGUI](https://nicegui.io/) — 设计时的对照对象，技术取舍写在 `docs/设计说明.md`。
- [Gradio](https://www.gradio.app/) 和 [Streamlit](https://streamlit.io/) — 交互形态的参照，开头那张对比表就是跟它们比的。

这些项目各自遵守自己的许可，这里只用了它们的思路或公开资源，没有把代码并进来。

---

## 免责声明

这是一个非正式的、实验性的个人项目。作者在工作之余写着玩，没有经过完整的测试与审查，
接口和行为都可能变动。请当成玩具或参考，不要当作生产依赖。

本项目按「现状」提供，不附带任何明示或默示的担保，包括但不限于对特定用途的适用性、
准确性与完整性的保证。作者及维护者不对使用本项目所产生的任何直接或间接损失承担责任，
包括但不限于数据丢失、任务失败或第三方服务不可用造成的损失。

使用者应自行评估本项目是否适合自身场景，并自行承担使用风险。特别提示：

- 本项目可能调用外部服务、镜像源或第三方依赖，其可用性、内容与安全由各自提供方负责，
  不在本项目的控制范围内；
- 中断或异常退出可能留下未完成的状态，重要数据请自行备份；
- 本项目为个人维护的开源工具，不提供任何服务等级保证或技术支持义务。
