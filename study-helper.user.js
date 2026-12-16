// ==UserScript==
// @name         学习助手 Study Helper
// @namespace    https://github.com/lemonade294/study-helper
// @version      1.0.0
// @description  识别网页题目，提供引导式提示、解题思路与解析，支持核对答案、整理错题。定位为学习辅助工具，不自动填写或提交答案。
// @author       you
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  /* ============================================================
   * 0. 工具函数
   * ============================================================ */

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  function uid(prefix) {
    return (prefix || 'q') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function visibleText(el) {
    if (!el) return '';
    const clone = el.cloneNode(true);
    $$('script,style,noscript', clone).forEach(n => n.remove());
    return (clone.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function normalize(s) {
    return String(s || '').replace(/\s+/g, '').replace(/[，,。.;；:：、（）()]/g, '');
  }

  // 判断一个文本节点是否"像题干"：够长，且不含选项关键字
  function looksLikeStem(text, optionTexts) {
    if (!text || text.length < 8) return false;
    const t = text;
    // 排除选项文本本身
    for (const opt of optionTexts) {
      if (opt && opt.length > 1 && t.includes(opt)) return false;
    }
    return true;
  }

  /* ============================================================
   * 1. 存储层（兼容 GM 与 localStorage）
   * ============================================================ */

  const store = {
    get(key, def) {
      try {
        if (typeof GM_getValue === 'function') {
          const v = GM_getValue(key);
          return v === undefined || v === null ? def : v;
        }
      } catch (e) { /* ignore */ }
      try {
        const v = localStorage.getItem('sh:' + key);
        return v === null ? def : JSON.parse(v);
      } catch (e) {
        return def;
      }
    },
    set(key, val) {
      try {
        if (typeof GM_setValue === 'function') { GM_setValue(key, val); return; }
      } catch (e) { /* ignore */ }
      try { localStorage.setItem('sh:' + key, JSON.stringify(val)); } catch (e) { /* ignore */ }
    }
  };

  /* ============================================================
   * 2. 配置
   * ============================================================ */

  const DEFAULT_CFG = {
    baseURL: 'https://api.deepseek.com/v1', // OpenAI 兼容接口
    apiKey: '',
    model: 'deepseek-chat',
    autoUnlock: false // 是否跳过"我先试过"直接展示解析（默认关闭，保证先思考）
  };

  function loadCfg() {
    const c = store.get('cfg', {});
    return Object.assign({}, DEFAULT_CFG, c);
  }
  function saveCfg(c) { store.set('cfg', c); }

  /* ============================================================
   * 3. 题目识别引擎
   * ============================================================ */

  const STEM_HINTS = [
    '.question', '.question-title', '.question-title-text', '.stem', '.q-title',
    '.subject', '.topic-title', '.exam-item-title', '.ti-title', '.timu'
  ];

  function detectQuestions() {
    const found = [];
    const usedAnchors = new Set();

    // ---- 3.1 通过 radio / checkbox 识别选择题 ----
    // radio：按 name 分组（标准做法）
    const radioGroups = groupInputs('input[type="radio"]', 'name');
    for (const group of radioGroups) {
      const q = buildChoiceQuestion(group.inputs, 'single');
      if (q && !usedAnchors.has(q.anchor)) { usedAnchors.add(q.anchor); found.push(q); }
    }

    // checkbox：优先按 name 分组，否则按共同容器分组
    const cbGroups = groupCheckboxes();
    for (const group of cbGroups) {
      const q = buildChoiceQuestion(group, 'multiple');
      if (q && !usedAnchors.has(q.anchor)) { usedAnchors.add(q.anchor); found.push(q); }
    }

    // ---- 3.2 通过文本题号模式识别（无 input 的纯文本题目） ----
    for (const el of scanStemBlocks()) {
      if (usedAnchors.has(el)) continue;
      const q = buildTextQuestion(el);
      if (q) { usedAnchors.add(el); found.push(q); }
    }

    // ---- 3.3 填空 / 简答（input[type=text] / textarea）----
    for (const inp of $$('input[type="text"], input:not([type]), textarea')) {
      if (usedAnchors.has(inp)) continue;
      if (isHidden(inp)) continue;
      const q = buildFillQuestion(inp);
      if (q) { usedAnchors.add(inp); found.push(q); }
    }

    // 按文档顺序排序
    found.sort((a, b) => a.order - b.order);
    found.forEach((q, i) => { q.no = i + 1; });
    return found;
  }

  function isHidden(el) {
    if (!el) return true;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return true;
    const cs = getComputedStyle(el);
    return cs.display === 'none' || cs.visibility === 'hidden';
  }

  function docOrder(el) {
    // 用 TreeWalker 计算元素在文档中的位置
    let count = 0;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
      count++;
      if (walker.currentNode === el) return count;
    }
    return 999999;
  }

  function groupInputs(sel, by) {
    const map = new Map();
    for (const inp of $$(sel)) {
      if (isHidden(inp)) continue;
      const key = by === 'name' ? (inp.name || uid('r')) : uid('r');
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(inp);
    }
    return Array.from(map.values())
      .filter(arr => arr.length >= 1)
      .map(arr => ({ inputs: arr }));
  }

  function groupCheckboxes() {
    // 先按 name 分组
    const byName = new Map();
    const noName = [];
    for (const inp of $$('input[type="checkbox"]')) {
      if (isHidden(inp)) continue;
      if (inp.name) {
        if (!byName.has(inp.name)) byName.set(inp.name, []);
        byName.get(inp.name).push(inp);
      } else {
        noName.push(inp);
      }
    }
    const groups = Array.from(byName.values());
    // 无 name 的按最近共同容器分组
    const byContainer = new Map();
    for (const inp of noName) {
      const box = findQuestionBox(inp);
      const key = box ? box : inp;
      if (!byContainer.has(key)) byContainer.set(key, []);
      byContainer.get(key).push(inp);
    }
    groups.push(...byContainer.values());
    return groups.filter(g => g.length >= 1);
  }

  function findQuestionBox(el) {
    // 向上找第一个包含"题号模式文本"的容器
    let node = el.parentElement;
    let depth = 0;
    while (node && node !== document.body && depth < 6) {
      const txt = visibleText(node);
      if (txt && /^\s*(\d{1,3})\s*[.、．)）]/.test(txt) && txt.length < 500) return node;
      node = node.parentElement;
      depth++;
    }
    return el.parentElement;
  }

  function buildChoiceQuestion(inputs, type) {
    const first = inputs[0];
    const box = findQuestionBox(first);
    if (!box) return null;

    const options = inputs.map(inp => {
      const label = closestLabel(inp);
      const text = label ? visibleText(label) : visibleText(inp.parentElement);
      return {
        el: inp,
        text: text || '(选项)'
      };
    }).filter(o => o.text && o.text !== '(选项)');

    if (options.length === 0) return null;

    const stem = extractStem(box, options.map(o => o.text));
    const q = {
      id: uid('q'),
      type,
      stem: stem || visibleText(box).slice(0, 120),
      options,
      userAnswer: null,
      order: docOrder(box),
      anchor: box
    };
    return q;
  }

  function closestLabel(inp) {
    const lab = inp.closest('label');
    if (lab) return lab;
    const id = inp.id;
    if (id) {
      const l = $('label[for="' + CSS.escape(id) + '"]');
      if (l) return l;
    }
    return null;
  }

  function extractStem(container, optionTexts) {
    // 在容器里找第一段"像题干"的文本
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const candidates = [];
    while (walker.nextNode()) {
      const t = (walker.currentNode.textContent || '').replace(/\s+/g, ' ').trim();
      if (t.length >= 8 && looksLikeStem(t, optionTexts)) candidates.push(t);
    }
    if (candidates.length) return candidates[0];
    // 退而求其次：容器直接文本
    return visibleText(container).slice(0, 120);
  }

  function scanStemBlocks() {
    // 扫描常见题干 class + 题号模式
    const blocks = new Set();
    for (const sel of STEM_HINTS) {
      $$(sel).forEach(el => { if (!isHidden(el)) blocks.add(el); });
    }
    // 题号模式：找文本以 "1." "1、" "第1题" 开头的块级元素
    const candidates = $$('div, p, li, h1, h2, h3, h4, h5, h6, section, span, td');
    for (const el of candidates) {
      if (isHidden(el)) continue;
      if (blocks.has(el)) continue;
      const own = directText(el);
      if (own && /^\s*(\d{1,3})\s*[.、．)）]|^\s*第\s*\d+\s*题/.test(own) && own.length < 400) {
        blocks.add(el);
      }
    }
    return Array.from(blocks);
  }

  function directText(el) {
    let t = '';
    for (const n of el.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) t += n.textContent;
    }
    return t.replace(/\s+/g, ' ').trim();
  }

  function buildTextQuestion(stemEl) {
    const stem = visibleText(stemEl);
    if (!stem || stem.length < 8) return null;

    // 选项：题干元素之后相邻的 option/li/label 元素
    let options = [];
    const optSel = ['.option', '.choice', '.answer-item', 'label', 'li'];
    for (const sel of optSel) {
      const found = [];
      let node = stemEl.nextElementSibling;
      let guard = 0;
      while (node && guard < 20) {
        if (node.matches(sel)) found.push(node);
        node = node.nextElementSibling;
        guard++;
      }
      if (found.length >= 2) { options = found; break; }
    }

    let type = 'short';
    if (options.length >= 2) {
      // 看是否有单选标记，否则按是否包含"多选"字样判断
      type = /多选|不定项/i.test(stem) ? 'multiple' : 'single';
    }

    const q = {
      id: uid('q'),
      type,
      stem,
      options: options.map(o => ({ el: o, text: visibleText(o) })),
      userAnswer: null,
      order: docOrder(stemEl),
      anchor: stemEl
    };
    return q;
  }

  function buildFillQuestion(inp) {
    const box = findQuestionBox(inp);
    // 填空：题干 + 答案输入框
    let stem = '';
    if (box && box !== inp.parentElement) {
      stem = extractStem(box, []);
    }
    if (!stem) {
      const lab = closestLabel(inp);
      stem = lab ? visibleText(lab) : (inp.placeholder || '');
    }
    if (!stem || stem.length < 3) return null;

    const isArea = inp.tagName.toLowerCase() === 'textarea';
    const type = isArea ? 'short' : 'fill';

    const q = {
      id: uid('q'),
      type,
      stem,
      options: [],
      inputEl: inp,
      userAnswer: null,
      order: docOrder(inp),
      anchor: box && box !== inp.parentElement ? box : inp
    };
    return q;
  }

  /* ============================================================
   * 4. LLM 客户端（OpenAI 兼容接口）
   * ============================================================ */

  function buildSystemPrompt() {
    return [
      '你是一位耐心、会引导学生的学习辅导老师。你的目标是帮学生真正理解题目、自己得出答案，而不是直接替学生作答。',
      '',
      '规则：',
      '1. 用户要求"提示"时，只给方向性的提示和知识点提醒，绝不给最终答案。',
      '2. 用户要求"解析"时，才给完整解题思路、最终答案和理由。',
      '3. 语言要自然、口语化、有引导性，像真人老师当面讲题，避免"首先/其次/最后"这类套话和机械的列表堆砌。',
      '4. 选择题解析时，说明关键选项为什么对、为什么错。',
      '5. 填空题要讲推导过程。简答题给答题要点和思路框架，而不是逐字背诵的答案。',
      '',
      '输出用简洁的中文。'
    ].join('\n');
  }

  function buildQuestionText(q) {
    const opts = q.options.length
      ? '\n选项：\n' + q.options.map((o, i) => String.fromCharCode(65 + i) + '. ' + o.text).join('\n')
      : '';
    const typeName = { single: '单选题', multiple: '多选题', judge: '判断题', fill: '填空题', short: '简答题' }[q.type] || '题目';
    return '题型：' + typeName + '\n题目：' + q.stem + opts;
  }

  async function askLLM(q, mode) {
    const cfg = loadCfg();
    if (!cfg.apiKey) {
      throw new Error('尚未配置 API Key，请先在面板「设置」里填写。');
    }
    let instruction;
    if (mode === 'hint') {
      instruction = '请给出这道题的"提示"：方向性引导 + 涉及的知识点，不要给出答案。';
    } else {
      instruction = '请给出这道题的"完整解析"：解题思路、答案、以及每个选项/推导步骤的理由。';
    }
    const body = {
      model: cfg.model,
      messages: [
        { role: 'system', content: buildSystemPrompt() },
        { role: 'user', content: buildQuestionText(q) + '\n\n' + instruction }
      ],
      temperature: 0.6,
      stream: false
    };
    const url = cfg.baseURL.replace(/\/+$/, '') + '/chat/completions';
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + cfg.apiKey
      },
      body: JSON.stringify(body)
    });
    if (!resp.ok) {
      let detail = '';
      try { detail = (await resp.json()).error?.message || ''; } catch (e) { /* ignore */ }
      throw new Error('请求失败 HTTP ' + resp.status + ' ' + detail);
    }
    const data = await resp.json();
    const text = data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : '';
    return (text || '').trim();
  }

  /* ============================================================
   * 5. 错题本
   * ============================================================ */

  function wrongKey() { return 'wrongbook'; }
  function loadWrong() { return store.get(wrongKey(), []); }
  function saveWrong(list) { store.set(wrongKey(), list); }

  function addWrong(q, note) {
    const list = loadWrong();
    const item = {
      id: q.id,
      type: q.type,
      stem: q.stem,
      options: q.options.map(o => ({ text: o.text })),
      myAnswer: q.userAnswer,
      note: note || '',
      time: new Date().toISOString()
    };
    // 去重（同一 id）
    const idx = list.findIndex(x => x.id === q.id);
    if (idx >= 0) list[idx] = item; else list.push(item);
    saveWrong(list);
  }

  /* ============================================================
   * 6. UI
   * ============================================================ */

  const CSS_TEXT = `
    #sh-panel * { box-sizing: border-box; margin: 0; padding: 0; }
    #sh-fab {
      position: fixed; right: 18px; bottom: 90px; z-index: 2147483000;
      width: 52px; height: 52px; border-radius: 50%;
      background: #2f6bff; color: #fff; border: none; cursor: pointer;
      font-size: 22px; box-shadow: 0 4px 16px rgba(0,0,0,.22);
      display: flex; align-items: center; justify-content: center;
      transition: transform .15s;
    }
    #sh-fab:hover { transform: scale(1.08); }
    #sh-panel {
      position: fixed; top: 0; right: 0; z-index: 2147483001;
      width: 380px; height: 100vh; max-width: 94vw;
      background: #ffffff; color: #1a1a1a;
      box-shadow: -6px 0 30px rgba(0,0,0,.18);
      display: flex; flex-direction: column;
      font-family: -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 14px; line-height: 1.55;
      transform: translateX(100%); transition: transform .22s ease;
    }
    #sh-panel.open { transform: translateX(0); }
    #sh-panel .sh-head {
      padding: 14px 16px; background: #2f6bff; color: #fff;
      display: flex; align-items: center; justify-content: space-between;
    }
    #sh-panel .sh-head b { font-size: 16px; }
    #sh-panel .sh-head .sh-close { background: none; border: none; color: #fff; font-size: 20px; cursor: pointer; }
    #sh-panel .sh-tabs { display: flex; border-bottom: 1px solid #eee; background: #f7f8fa; }
    #sh-panel .sh-tabs button {
      flex: 1; padding: 10px 0; background: none; border: none; cursor: pointer;
      color: #555; font-size: 14px; border-bottom: 2px solid transparent;
    }
    #sh-panel .sh-tabs button.on { color: #2f6bff; border-bottom-color: #2f6bff; font-weight: 600; }
    #sh-panel .sh-body { flex: 1; overflow-y: auto; padding: 12px 16px; }
    #sh-panel .sh-toolbar { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
    #sh-panel .sh-btn {
      flex: 1; padding: 8px 10px; border: 1px solid #d9d9d9; background: #fff;
      border-radius: 8px; cursor: pointer; font-size: 13px; color: #333; min-width: 70px;
    }
    #sh-panel .sh-btn.primary { background: #2f6bff; color: #fff; border-color: #2f6bff; }
    #sh-panel .sh-qcard {
      border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px; margin-bottom: 12px;
    }
    #sh-panel .sh-qcard .sh-stem { font-weight: 600; margin-bottom: 6px; }
    #sh-panel .sh-tag {
      display: inline-block; font-size: 11px; padding: 1px 8px; border-radius: 10px;
      background: #eef2ff; color: #2f6bff; margin-bottom: 6px;
    }
    #sh-panel .sh-opt { padding: 3px 0; color: #444; }
    #sh-panel .sh-actions { display: flex; gap: 6px; margin-top: 10px; flex-wrap: wrap; }
    #sh-panel .sh-actions button {
      padding: 5px 10px; border-radius: 6px; border: 1px solid #d9d9d9;
      background: #fafafa; cursor: pointer; font-size: 12px; color: #333;
    }
    #sh-panel .sh-actions button:disabled { opacity: .5; cursor: not-allowed; }
    #sh-panel .sh-result {
      margin-top: 10px; padding: 10px; border-radius: 8px; background: #f6f8ff;
      border: 1px solid #e0e7ff; white-space: pre-wrap; font-size: 13px; display: none;
    }
    #sh-panel .sh-result.show { display: block; }
    #sh-panel .sh-result.loading { color: #888; }
    #sh-panel .sh-result.err { background: #fff1f0; border-color: #ffccc7; color: #c0392b; }
    #sh-panel .sh-empty { text-align: center; color: #999; padding: 40px 0; font-size: 13px; }
    #sh-panel .sh-form label { display: block; font-size: 12px; color: #666; margin: 10px 0 4px; }
    #sh-panel .sh-form input, #sh-panel .sh-form textarea {
      width: 100%; padding: 8px; border: 1px solid #d9d9d9; border-radius: 8px; font-size: 13px;
    }
    #sh-panel .sh-form .sh-hint { font-size: 11px; color: #999; margin-top: 4px; }
    #sh-panel .sh-wrong-item { border: 1px solid #e5e7eb; border-radius: 10px; padding: 10px; margin-bottom: 10px; }
    #sh-panel .sh-wrong-item .sh-stem { font-weight: 600; }
    #sh-panel .sh-myans { color: #c0392b; font-size: 12px; margin-top: 4px; }
    #sh-panel .sh-wrong-item .sh-note { color: #555; font-size: 12px; margin-top: 4px; white-space: pre-wrap; }
  `;

  let questions = [];
  let currentTab = 'questions';

  function injectUI() {
    if ($('#sh-fab')) return;
    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    document.head.appendChild(style);

    const fab = document.createElement('button');
    fab.id = 'sh-fab';
    fab.title = '学习助手';
    fab.textContent = '📖';
    fab.addEventListener('click', () => togglePanel(true));
    document.body.appendChild(fab);

    const panel = document.createElement('div');
    panel.id = 'sh-panel';
    panel.innerHTML = `
      <div class="sh-head">
        <b>学习助手</b>
        <button class="sh-close" title="关闭">×</button>
      </div>
      <div class="sh-tabs">
        <button data-tab="questions" class="on">题目</button>
        <button data-tab="wrong">错题本</button>
        <button data-tab="settings">设置</button>
      </div>
      <div class="sh-body"></div>
    `;
    document.body.appendChild(panel);

    panel.querySelector('.sh-close').addEventListener('click', () => togglePanel(false));
    panel.querySelectorAll('.sh-tabs button').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    switchTab('questions');
  }

  function togglePanel(open) {
    const panel = $('#sh-panel');
    if (panel) panel.classList.toggle('open', open !== undefined ? open : !panel.classList.contains('open'));
  }

  function switchTab(tab) {
    currentTab = tab;
    $$('#sh-panel .sh-tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    const body = $('#sh-panel .sh-body');
    if (tab === 'questions') renderQuestions(body);
    else if (tab === 'wrong') renderWrong(body);
    else renderSettings(body);
  }

  function renderQuestions(body) {
    body.innerHTML = `
      <div class="sh-toolbar">
        <button class="sh-btn primary" id="sh-scan">扫描题目</button>
        <button class="sh-btn" id="sh-select">框选识别</button>
      </div>
      <div id="sh-list"></div>
    `;
    $('#sh-scan').addEventListener('click', doScan);
    $('#sh-select').addEventListener('click', doSelect);
    renderList();
  }

  function renderList() {
    const list = $('#sh-list');
    if (!list) return;
    if (questions.length === 0) {
      list.innerHTML = '<div class="sh-empty">点击「扫描题目」识别当前页面的题目<br>或选中一段文字后点「框选识别」手动添加</div>';
      return;
    }
    list.innerHTML = questions.map(q => {
      const opts = q.options.length
        ? q.options.map((o, i) => `<div class="sh-opt">${String.fromCharCode(65 + i)}. ${escapeHtml(o.text)}</div>`).join('')
        : '';
      const typeName = { single: '单选', multiple: '多选', judge: '判断', fill: '填空', short: '简答' }[q.type] || '';
      return `
        <div class="sh-qcard" data-id="${q.id}">
          <span class="sh-tag">${typeName}</span>
          <div class="sh-stem">${q.no}. ${escapeHtml(q.stem)}</div>
          ${opts}
          <div class="sh-actions">
            <button data-act="hint">提示</button>
            <button data-act="answer">解析</button>
            <button data-act="check">核对</button>
            <button data-act="wrong">加入错题</button>
            <button data-act="locate">定位</button>
          </div>
          <div class="sh-result" data-result></div>
        </div>`;
    }).join('');

    $$('#sh-list .sh-qcard').forEach(card => {
      card.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-act]');
        if (!btn) return;
        const q = questions.find(x => x.id === card.dataset.id);
        handleAction(q, card, btn.dataset.act);
      });
    });
  }

  async function handleAction(q, card, act) {
    const resultBox = card.querySelector('[data-result]');
    const qIdx = questions.findIndex(x => x.id === q.id);

    if (act === 'locate') {
      q.anchor && q.anchor.scrollIntoView({ behavior: 'smooth', block: 'center' });
      flash(q.anchor);
      return;
    }
    if (act === 'check') {
      doCheck(q, resultBox);
      return;
    }
    if (act === 'wrong') {
      const note = q.userAnswer ? ('我的答案：' + q.userAnswer) : '';
      addWrong(q, note);
      resultBox.className = 'sh-result show';
      resultBox.textContent = '已加入错题本 ✓';
      return;
    }
    if (act === 'hint' || act === 'answer') {
      const cfg = loadCfg();
      if (!cfg.apiKey) {
        resultBox.className = 'sh-result show err';
        resultBox.textContent = '⚠️ 还没配置 API Key，去「设置」页填写后即可生成提示/解析。';
        return;
      }
      if (act === 'answer' && !cfg.autoUnlock) {
        resultBox.className = 'sh-result show';
        resultBox.innerHTML = '先自己想一想，写出你的答案。确定要看解析了吗？ <button data-confirm="1" style="margin-left:6px;padding:3px 10px;border:1px solid #2f6bff;border-radius:6px;background:#2f6bff;color:#fff;cursor:pointer;">我试过了，看解析</button>';
        resultBox.querySelector('[data-confirm]').addEventListener('click', () => fetchExplain(q, resultBox, 'answer'));
        return;
      }
      await fetchExplain(q, resultBox, act);
    }
  }

  async function fetchExplain(q, resultBox, mode) {
    resultBox.className = 'sh-result show loading';
    resultBox.textContent = mode === 'hint' ? '思考中…' : '生成解析中…';
    try {
      const text = await askLLM(q, mode);
      resultBox.className = 'sh-result show';
      resultBox.textContent = text;
    } catch (e) {
      resultBox.className = 'sh-result show err';
      resultBox.textContent = '出错了：' + e.message;
    }
  }

  function doCheck(q, resultBox) {
    // 核对：读取用户在页面上填写的答案（不自动填，只读取比对）
    let userAnswer = null;
    if (q.type === 'single' || q.type === 'multiple') {
      const picked = q.options.filter(o => o.el && o.el.checked).map(o => o.text);
      if (picked.length) userAnswer = picked.join(' / ');
    } else if (q.inputEl) {
      userAnswer = q.inputEl.value && q.inputEl.value.trim();
    }
    if (userAnswer == null || userAnswer === '') {
      resultBox.className = 'sh-result show';
      resultBox.textContent = '先在页面上选一个 / 填一下你的答案，再点核对。';
      return;
    }
    q.userAnswer = userAnswer;
    resultBox.className = 'sh-result show';
    resultBox.textContent = '你的答案：' + userAnswer + '\n\n（核对是否与解析一致，解析里会有标准答案和理由——点「解析」查看。）';
  }

  function flash(el) {
    if (!el) return;
    const old = el.style.outline;
    el.style.outline = '3px solid #2f6bff';
    setTimeout(() => { el.style.outline = old; }, 1500);
  }

  function doScan() {
    const qs = detectQuestions();
    if (qs.length === 0) {
      const list = $('#sh-list');
      if (list) list.innerHTML = '<div class="sh-empty">没识别到题目。可以试试：<br>1) 鼠标选中题目文字，点「框选识别」<br>2) 换个页面结构更标准的题库</div>';
      return;
    }
    questions = qs;
    renderList();
  }

  function doSelect() {
    const sel = window.getSelection();
    const text = sel && sel.toString().trim();
    if (!text) {
      alert('请先在页面上选中一段题目文字，再点「框选识别」。');
      return;
    }
    // 尝试从选区拿到 DOM 起点作为 anchor
    let anchor = document.body;
    if (sel.rangeCount > 0) {
      const r = sel.getRangeAt(0);
      anchor = r.startContainer.parentElement || document.body;
    }
    const q = {
      id: uid('q'),
      type: /多选|不定项/i.test(text) ? 'multiple' : 'short',
      stem: text,
      options: [],
      userAnswer: null,
      order: questions.length + 1,
      anchor
    };
    questions.push(q);
    questions.forEach((x, i) => { x.no = i + 1; });
    renderList();
  }

  function renderWrong(body) {
    const list = loadWrong();
    if (list.length === 0) {
      body.innerHTML = '<div class="sh-empty">错题本还是空的。<br>做题时点「加入错题」即可记录。</div>';
      return;
    }
    body.innerHTML = `
      <div class="sh-toolbar">
        <button class="sh-btn" id="sh-export">导出错题(JSON)</button>
        <button class="sh-btn" id="sh-clear">清空</button>
      </div>
      <div>${list.map(w => `
        <div class="sh-wrong-item">
          <div class="sh-stem">${escapeHtml(w.stem)}</div>
          ${w.options.length ? w.options.map((o, i) => `<div class="sh-opt">${String.fromCharCode(65 + i)}. ${escapeHtml(o.text)}</div>`).join('') : ''}
          <div class="sh-myans">我的答案：${escapeHtml(w.myAnswer || '未作答')}</div>
          ${w.note && w.note !== ('我的答案：' + (w.myAnswer || '')) ? `<div class="sh-note">${escapeHtml(w.note)}</div>` : ''}
        </div>`).join('')}</div>
    `;
    $('#sh-export').addEventListener('click', exportWrong);
    $('#sh-clear').addEventListener('click', () => {
      if (confirm('确定清空错题本？')) { saveWrong([]); renderWrong(body); }
    });
  }

  function exportWrong() {
    const list = loadWrong();
    const blob = new Blob([JSON.stringify(list, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '错题本-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function renderSettings(body) {
    const cfg = loadCfg();
    body.innerHTML = `
      <div class="sh-form">
        <label>API 接口地址（OpenAI 兼容）</label>
        <input id="sh-baseurl" value="${escapeHtml(cfg.baseURL)}" placeholder="https://api.deepseek.com/v1">
        <div class="sh-hint">DeepSeek / OpenAI / Kimi / 通义 / 本地 ollama 等均可，只要兼容 /chat/completions</div>
        <label>API Key</label>
        <input id="sh-apikey" type="password" value="${escapeHtml(cfg.apiKey)}" placeholder="sk-...">
        <label>模型名称</label>
        <input id="sh-model" value="${escapeHtml(cfg.model)}" placeholder="deepseek-chat">
        <label style="display:flex;align-items:center;gap:6px;margin-top:12px;">
          <input id="sh-autounlock" type="checkbox" ${cfg.autoUnlock ? 'checked' : ''} style="width:auto;">
          跳过「我先试过」直接显示解析
        </label>
        <div style="margin-top:16px;">
          <button class="sh-btn primary" id="sh-save">保存设置</button>
        </div>
        <div class="sh-hint" style="margin-top:12px;">
          提示：Key 只保存在本机浏览器里，不会上传到任何第三方服务器。解析直接由你的 Key 请求对应接口生成。
        </div>
      </div>
    `;
    $('#sh-save').addEventListener('click', () => {
      const c = {
        baseURL: $('#sh-baseurl').value.trim() || DEFAULT_CFG.baseURL,
        apiKey: $('#sh-apikey').value.trim(),
        model: $('#sh-model').value.trim() || DEFAULT_CFG.model,
        autoUnlock: $('#sh-autounlock').checked
      };
      saveCfg(c);
      alert('已保存 ✓');
    });
  }

  /* ============================================================
   * 7. 入口
   * ============================================================ */

  function init() {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', injectUI);
    } else {
      injectUI();
    }
    if (typeof GM_registerMenuCommand === 'function') {
      try {
        GM_registerMenuCommand('打开学习助手', () => togglePanel(true));
        GM_registerMenuCommand('扫描题目', () => { injectUI(); doScan(); });
      } catch (e) { /* ignore */ }
    }
  }

  init();
})();
