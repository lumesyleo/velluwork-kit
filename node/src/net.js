// 调本地 HTTP 服务：POST JSON（可取消 + 重试）、探活。与 Python 侧 net.py 同语义。
// 本地模型服务都是「OpenAI 兼容 + 127.0.0.1 + 可能很慢」的组合，取消和重试每次都要重写一遍。

export class Aborted extends Error {
  constructor(message = "已取消") {
    super(message);
    this.name = "Aborted";
  }
}

export class HttpError extends Error {
  constructor(message, status = null, body = "") {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.body = body;
  }
}

const sleep = (ms, cancel) => new Promise((resolve, reject) => {
  const started = Date.now();
  const tick = () => {
    if (cancel && cancel.isSet && cancel.isSet()) return reject(new Aborted());
    if (Date.now() - started >= ms) return resolve();
    setTimeout(tick, Math.min(100, ms - (Date.now() - started)));
  };
  tick();
});

/* 把三路取消（外部 signal、CancelToken、超时）并成一个 AbortController。 */
function controllerFor({ signal, cancel, timeout }) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new HttpError("请求超时", null)), timeout);
  const onAbort = () => ctl.abort(signal.reason);
  if (signal) {
    if (signal.aborted) ctl.abort(signal.reason);
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  const iv = cancel && cancel.isSet
    ? setInterval(() => { if (cancel.isSet()) ctl.abort(new Aborted()); }, 150)
    : null;
  return {
    ctl,
    cleanup() {
      clearTimeout(timer);
      if (iv) clearInterval(iv);
      if (signal) signal.removeEventListener("abort", onAbort);
    },
  };
}

export async function postJson({
  url, payload, timeout = 60000, retries = 3, signal = null, cancel = null, onRetry = null,
  headers = null,
}) {
  const body = JSON.stringify(payload ?? {});
  const attempts = Math.max(1, Number(retries) || 1);
  let last = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (cancel && cancel.isSet && cancel.isSet()) throw new Aborted();
    const { ctl, cleanup } = controllerFor({ signal, cancel, timeout });
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", ...(headers || {}) },
        body,
        signal: ctl.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const err = new HttpError(`HTTP ${res.status}：${text.slice(0, 300) || res.statusText}`, res.status, text);
        if (res.status >= 400 && res.status < 500) throw err;  // 参数错，重试没意义
        last = err;
      } else {
        try {
          return JSON.parse(text);
        } catch {
          throw new HttpError(`响应不是 JSON：${text.slice(0, 200)}`);
        }
      }
    } catch (err) {
      const reason = ctl.signal.aborted ? ctl.signal.reason : null;
      if (reason instanceof Aborted) throw reason;
      if (err instanceof Aborted) throw err;
      last = err instanceof HttpError ? err
        : reason instanceof HttpError ? reason
          : new HttpError(err?.message || String(err));
    } finally {
      cleanup();
    }
    if (attempt < attempts) {
      if (onRetry) { try { onRetry(attempt, last); } catch { /* 回调失败无所谓 */ } }
      await sleep(Math.min(8000, 1500 * attempt), cancel);
    }
  }
  throw last || new HttpError("请求失败");
}

/* 从 /v1/chat/completions 退到 /v1，用来拼 /models 探活。 */
export function baseUrl(url) {
  const clean = String(url || "").trim().replace(/\/+$/, "");
  for (const tail of ["/chat/completions", "/completions"]) {
    if (clean.endsWith(tail)) return clean.slice(0, -tail.length);
  }
  return clean;
}

export async function getJson(url, timeout = 5000, headers = null) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: headers || {} });
    return await res.json();
  } catch {
    return null;
  }
}

/* 探活：4xx 也算「通」——服务在跑，只是路径不对。 */
export async function probe(url, timeout = 3000, headers = null) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: headers || {} });
    return { ok: true, detail: `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, detail: `${err?.name || "Error"}：${err?.message || err}` };
  }
}
