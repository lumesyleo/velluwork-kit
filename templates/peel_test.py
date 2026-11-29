"""剥壳测试：哪些函数离开 velluwork 就废了。

    python peel_test.py app.py

判据两条：
  1. 签名里收了 emit / params / state 这类壳专有参数
  2. 函数体里直接用到了壳的符号（st、net、files、emit…）

`cancel`（threading.Event）不在判据里——能取消是程序自己的本事，不是壳给的。
`@st.job` / `@st.action` 注册的回调单独列出，它们本来就该接壳。

除非宿主把 Studio 实例叫成别的名字，第 18、19 行不用改。
"""
import ast
import sys
from pathlib import Path

SHELL_PARAMS = {"emit", "params", "state", "view"}
SHELL_SYMBOLS = {"st", "kit", "velluwork", "emit", "checks", "results", "ledger", "jobs"}


def module_level_funcs(tree):
    return [n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]


def arg_names(fn):
    a = fn.args
    names = [x.arg for x in a.posonlyargs + a.args + a.kwonlyargs]
    names += [x.arg for x in (a.vararg, a.kwarg) if x]
    return names


def used_names(fn):
    """函数体里用到的全局名。局部赋值/参数/循环变量里重名的要排除——
    比如 `st = p.stat()` 会让 st 看起来像框架符号。"""
    local = set(arg_names(fn))
    for node in ast.walk(fn):
        if isinstance(node, ast.Assign):
            for t in node.targets:
                for n in ast.walk(t):
                    if isinstance(n, ast.Name):
                        local.add(n.id)
        elif isinstance(node, (ast.For, ast.comprehension)):
            for n in ast.walk(node.target):
                if isinstance(n, ast.Name):
                    local.add(n.id)
        elif isinstance(node, (ast.With, ast.AsyncWith)):
            for item in node.items:
                if item.optional_vars is not None:
                    for n in ast.walk(item.optional_vars):
                        if isinstance(n, ast.Name):
                            local.add(n.id)
    out = set()
    for node in ast.walk(fn):
        if isinstance(node, ast.Name):
            out.add(node.id)
        elif isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
            out.add(node.value.id)
    return out - local


def is_job(fn):
    for d in fn.decorator_list:
        if isinstance(d, ast.Attribute) and d.attr in ("job", "action", "on_finish"):
            return d.attr
        if isinstance(d, ast.Call) and isinstance(d.func, ast.Attribute) and d.func.attr == "job":
            return "job"
    return None


def registered_actions(tree):
    """st.action("id", fn) 这种平铺注册，函数身上没有装饰器。"""
    out = {}
    for node in ast.walk(tree):
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                and node.func.attr == "action" and len(node.args) >= 2):
            arg = node.args[1]
            if isinstance(arg, ast.Name):
                out[arg.id] = "action"
    return out


def main(path):
    tree = ast.parse(Path(path).read_text(encoding="utf-8"))
    actions = registered_actions(tree)
    clean, dirty, jobs = [], [], []

    for fn in module_level_funcs(tree):
        role = is_job(fn) or actions.get(fn.name)
        bad_params = sorted(set(arg_names(fn)) & SHELL_PARAMS)
        bad_syms = sorted(used_names(fn) & SHELL_SYMBOLS)
        rec = (fn.name, fn.lineno, bad_params, bad_syms)

        if role in ("job", "action", "on_finish"):
            jobs.append((role, *rec))
        elif not bad_params and not bad_syms:
            clean.append(rec)
        else:
            dirty.append(rec)

    total = len(clean) + len(dirty) + len(jobs)
    print(f"{path}  顶层函数 {total} 个\n")

    print(f"  干净，能剥壳跑 ({len(clean)})")
    for n, ln, _, _ in clean:
        print(f"    L{ln:<4} {n}")

    print(f"\n  壳已渗进签名/函数体 ({len(dirty)})")
    for n, ln, bp, bs in dirty:
        why = []
        if bp:
            why.append("参数 " + ", ".join(bp))
        if bs:
            why.append("用到 " + ", ".join(bs))
        print(f"    L{ln:<4} {n:<22} ← {' / '.join(why)}")

    print(f"\n  壳的回调 ({len(jobs)})  —— 这些本来就该接壳")
    for role, n, ln, bp, _ in jobs:
        print(f"    L{ln:<4} @st.{role:<12} {n}")

    print(f"\n  剥壳率 {len(clean)}/{len(clean) + len(dirty)} "
          f"(回调不计入分母，它们本来就是壳的一部分)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1] if len(sys.argv) > 1 else "app.py"))
