# templates/

可以直接拷到项目里的东西，三组。

| 目录 | 干什么 | 什么时候用 |
| --- | --- | --- |
| `wrap-cli/` | 把一条命令行包成工作台（一个 `app.py`，100 行） | 有一个能跑的命令，缺个入口 |
| `start.bat`、`start.sh` | 双击启动器：找解释器 → 起 app.py → 出错不闪退 | 用户会双击图标 |
| `app_settings.example.json` | 出厂配置模板：入库、脱敏、可当文档读 | 项目有自己的设置项 |

## app_settings.example.json

配置分两份存，别合成一份：

| 文件 | 谁写 | 入库 | 内容 |
| --- | --- | --- | --- |
| `app_settings.example.json` | 你 | 是 | 出厂值 + 「有哪些项」的说明书 |
| `app_settings.json` | 程序 | 否 | 用户自己的路径、端口、镜像开关 |

```python
st = kit.Studio(..., settings_file="app_settings.json",
                     settings_template="app_settings.example.json")
```

首次运行按模板生成本机配置，只搬代码 `defaults` 里认识的键——所以模板里多写、
少写、改成别的值都安全，它是文档不是 schema。`.gitignore` 里写 `/app_settings.json`
（**带前导斜杠**）：不带斜杠会连 `examples/*/app_settings.json` 一起忽略掉。

## wrap-cli/app.py

ffmpeg 抽音轨，但重点不是 ffmpeg —— 它演示的是「一条命令 + 一张参数表 = 一个工作台」：

```python
TEMPLATE = 'ffmpeg -y -hide_banner -i {src} -vn -c:a {codec} [[-b:a {bitrate}k]] {dst}'
FIELDS   = [...]          # 同一份声明 = 界面 + 校验 + 命令
spec     = cli.Spec(TEMPLATE, FIELDS)
```

换成你的工具只需改三处（文件里标了 `←`）：模板、字段表、收尾的产物卡片。
自检、进度、取消、日志都是现成的。

跑起来（在仓库里直接跑就行）：

```
python velluwork-kit/templates/wrap-cli/app.py
```

## start.bat / start.sh

任何"用户会双击图标"的 velluwork-kit 应用都该带上。

不带它们会怎样：用户双击的是一个只有 `python app.py` 的一行脚本 →
如果默认解释器缺依赖（`ModuleNotFoundError: No module named 'PIL'`），
进程不到 1 秒就退出，cmd 跟着关窗 → 用户只看到**窗口一闪而过**，
连去哪看错误都不知道。Windows 上还多一层：`python` 很可能指向
应用商店的占位程序（任何 `import` 都失败、退出码 9009），`py` 也许根本不存在。

脚本做的事：

1. `cd /d "%~dp0"`（Windows）/ `cd "$(dirname "$0")"`（sh）—— 从任何地方双击都行
2. 按 `.venv` → `python` → `py -3` 的顺序找"能通过 PROBE 的解释器"
3. 都没有就用 `uv` 建 `.venv` 并装 `requirements.txt`（首次联网）
4. 跑 `app.py`，命令行参数原样透传
5. 退出码非 0 就 `pause` / 不退出，错误留在屏幕上

要改的只有顶部三行：

```bat
set "APP=app.py"
set "REQ=requirements.txt"
set "PROBE=import sys"
```

`PROBE` 是"可用"的定义。`import sys` 已经能筛掉商店占位程序；把它换成
真正吃重的依赖更保险：`set "PROBE=import PIL, httpx"`。

`.sh` 用同名环境变量覆盖：`PROBE='import PIL' ./start.sh`。

## 为什么 .bat 全是英文

`cmd.exe` 按 OEM 代码页（简体中文机器上是 936）读 `.bat` 文件，而文件本身
如果存成 UTF-8，中文会变成乱码。要写中文就得存成 GBK + CRLF，一旦换到
非中文 Windows 上又会反过来糊掉。所以 `.bat` 里只放 ASCII，中文提示全部
交给 `app.py` 输出 —— Python 会自己处理控制台编码，怎么都不会乱。

## 别把 uv run 当启动命令

`uv run app.py` 在没有 `pyproject.toml` 的目录里会退回 uv 自己管理的 Python，
那套环境里没有你 `requirements.txt` 里的东西。`uv run --with pillow app.py`
能救一时，但每次启动都要解析一遍依赖，离线还可能失败。老老实实建 `.venv`。
