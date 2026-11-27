/* global acquireVsCodeApi */
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');

  let state = {
    name: '',
    summary: null,
    pageSize: 100,
    page: 0,
    total: 0,
    rows: [],
    selected: null,
    tab: 'items',
    req: 0,
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function post(msg) {
    state.req += 1;
    vscode.postMessage({ ...msg, req: state.req });
  }

  function fmtSize(n) {
    if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${n} B`;
  }

  function renderShell() {
    const s = state.summary;
    const m = s.meta || {};
    const errChip = s.findingErrors > 0 ? `<span class="chip bad"><b>Errors:</b> ${s.findingErrors}</span>` : '<span class="chip"><b>Errors:</b> 0</span>';
    const warnChip = s.findingWarnings > 0 ? `<span class="chip warn"><b>Warnings:</b> ${s.findingWarnings}</span>` : '';
    const vramChip = m.totalVramGb ? `<span class="chip"><b>Est. VRAM:</b> ~${m.totalVramGb} GB</span>` : '';

    app.innerHTML = `
      <div class="top">
        <div class="title">
          <span class="name">${esc(state.name)}</span>
          <span class="kind">${esc(m.format)} · ${s.totalLines} lines · ${fmtSize(s.fileSize)} · 100% offline</span>
        </div>
        <div class="summary">
          <span class="chip"><b>Directives:</b> ${s.rowCount}</span>
          <span class="chip"><b>Models:</b> ${s.modelCount}</span>
          ${vramChip}
          <span class="chip"><b>Params:</b> ${s.paramCount}</span>
          <span class="chip"><b>Security:</b> ${s.securityCount}</span>
          ${errChip}${warnChip}
        </div>
        <div class="toolbar">
          <input id="q" type="search" placeholder="Filter by model, parameter, security, value..." />
          <select id="kindFilter">
            <option value="">All directives</option>
            <option value="model">Models & VRAM</option>
            <option value="param">Parameters</option>
            <option value="security">Prompt & Key Hygiene</option>
            <option value="general">General</option>
            <option value="findings">With Findings</option>
          </select>
          <button id="filterBtn" type="button">Filter</button>
          <span class="sep"></span>
          <div id="protools"></div>
        </div>
        <div class="tabs">
          <button class="tab on" data-tab="items" type="button">Directives (${s.rowCount})</button>
          <button class="tab" data-tab="models" type="button">Models & VRAM (${s.modelCount})</button>
          <button class="tab" data-tab="params" type="button">Parameters (${s.paramCount})</button>
          <button class="tab" data-tab="security" type="button">Security & Prompt (${s.securityCount})</button>
          <button class="tab" data-tab="findings" type="button">Static Findings (${(s.findings || []).length})</button>
        </div>
        <div id="hint" class="hint"></div>
      </div>
      <div class="main">
        <div id="leftPane" class="tablewrap"></div>
        <div id="detail" class="detail"><p class="muted">Select a model or parameter directive to inspect its VRAM estimate, attributes, and audit findings.</p></div>
      </div>
      <div class="pager">
        <button id="prev" type="button">Prev</button>
        <span id="pageInfo"></span>
        <button id="next" type="button">Next</button>
      </div>
    `;

    const q = document.getElementById('q');
    const kSel = document.getElementById('kindFilter');
    const runFilter = () => {
      state.page = 0;
      post({ type: 'filter', filter: { text: q.value, kind: kSel.value } });
    };
    document.getElementById('filterBtn').addEventListener('click', runFilter);
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') runFilter(); });
    kSel.addEventListener('change', runFilter);

    document.querySelectorAll('.tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach((b) => b.classList.remove('on'));
        btn.classList.add('on');
        state.tab = btn.dataset.tab;
        renderPane();
      });
    });

    document.getElementById('prev').addEventListener('click', () => {
      if (state.page > 0) { state.page -= 1; loadPage(); }
    });
    document.getElementById('next').addEventListener('click', () => {
      if ((state.page + 1) * state.pageSize < state.total) { state.page += 1; loadPage(); }
    });
  }

  function loadPage() {
    post({ type: 'page', from: state.page * state.pageSize, n: state.pageSize });
  }

  function bindRowClicks(left) {
    left.querySelectorAll('tbody tr[data-idx]').forEach((tr) => {
      tr.addEventListener('click', () => {
        const idx = Number(tr.dataset.idx);
        state.selected = idx;
        left.querySelectorAll('tbody tr').forEach((row) => row.classList.toggle('sel', Number(row.dataset.idx) === idx));
        post({ type: 'detail', index: idx });
      });
    });
  }

  function renderPane() {
    const left = document.getElementById('leftPane');
    const pager = document.querySelector('.pager');
    const s = state.summary;

    if (state.tab === 'models') {
      pager.style.display = 'none';
      const rows = (s.modelItems || []).map((it) => `<tr>
        <td class="num">${it.line}</td>
        <td><strong><code>${esc(it.name)}</code></strong></td>
        <td><code>${esc(it.provider)}</code></td>
        <td><code>${esc(it.quant)}</code></td>
        <td><code>${esc(it.vram)}</code></td>
        <td class="${it.status === 'review' ? 'warn-text' : 'ok'}">${esc(it.status)}</td>
      </tr>`).join('');
      left.innerHTML = `<table id="grid">
        <thead><tr><th class="num">Line</th><th>Model</th><th>Runtime</th><th>Quantization</th><th>Est. VRAM</th><th>Status</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6" class="muted">No models detected.</td></tr>'}</tbody>
      </table>`;
      return;
    }

    if (state.tab === 'params') {
      pager.style.display = 'none';
      const rows = (s.paramItems || []).map((it) => `<tr>
        <td class="num">${it.line}</td>
        <td><strong><code>${esc(it.name)}</code></strong></td>
        <td><code>${esc(it.category)}</code></td>
        <td><code>${esc(it.value)}</code></td>
        <td class="${it.status === 'review' ? 'warn-text' : 'ok'}">${esc(it.status)}</td>
      </tr>`).join('');
      left.innerHTML = `<table id="grid">
        <thead><tr><th class="num">Line</th><th>Parameter</th><th>Area</th><th>Value</th><th>Status</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="muted">No parameters configured.</td></tr>'}</tbody>
      </table>`;
      return;
    }

    if (state.tab === 'security') {
      pager.style.display = 'none';
      const rows = (s.securityItems || []).map((sec) => `<tr>
        <td class="num">${sec.line}</td>
        <td><strong><code>${esc(sec.key)}</code></strong></td>
        <td class="${sec.risk === 'error' ? 'bad' : (sec.risk === 'warning' ? 'warn-text' : 'ok')}"><code>${esc(sec.status)}</code></td>
        <td><code>${esc(sec.area)}</code></td>
        <td>${esc(sec.detail)}</td>
      </tr>`).join('');
      left.innerHTML = `<table id="grid">
        <thead><tr><th class="num">Line</th><th>Directive / Key</th><th>Posture</th><th>Area</th><th>Audit Detail</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="muted">No security or prompt items detected.</td></tr>'}</tbody>
      </table>`;
      return;
    }

    if (state.tab === 'findings') {
      pager.style.display = 'none';
      const rows = (s.findings || []).map((f) => `<tr>
        <td class="num">${f.line}</td>
        <td class="${f.severity === 'error' ? 'bad' : 'warn-text'}"><strong>${esc(f.severity)}</strong></td>
        <td><code>${esc(f.rule)}</code></td>
        <td><code>${esc(f.target)}</code></td>
        <td>${esc(f.message)}</td>
      </tr>`).join('');
      left.innerHTML = `<table id="grid">
        <thead><tr><th class="num">Line</th><th>Severity</th><th>Rule</th><th>Target</th><th>Finding</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="muted">No static findings detected.</td></tr>'}</tbody>
      </table>`;
      return;
    }

    pager.style.display = 'flex';
    const rows = state.rows.map((r) => `<tr data-idx="${r.index}" class="${state.selected === r.index ? 'sel' : ''}">
      <td class="num">${r.line}</td>
      <td><span class="badge ${esc(r.kind)}">${esc(r.badge)}</span></td>
      <td><strong><code>${esc(r.name)}</code></strong></td>
      <td><code>${esc(r.value)}</code></td>
      <td class="${r.risk === 'error' ? 'bad' : (r.risk === 'warning' ? 'warn-text' : 'ok')}">${r.errorCount ? `${r.errorCount} err` : (r.warningCount ? `${r.warningCount} warn` : 'ok')}</td>
    </tr>`).join('');
    left.innerHTML = `<table id="grid">
      <thead><tr><th class="num">Line</th><th>Type</th><th>Setting</th><th>Value</th><th>Audit</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5" class="muted">No matching directives.</td></tr>'}</tbody>
    </table>`;
    bindRowClicks(left);
    const totalPages = Math.max(1, Math.ceil(state.total / state.pageSize));
    document.getElementById('pageInfo').textContent = `Page ${state.page + 1} of ${totalPages} (${state.total} shown)`;
    document.getElementById('prev').disabled = state.page <= 0;
    document.getElementById('next').disabled = (state.page + 1) * state.pageSize >= state.total;
  }

  function renderDetail(d) {
    const el = document.getElementById('detail');
    if (!d) {
      el.innerHTML = '<p class="muted">Select a directive to view details.</p>';
      return;
    }
    const attrRows = Object.entries(d.attrs || {}).map(([k, v]) => `<tr><th>${esc(k)}</th><td><code>${esc(v)}</code></td></tr>`).join('');
    const fRows = (d.findings || []).map((f) => `<li class="${f.severity === 'error' ? 'bad' : 'warn-text'}"><strong>${esc(f.rule)}:</strong> ${esc(f.message)}</li>`).join('');
    el.innerHTML = `
      <h3><code>${esc(d.name)}</code> <span class="badge ${esc(d.kind)}">${esc(d.badge)}</span></h3>
      <p class="muted">Line ${d.line} · Scope: ${esc(d.scope)}</p>
      <table class="kv"><tbody>${attrRows}</tbody></table>
      ${fRows ? `<h4>Findings</h4><ul class="findings">${fRows}</ul>` : '<p class="ok">No findings on this directive.</p>'}
      <h4>Source</h4>
      <pre><code>${esc(d.raw)}</code></pre>
    `;
  }

  window.addEventListener('message', (ev) => {
    const m = ev.data || {};
    if (m.type === 'init') {
      if (m.error) {
        app.innerHTML = `<div class="error"><h3>Could not open ${esc(m.name)}</h3><p>${esc(m.error)}</p></div>`;
        return;
      }
      state.name = m.name;
      state.summary = m.summary;
      state.pageSize = m.pageSize || 100;
      state.total = m.total || 0;
      state.rows = m.rows || [];
      renderShell();
      renderPane();
      if (state.rows.length) {
        state.selected = state.rows[0].index;
        post({ type: 'detail', index: state.rows[0].index });
      }
      return;
    }
    if (m.type === 'rows') {
      state.total = m.total || 0;
      state.rows = m.rows || [];
      renderPane();
      return;
    }
    if (m.type === 'detail') {
      renderDetail(m.detail);
      return;
    }
    if (m.type === 'hint') {
      const h = document.getElementById('hint');
      if (h) h.textContent = m.text || '';
    }
  });

  post({ type: 'ready' });
})();
