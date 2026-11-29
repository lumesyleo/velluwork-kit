# 给 Agent 的接入说明

你在给一个**没有界面**的项目（Python 或 Node）加一个本地工作台。这份文档告诉你怎么接、
接到什么程度算对。

配套阅读：

- `docs/agent/组件清单.md` —— 每个 API 的签名与最小片段（写代码时查这个）
- `docs/agent/配方.md` —— 常见需求的成品代码块（复制改）
- `docs/协议.md` —— 只有要改前端时才需要

---

## 一、先判断：要不要用

用，如果满足**全部**：

- 项目是一个本地命令行工具，用户在自己机器上跑
- 有耗时操作（几秒以上），需要「开始 / 看进度 / 取消」
- 有一组设置项（路径、源、参数）
- 希望用户不用记命令行参数

不要用，如果：

- 是 Web 服务（它自己就该有前端）
- 是一次性脚本（`input()` 够了）
- 要给别人远程访问（它只监听 `127.0.0.1`，没有用户系统）

---

## 二、四个硬约束（违反了会出问题）

1. **不要在任务里碰面板对象。** 任务只 `emit`。理由：任务可能在页面关掉之后还在跑。
2. **不要在探针里 `import` 重库。** `import torch` / `import tensorflow` 要 2–15 秒。
   用 `check_package()`（读元数据）。
3. **一个进程一个 `Studio`。** 不要写模块级单例。
4. **动作要快。** `st.action` 超过 200ms 就该改成任务。前端会转着按钮等它返回。

---

## 三、接入流程

按顺序做，每一步都能跑起来看：

### 步骤 1：复制骨架

把 `velluwork-kit/web/`、`velluwork-kit/python/velluwork/`（或 `velluwork-kit/node/src/`）
放进项目，或作为 submodule / 依赖路径引用。

```python
import sys; sys.path.insert(0, "路径/velluwork-kit/python")
import velluwork as kit
```

```js
import { Studio } from "路径/velluwork-kit/node/src/index.js";
```

### 步骤 2：最小可运行

```python
st = kit.Studio(name="项目名", subtitle="一句话说明", icon="bi-box-seam")
st.progress()            # 没它就没有日志框
st.results()
if __name__ == "__main__":
    raise SystemExit(st.run_from_cli())
```

跑到这一步就该看到页面（空的任务区 + 一条日志框）。**先确认这个，再往下走。**

### 步骤 3：环境自检

只加**真的会阻塞用户**的检查。三项够了，别凑数：

```python
checks = st.checks()
checks.add("python", "Python", envcheck.check_python)
checks.add("out", "输出目录可写", lambda: envcheck.check_writable(st.paths.output))
checks.add("disk", "磁盘空间", lambda: envcheck.check_disk(st.paths.root, 2))
checks.refresh()
```

### 步骤 4：设置

从项目现有的配置项搬。**默认值即文档**：

```python
st.settings.ensure("chunk_mb", 4)
st.form("settings", "运行设置", col="left", fields=[
    st.mirrors.field("pypi", "pkg_source", "包源"),        # 只有真的装包才加
    {"type": "number", "key": "chunk_mb", "label": "块大小（MB）",
     "value": st.settings.get("chunk_mb"), "min": 1, "max": 64},
], submit={"id": "save", "label": "保存设置", "kind": "act", "style": "outline"})

st.action("save", lambda p: (st.settings.absorb(p), st.settings.save(),
                             {"toast": {"text": "已保存", "tone": "ok"}})[-1])
```

### 步骤 5：输入 + 任务

把原来 `argparse` 拿的参数搬到表单，把 `main()` 的主体搬进 `@st.job`：

```python
st.form("input", "输入", col="main", fields=[
    {"type": "text", "key": "path", "label": "目录", "pick": "folder",
     "value": str(st.paths.input)},
], submit={"id": "go", "label": "开始", "kind": "job", "icon": "bi-play-fill"},
   buttons=[
    {"id": "cancel", "control": "cancel", "label": "取消", "style": "danger"},
    {"id": "stop", "control": "hard", "label": "强制停止", "style": "warn"},
])

@st.job("go", title="处理")
def _go(emit, cancel, params):
    items = collect(params["path"])
    for i, item in enumerate(items, 1):
        if cancel.is_set():
            return False
        emit("progress", {"overall": i / len(items), "overall_text": f"{i}/{len(items)}",
                          "current": 0, "current_text": str(item)})
        emit("log", f"[{i}/{len(items)}] {item}")
        handle(item)
    emit("result", {"name": f"{len(items)} 项完成", "meta": [{"text": "ok", "tone": "ok"}]})
    return True
```

任务里**必须**有两个检查点：循环开头一个、耗时子步骤之间一个（如果子步骤很长）。

#### 如果原程序本来就是一条命令

不用把 `main()` 拆开重写。`cli.Spec` 直接接住它，字段表同时当界面和校验：

```python
from velluwork import cli

spec = cli.Spec('ffmpeg -y -i {src} -vn -c:a {codec} [[-b:a {bitrate}k]] {dst}',
                fields=[{"type": "file", "key": "src", "label": "源文件"}, ...])
st.form("input", "输入", col="main", fields=spec.fields,
        submit={"id": "go", "label": "开始", "kind": "job"})

def pct(line):
    p = cli.parse_percent(line)
    return {"overall": p} if p is not None else None     # 没解析出来就别推

@st.job("go", title="转码")
def _go(emit, cancel, params):
    return spec.run(dict(params, dst=str(dst)), emit, cancel, procs=st.proc, on_line=pct)
```

进度从子进程输出里解析、退出码判断、取消杀进程树，都在 `spec.run` 里。
细节见 `组件清单.md` §11，成品见 `templates/wrap-cli/app.py`。

### 步骤 6：收尾

```python
@st.on_finish
def _after(job):
    if job.kind == "go":
        checks.refresh()        # 任务可能改变了环境
        st.view.badge("last", "上次 完成" if job.status == "done" else "上次 失败",
                      "ok" if job.status == "done" else "warn", icon="bi-clock-history")
```

---

## 四、验收清单

跑一遍，逐条对：

- [ ] `python app.py --no-browser` 能起，页面能开
- [ ] 页面上的面板顺序与 `col` 符合预期（`left` 在左栏，`main` 在主区）
- [ ] 自检有结果（不是「尚未检测」）
- [ ] 改设置 → 保存 → 刷新页面，值还在
- [ ] 不点保存直接跑任务，任务用的是界面上的值（`absorb` 生效）
- [ ] 任务跑起来时「开始」按钮禁用，「取消/强制停止」可用
- [ ] 日志在滚，且在底部自动跟随（不是每次跳回顶部）
- [ ] 取消后状态是「已取消」，不是「失败」
- [ ] 关掉页面，任务继续跑；重开页面能接上进度
- [ ] 结果卡片能下载（点 JSON/CSV 有文件）
- [ ] `Ctrl+C` 退出不吐 traceback，不留孤儿进程
- [ ] 换端口不冲突（`--port 8091`）
- [ ] Node 版跑同一个工具，界面一模一样（如果两侧都要）

---

## 五、常见错误与对应症状

| 症状 | 原因 | 修法 |
| --- | --- | --- |
| 页面全空，控制台 404 | 找不到 `web/` | 把 `web/` 放到项目里，或 `--web 路径`，或设 `VELLUWORK_WEB` |
| `找不到前端资源 web/` | 同上 | 同上 |
| 面板出现了但一直是「尚未检测」 | 忘了 `refresh()` | 首帧之前调一次（Node 要 `await`） |
| 任务点了没反应 | `submit.kind` 不是 `"job"` | 加 `"kind": "job"` |
| 日志每次刷新跳回顶部 | 面板被整块重建 | 只可能发生在 `progress` 面板：检查是不是给它塞了会变的结构字段（`title`/`note`/`labels`） |
| 输入框里打一半的字没了 | 面板签名每轮都在变 | 不要每轮改 `title`/`note`/`fields` 的结构，只改 `value` |
| 取消后显示「失败」 | 任务返回了 `False` | 已经处理：取消优先于返回值。若仍出现，确认任务真的检查了 `cancel` |
| 任务里改面板没生效 | 任务里 `set()` 了但页面没拿到 | 任务里只 `emit`；面板要在任务外部改 |
| 两个进程抢同一个端口 | Windows 上 `SO_REUSEADDR` | 框架已处理；自己起服务时注意 |
| 中文乱码 | Windows 终端 GBK | 日志写文件用 UTF-8；终端输出不要依赖编码 |

---

## 六、什么时候该停手

这套东西的边界在「一个本地工具」：

- 需要多用户、登录、权限 → 不该用它
- 需要远程访问 → 套反向代理加认证，不要改 `host`
- 需要复杂交互（拖动、实时编辑）→ 用 `html` 面板自绘，或者别用它
- 需要移动端 → 别用它，布局是桌面两栏
