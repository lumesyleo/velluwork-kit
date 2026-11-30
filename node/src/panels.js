// 面板：与 Python 侧一一对应的七种块
export class Panel {
  constructor(studio, id, opts = {}) {
    this.studio = studio;
    this.id = id;
    this.type = "html";
    this.title = opts.title || "";
    this.col = opts.col || "main";
    this.note = opts.note || "";
    this.hint = opts.hint || "";
    this.visible = opts.visible !== false;
    // 所属导航项：空 = 第一页；"*" = 横跨所有页（横幅）
    this.page = opts.page || "";
    this.data = {};
    // 字段值推送计数器（同 Python 侧）：value 不进指纹，宿主改值要显式声明一次
    this.apply = 0;
    // 折叠（同 Python 侧）：collapsed 只是「本地没记忆时的默认值」
    this.collapse = false;
    this.collapsed = false;
    this.summary = "";
  }

  bump() { this.studio.view.bump(); }

  collapsible(collapsed = false, summary = "") {
    this.collapse = true;
    this.collapsed = !!collapsed;
    this.summary = summary;
    this.bump();
    return this;
  }

  set(kw) {
    Object.assign(this.data, kw);
    this.bump();
  }

  build() {
    if (!this.visible) return null;
    const d = { id: this.id, type: this.type, col: this.col };
    if (this.title) d.title = this.title;
    if (this.note) d.note = this.note;
    if (this.hint) d.hint = this.hint;
    if (this.page) d.page = this.page;
    const out = { ...d, ...this.data };
    if (this.apply) out.apply = this.apply;
    if (this.collapse) {
      out.collapse = true;
      out.collapsed = this.collapsed;
      if (this.summary) out.summary = this.summary;
    }
    return out;
  }
}

export class HtmlPanel extends Panel {
  constructor(studio, id, html = "", opts = {}) {
    super(studio, id, opts);
    this.type = "html";
    this.data = { html, card: opts.card !== false };
  }
  setHtml(html) { this.set({ html }); }
}

export class NoticePanel extends Panel {
  constructor(studio, id, opts = {}) {
    super(studio, id, { visible: false, col: "full-top", ...opts });
    this.type = "notice";
    this.data = {
      title: opts.title || "", text: opts.text || "", tone: opts.tone || "accent",
      icon: opts.icon || "bi-info-circle", actions: opts.actions || [],
    };
  }
  show(title, text = "", tone = null, actions = null) {
    this.visible = true;
    this.data.title = title;
    this.data.text = text;
    if (tone) this.data.tone = tone;
    if (actions) this.data.actions = actions;
    this.bump();
  }
  hide() {
    if (this.visible) { this.visible = false; this.bump(); }
  }
}

export class FormPanel extends Panel {
  constructor(studio, id, opts = {}) {
    super(studio, id, opts);
    this.type = "form";
    this.data = { fields: opts.fields || [] };
    if (opts.submit) this.data.submit = opts.submit;
    if (opts.buttons) this.data.buttons = opts.buttons;
  }
  setFields(fields) { this.set({ fields }); }
  setValues(kw) {
    for (const f of this.data.fields || []) {
      if (Object.prototype.hasOwnProperty.call(kw, f.key)) f.value = kw[f.key];
    }
    this.apply += 1;
    this.bump();
  }
  setButtons(buttons) { this.set({ buttons }); }
}

export class ListPanel extends Panel {
  constructor(studio, id, opts = {}) {
    super(studio, id, opts);
    this.type = "list";
    this.data = { items: opts.items || [], empty: opts.empty || "暂无内容" };
    if (opts.actions) this.data.actions = opts.actions;
  }
  setItems(items, note = null) {
    if (note !== null) this.note = note;
    this.set({ items });
  }
}

export class ChecksPanel extends ListPanel {
  constructor(studio, id, opts = {}) {
    super(studio, id, { empty: "尚未检测", ...opts });
    this.type = "checks";
  }
}

export class ResultsPanel extends Panel {
  constructor(studio, id, opts = {}) {
    super(studio, id, opts);
    this.type = "results";
    this.data = { items: [], empty: opts.empty || "尚无结果" };
    this.max = 60;
  }
  add(item) {
    const items = [...this.data.items, item].slice(-this.max);
    this.set({ items });
  }
  clear() { this.set({ items: [] }); }
  get count() { return this.data.items.length; }
}

export class ProgressPanel extends Panel {
  constructor(studio, id, opts = {}) {
    super(studio, id, opts);
    this.type = "progress";
    this.overallLabel = opts.overallLabel || "总进度";
    this.currentLabel = opts.currentLabel || "当前任务";
  }
  build() {
    const d = super.build();
    if (!d) return null;
    const j = this.studio.jobs.display();
    return {
      ...d,
      status: j.label || "就绪",
      attach: j.attach || "",
      overall: j.overall || 0,
      overall_text: j.overall_text || "",
      current: j.current || 0,
      current_text: j.current_text || "",
      overall_label: this.overallLabel,
      current_label: this.currentLabel,
      stats: j.stats || [],
    };
  }
}
