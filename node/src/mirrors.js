// 镜像通道：只带 Node 项目用得上的三个。
//
// 这里刻意比 Python 侧少（少了 hf / torch）——「基础功能不必过于复杂」。
// 通道是一张数据表，要用哪个就在 CHANNELS 里加一项，不用改界面和协议。
const UA = "velluwork-kit/probe";

async function get(url, timeout = 6000, method = "GET") {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(url, { method, signal: ctl.signal, headers: { "user-agent": UA } });
    const text = method === "HEAD" ? "" : (await res.text()).slice(0, 65536);
    return { status: res.status, text };
  } finally {
    clearTimeout(timer);
  }
}

function normBase(raw, forbid = []) {
  let text = String(raw || "").trim().replace(/^["']|["']$/g, "");
  if (!text) return [null, "地址不能为空"];
  if (/\s/.test(text)) return [null, "地址里不能有空格"];
  if (!text.includes("://")) text = `https://${text}`;
  let u;
  try { u = new URL(text); } catch { return [null, "地址格式不对"]; }
  if (!["http:", "https:"].includes(u.protocol)) return [null, `只支持 http/https，当前是 ${u.protocol}`];
  let p = u.pathname.replace(/\/+$/, "");
  for (const suffix of forbid) {
    if (p.endsWith(suffix)) return [null, `只填到域名（或反代前缀）即可，不要带 ${suffix}`];
  }
  return [`${u.protocol}//${u.host}${p}`, ""];
}

function normPypi(raw) {
  const [url, err] = normBase(raw, ["/packages"]);
  if (err) return [null, err];
  const u = new URL(url);
  let p = u.pathname;
  if (!p || p === "/") p = "/simple";
  else if (!p.endsWith("/simple") && !p.endsWith("+simple")) p = `${p}/simple`;
  return [`${u.protocol}//${u.host}${p}`, ""];
}

function normTorch(raw) {
  const [url, err] = normBase(raw, ["/torch"]);
  if (err) return [null, err];
  const u = new URL(url);
  const segs = u.pathname.split("/").filter(Boolean);
  if (segs.length && ["cu130", "cu128", "cu126", "cpu"].includes(segs.at(-1).toLowerCase())) segs.pop();
  return [`${u.protocol}//${u.host}/${segs.join("/")}`.replace(/\/$/, ""), ""];
}

function normPrefix(raw) {
  const t = String(raw || "").trim();
  if (!t) return ["", ""];            // 空 = 直连，不是错误
  if (!t.includes("://")) return [null, "反代地址要带 http(s)://，例如 https://gh-proxy.org/"];
  return [t.endsWith("/") ? t : `${t}/`, ""];
}

const probePypi = async (base, timeout = 6000) => {
  const target = `${base.replace(/\/$/, "")}/pip/`;
  const t0 = performance.now();
  try {
    const { status, text } = await get(target, timeout);
    const ms = performance.now() - t0;
    if (status >= 400) return { ok: false, latency: ms, detail: `HTTP ${status}` };
    const low = text.toLowerCase();
    if (!low.includes("pip-") && !low.includes("<a ")) {
      return { ok: false, latency: ms, detail: "返回内容不像 simple 索引" };
    }
    return { ok: true, latency: ms, detail: target };
  } catch (err) {
    return { ok: false, latency: null, detail: err.message };
  }
};

const probeNpm = async (base, timeout = 6000) => {
  const root = base.replace(/\/$/, "");
  let last = "";
  for (const p of ["/-/ping", "/lodash"]) {
    const t0 = performance.now();
    try {
      const { status } = await get(`${root}${p}`, timeout);
      const ms = performance.now() - t0;
      if (status < 400) return { ok: true, latency: ms, detail: `${root}${p}` };
      last = `HTTP ${status}`;
    } catch (err) { last = err.message; }
  }
  return { ok: false, latency: null, detail: last || "无响应" };
};

const probeGithub = (slug = "git/git") => async (base, timeout = 6000) => {
  const prefix = String(base || "").trim();
  const target = `${prefix}https://github.com/${slug}/info/refs?service=git-upload-pack`;
  const t0 = performance.now();
  try {
    const { status } = await get(target, timeout);
    const ms = performance.now() - t0;
    if (status === 200) return { ok: true, latency: ms, detail: `可代理 git 协议（${prefix || "直连"}）` };
    return { ok: status < 500, latency: ms, detail: `通，但返回 ${status}：可能只转 raw/release` };
  } catch (err) {
    return { ok: false, latency: null, detail: err.message };
  }
};

export const CHANNELS = {
  pypi: {
    key: "pypi", label: "Python 包源", default: "https://pypi.org/simple",
    presets: [
      ["官方 PyPI", "https://pypi.org/simple"],
      ["清华 TUNA", "https://pypi.tuna.tsinghua.edu.cn/simple"],
      ["阿里云", "https://mirrors.aliyun.com/pypi/simple"],
      ["中科大 USTC", "https://mirrors.ustc.edu.cn/pypi/simple"],
      ["腾讯云", "https://mirrors.cloud.tencent.com/pypi/simple"],
      ["华为云", "https://repo.huaweicloud.com/repository/pypi/simple"],
    ],
    normalize: normPypi, probe: probePypi,
    env: (url) => ({ PIP_INDEX_URL: url }),
    hint: "只填域名也行，程序自动补 /simple。",
  },
  npm: {
    key: "npm", label: "npm 源", default: "https://registry.npmjs.org",
    presets: [
      ["官方 registry", "https://registry.npmjs.org"],
      ["npmmirror", "https://registry.npmmirror.com"],
      ["腾讯云", "https://mirrors.cloud.tencent.com/npm"],
      ["华为云", "https://repo.huaweicloud.com/repository/npm"],
    ],
    normalize: (raw) => normBase(raw, ["/api", "/resolve"]), probe: probeNpm,
    env: (url) => ({ npm_config_registry: url, NPM_CONFIG_REGISTRY: url }),
    hint: "作用于 npm / pnpm 的安装与版本查询。",
  },
  github: {
    key: "github", label: "GitHub 反代", default: "",
    presets: [["直连", ""], ["gh-proxy.org", "https://gh-proxy.org/"], ["ghfast.top", "https://ghfast.top/"]],
    normalize: normPrefix,
    probe: probeGithub(),
    env: (prefix) => ({ VELLUWORK_GITHUB_PROXY: prefix || null }),
    mode: "prefix",   // 原链接前拼接：https://gh-proxy.org/ + https://github.com/...
    hint: "只影响本程序发起的下载与 git 调用，不改全局配置。多数代理只转 raw/release，不转 git 协议。",
    switch_label: "启用反代",
  },
};

export class Mirrors {
  constructor(studio, channels = CHANNELS) {
    this.studio = studio;
    this.channels = channels;
    this.bound = {};
    for (const ch of Object.values(channels)) {
      studio.action(`mirror:${ch.key}:probe`, (params) => this.probe(ch.key, params));
      studio.action(`mirror:${ch.key}:auto`, () => this.auto(ch.key));
    }
  }

  // 谁 bind 了，谁才生效。没绑的通道不写环境变量、不占配置键——按需取用。
  bind(key, settingKey, enabled = null) {
    const ch = this.channels[key];
    this.bound[key] = settingKey;
    this.studio.settings.ensure(settingKey, ch.default);
    const onKey = `${settingKey}_on`;
    if (!(onKey in this.studio.settings.data)) {
      this.studio.settings.ensure(onKey, enabled === null ? this.infer(key, settingKey) : !!enabled);
    }
    return this;
  }

  bindAll(mapping) {
    for (const [key, settingKey] of Object.entries(mapping)) this.bind(key, settingKey);
    return this;
  }

  switchKey(key) {
    const settingKey = this.bound[key];
    return settingKey ? `${settingKey}_on` : `${key}_on`;
  }

  // 开关没存过时的默认值：填了非官方地址就算启用。给老配置用的，别让镜像静默失效。
  infer(key, settingKey) {
    const raw = this.studio.settings.get(settingKey);
    const ch = this.channels[key];
    if (!String(raw || "").trim()) return false;
    const [url, err] = ch.normalize(raw);
    return !err && url !== ch.default;
  }

  enabled(key) {
    const settingKey = this.bound[key];
    if (!settingKey) return false;
    const onKey = `${settingKey}_on`;
    if (onKey in this.studio.settings.data) return !!this.studio.settings.get(onKey);
    return this.infer(key, settingKey);
  }

  setEnabled(key, on, save = true) {
    if (!this.bound[key]) return false;
    this.studio.settings.set({ [this.switchKey(key)]: !!on });
    if (save) {
      this.studio.settings.save();
      this.studio.applyEnv();
    }
    return true;
  }

  // 界面上填的地址，不管开关。表单回显用这个——否则关了开关地址就「消失」了。
  rawValue(key) {
    const settingKey = this.bound[key];
    const raw = settingKey ? this.studio.settings.get(settingKey) : null;
    return raw || this.channels[key].default;
  }

  // 实际生效的地址。开关关着就是官方源。
  value(key) {
    return this.enabled(key) ? this.rawValue(key) : this.channels[key].default;
  }

  url(key, rest = "") {
    const base = this.value(key).replace(/\/$/, "");
    const tail = String(rest).replace(/^\//, "");
    return tail ? `${base}/${tail}` : base;
  }

  active() {
    return Object.fromEntries(Object.keys(this.bound).filter((k) => this.enabled(k)).map((k) => [k, this.value(k)]));
  }

  // ---- 完整 URL 映射 ----
  // 镜像有两种形态：prefix（原链接前拼接）和 origin（取代官方域名，path 保留）。
  // base 型（pypi 这类，子路径也会变）不在这里处理，用 url(key, rest) 拼。
  mapUrl(mirrorBase, ch, target) {
    if (!mirrorBase || !/^https?:\/\//.test(target)) return target;
    if (ch.mode === "prefix") {
      const head = `${mirrorBase.replace(/\/$/, "")}/`;
      return target.startsWith(head) ? target : head + target;
    }
    if (ch.mode === "origin") {
      const src = new URL(target);
      const mirror = new URL(mirrorBase);
      const official = ch.default ? new URL(ch.default).host : "";
      // 已经是别的域名就不再套一层（用户可能粘了个反代后的链接）
      if (src.host && official && src.host !== official) return target;
      const sub = mirror.pathname.replace(/^\/+|\/+$/g, "");
      mirror.pathname = sub ? `/${sub}${src.pathname}` : src.pathname;
      mirror.search = src.search;
      mirror.hash = "";
      return mirror.toString();
    }
    return target;
  }

  map(target, key = "github") {
    if (!this.enabled(key)) return target;
    return this.mapUrl(this.value(key), this.channels[key], target);
  }

  // map() 的旧名，留着不破坏已经这么写的宿主
  rewrite(target, key = "github") {
    return this.map(target, key);
  }

  // 给**单次** git 调用挂 insteadOf，不碰全局配置：spawn("git", [...mirrors.gitArgs(), "clone", url])
  gitArgs(key = "github") {
    const prefix = this.enabled(key) ? this.value(key) : "";
    if (!prefix) return [];
    return ["-c", `url.${prefix.replace(/\/$/, "")}/.insteadOf=https://github.com/`];
  }

  applyEnv() {
    for (const [chKey, settingKey] of Object.entries(this.bound)) {
      const ch = this.channels[chKey];
      const on = this.enabled(chKey);
      const raw = on ? this.studio.settings.get(settingKey) : ch.default;
      let [url, err] = ch.normalize(raw);
      if (err || url === null) {
        // 地址填坏了就退回官方，别把坏地址塞进环境让所有子进程一起坏
        [url] = ch.normalize(ch.default);
        if (url === null) continue;
      }
      for (const [k, v] of Object.entries(ch.env(url) || {})) {
        // null = 删掉。开关关掉时必须删，只「不写」拦不住用户 shell 里已有的值。
        if (v === null || v === undefined) delete process.env[k];
        else process.env[k] = String(v);
      }
    }
  }

  // 开关和字段一起下发，前端不用认识通道有哪些。
  field(channelKey, settingKey, label = null, over = {}) {
    const ch = this.channels[channelKey];
    if (this.bound[channelKey] !== settingKey) this.bind(channelKey, settingKey);
    const raw = this.rawValue(channelKey);
    let preview = "";
    if (ch.preview && raw) preview = ch.preview(raw);
    return {
      type: "mirror",
      key: settingKey,
      label: label || ch.label,
      value: raw,
      presets: ch.presets.map(([l, v]) => ({ label: l, value: v })),
      custom_label: "自定义…",
      hint: ch.hint || "",
      placeholder: ch.placeholder || ch.default || "https://…",
      preview: preview ? `将使用：${preview}` : "",
      probe_action: `mirror:${channelKey}:probe`,
      auto_action: `mirror:${channelKey}:auto`,
      switch_key: this.switchKey(channelKey),
      switch_label: ch.switch_label || "启用镜像",
      enabled: this.enabled(channelKey),
      off_text: ch.default ? `未启用，直接用官方源：${ch.default}` : "未启用，直接连官方",
      ...over,
    };
  }

  // 只生成你列的那些通道；没列的不会被 bind，也就不会写进环境变量。
  fields(channels, keys = {}, over = {}) {
    return channels.map((ch) => this.field(ch, keys[ch] || `${ch}_source`, null, over));
  }

  async probe(key, params) {
    const ch = this.channels[key];
    const [url, err] = ch.normalize(params?.value);
    if (err || !url) return { error: err || "地址为空" };
    const res = await ch.probe(url, 6000);
    if (res.ok) {
      return { note: `✓ ${Math.round(res.latency)} ms`, note_tone: "ok", note_detail: res.detail };
    }
    return { note: "✗ 不可用", note_tone: "bad", note_detail: res.detail };
  }

  async auto(key) {
    const ch = this.channels[key];
    const results = await Promise.all(ch.presets.map(async ([label, value]) => {
      try {
        const res = await ch.probe(value, 5000);
        return res.ok && res.latency !== null ? { label, value, ms: res.latency } : null;
      } catch { return null; }
    }));
    const hits = results.filter(Boolean).sort((a, b) => a.ms - b.ms);
    if (!hits.length) return { error: "预设源都不可用，可能需要代理或换自定义地址" };
    const best = hits[0];
    const settingKey = this.bound[key];
    if (settingKey) {
      this.studio.settings.set({ [settingKey]: best.value });
      this.setEnabled(key, true);   // 内部会 save + applyEnv
    }
    return { value: best.value, switch_key: this.switchKey(key), enabled: true,
             note: `✓ ${best.label} · ${Math.round(best.ms)} ms`,
             toast: { text: `已选 ${best.label}（${Math.round(best.ms)} ms），并已启用`, tone: "ok" } };
  }
}
