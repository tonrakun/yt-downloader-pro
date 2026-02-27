/**
 * YT Downloader Pro - Frontend Application
 */

'use strict';

// ============================================================
// State
// ============================================================

const state = {
  step: 1,
  videos: [],          // [{id, url, title, thumbnail, duration}]
  format: 'mp4',
  quality: '1080p',
  folders: [],         // ['Music', 'Music/Rock', 'Videos']  ← flat array of full paths
  assignments: {},     // { url: 'Music/Rock' }              ← full path
  dlProgress: {},      // { url: {title, status, percent, speed, eta} }
  dlTotal: 0,
  eventSource: null,
};

// ============================================================
// Helpers
// ============================================================

function fmt_duration(sec) {
  if (!sec || sec <= 0) return '';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  return `${m}:${String(s).padStart(2,'0')}`;
}

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function setStatus(msg, type = '') {
  const el = document.getElementById('fetch-status');
  el.textContent = msg;
  el.className = 'status-msg ' + type;
}

// ============================================================
// Folder Tree Builder
// ============================================================

/**
 * Build a nested tree from state.folders (flat array of full paths).
 * Returns root node: { path: '', name: 'downloads', children: [] }
 */
function buildTree() {
  const root = { path: '__root__', name: 'downloads', children: [] };
  const map = { '': root };

  for (const path of [...state.folders].sort()) {
    const parts = path.split('/');
    const parentPath = parts.slice(0, -1).join('/');
    const node = { path, name: parts[parts.length - 1], children: [] };
    map[path] = node;
    const parent = map[parentPath] ?? root;
    parent.children.push(node);
  }

  return root;
}

// ============================================================
// Step Navigation
// ============================================================

function goToStep(n) {
  document.querySelectorAll('.step-section').forEach(s => s.classList.remove('active'));
  const target = document.getElementById(`step-${n}`);
  if (target) target.classList.add('active');

  document.querySelectorAll('.step-item').forEach(item => {
    const step = parseInt(item.dataset.step);
    item.classList.toggle('active', step === n);
    item.classList.toggle('done', step < n);
  });

  document.querySelectorAll('.step-line').forEach((line, i) => {
    line.classList.toggle('done', i + 1 < n);
  });

  state.step = n;

  if (n === 3) App.renderFolderView();
  if (n === 4) App.initDownloadView();
}

// ============================================================
// App Object
// ============================================================

const App = {

  // ----------------------------------------------------------
  // Step 1: URL Fetch
  // ----------------------------------------------------------

  async fetchVideos() {
    const url = document.getElementById('url-input').value.trim();
    if (!url) {
      setStatus('URLを入力してください。', 'error');
      return;
    }

    const btn = document.getElementById('fetch-btn');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinning">⟳</span> 取得中...';
    setStatus('動画情報を取得中です。少しお待ちください...', 'loading');

    document.getElementById('video-grid').classList.add('hidden');
    document.getElementById('step1-actions').classList.add('hidden');

    try {
      const res = await fetch('/api/fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      const data = await res.json();

      if (data.error) {
        setStatus('エラー: ' + data.error, 'error');
        return;
      }

      state.videos = data.videos || [];
      if (state.videos.length === 0) {
        setStatus('動画が見つかりませんでした。', 'error');
        return;
      }

      setStatus(`${state.videos.length} 件の動画を取得しました。`, 'success');
      App.renderVideoGrid();
      document.getElementById('step1-actions').classList.remove('hidden');
      document.getElementById('video-count').textContent = `${state.videos.length} 件の動画`;

    } catch (e) {
      setStatus('通信エラー: ' + e.message, 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = `
        <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg>
        取得`;
    }
  },

  renderVideoGrid() {
    const grid = document.getElementById('video-grid');
    grid.innerHTML = state.videos.map(v => {
      const dur = fmt_duration(v.duration);
      const thumb = v.thumbnail
        ? `<img class="video-thumb" src="${esc(v.thumbnail)}" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">`
        : '';
      return `
        <div class="video-card">
          <div class="video-thumb-wrap">
            ${thumb}
            <div class="thumb-placeholder" ${v.thumbnail ? 'style="display:none"' : ''}>
              <svg viewBox="0 0 24 24" width="36" height="36" fill="#2a2a2a"><path d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4h-4z"/></svg>
            </div>
            ${dur ? `<div class="video-duration">${esc(dur)}</div>` : ''}
          </div>
          <div class="video-info">
            <div class="video-title">${esc(v.title)}</div>
          </div>
        </div>`;
    }).join('');
    grid.classList.remove('hidden');
  },

  goToStep,

  // ----------------------------------------------------------
  // Step 2: Format / Quality
  // ----------------------------------------------------------

  setFormat(val, btn) {
    state.format = val;
    document.querySelectorAll('#format-group .opt-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
  },

  setQuality(val, btn) {
    state.quality = val;
    document.querySelectorAll('#quality-group .opt-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
  },

  // ----------------------------------------------------------
  // Step 3: Folder Management (nested)
  // ----------------------------------------------------------

  /** Add a top-level or sub-folder. parentPath='' means root. */
  addFolder(parentPath) {
    const name = prompt(parentPath
      ? `「${parentPath}」の中にサブフォルダ名を入力:`
      : 'トップフォルダ名を入力:'
    );
    if (!name || !name.trim()) return;
    // Disallow slashes in the name itself
    const clean = name.trim().replace(/\//g, '');
    if (!clean) return;
    const fullPath = parentPath ? `${parentPath}/${clean}` : clean;
    if (state.folders.includes(fullPath)) {
      alert('同名のフォルダがすでに存在します。');
      return;
    }
    state.folders.push(fullPath);
    App.renderFolderView();
  },

  /** Remove folder and all its children recursively. Unassign videos. */
  removeFolder(path) {
    const affected = state.folders.filter(f => f === path || f.startsWith(path + '/'));
    const count = Object.values(state.assignments).filter(v => affected.includes(v)).length;
    if (count > 0) {
      if (!confirm(`「${path}」（および子フォルダ）に ${count} 件の動画が配置されています。削除しますか？`)) return;
    } else if (affected.length > 1) {
      if (!confirm(`「${path}」とその子フォルダをすべて削除しますか？`)) return;
    }
    state.folders = state.folders.filter(f => f !== path && !f.startsWith(path + '/'));
    for (const url of Object.keys(state.assignments)) {
      if (affected.includes(state.assignments[url])) delete state.assignments[url];
    }
    App.renderFolderView();
  },

  assignVideo(url, folderPath) {
    if (folderPath === '__root__') {
      delete state.assignments[url];
    } else {
      state.assignments[url] = folderPath;
    }
    App.renderFolderView();
  },

  renderFolderView() {
    App._renderFolderTree();
    App._renderAssignList();
  },

  _renderFolderTree() {
    const treeEl = document.getElementById('folder-tree');
    const root = buildTree();

    // Count videos per folder path
    const counts = {};
    counts['__root__'] = state.videos.filter(v => !state.assignments[v.url]).length;
    for (const f of state.folders) {
      counts[f] = Object.values(state.assignments).filter(a => a === f).length;
    }

    const folderIconSVG = (color) =>
      `<svg viewBox="0 0 24 24" width="14" height="14" fill="${color}"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>`;

    const videoIconSVG =
      `<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor"><path d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4h-4z"/></svg>`;

    const renderVideosInFolder = (folderPath) => {
      const videos = state.videos.filter(v =>
        folderPath === '__root__'
          ? !state.assignments[v.url]
          : state.assignments[v.url] === folderPath
      );
      if (videos.length === 0) return '';
      const cls = folderPath === '__root__' ? 'root-children' : 'tree-children';
      return `<div class="${cls}">
        ${videos.map(v => `
          <div class="video-in-folder" title="${esc(v.title)}">
            ${videoIconSVG}
            <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(v.title)}</span>
          </div>`).join('')}
      </div>`;
    };

    const renderNode = (node) => {
      const cnt = counts[node.path] ?? 0;
      const isRoot = node.path === '__root__';
      const videosHTML = renderVideosInFolder(node.path);
      const childrenBlock = node.children.length > 0
        ? `<div class="tree-children">${node.children.map(c => renderNode(c)).join('')}</div>`
        : '';

      if (isRoot) {
        return `
          <div class="root-drop-zone"
            ondragover="event.preventDefault(); this.classList.add('drag-over')"
            ondragleave="this.classList.remove('drag-over')"
            ondrop="this.classList.remove('drag-over'); App.assignVideo(event.dataTransfer.getData('url'), '__root__')"
          >
            <span class="root-icon">${folderIconSVG('var(--amber)')}</span>
            <span class="root-name">downloads/</span>
            <span class="folder-badge ${cnt > 0 ? 'has-items' : ''}">${cnt}</span>
          </div>
          ${videosHTML}
          ${childrenBlock}`;
      }

      return `
        <div class="folder-node">
          <div class="folder-row"
            ondragover="event.preventDefault(); this.classList.add('drag-over')"
            ondragleave="this.classList.remove('drag-over')"
            ondrop="this.classList.remove('drag-over'); App.assignVideo(event.dataTransfer.getData('url'), '${esc(node.path)}')"
          >
            <span class="folder-icon-svg">${folderIconSVG('var(--blue)')}</span>
            <span class="folder-name" title="${esc(node.path)}">${esc(node.name)}</span>
            <span class="folder-badge ${cnt > 0 ? 'has-items' : ''}">${cnt}</span>
            <div class="folder-actions">
              <button class="icon-btn" title="サブフォルダ追加"
                onclick="event.stopPropagation(); App.addFolder('${esc(node.path)}')">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
              </button>
              <button class="icon-btn del" title="削除"
                onclick="event.stopPropagation(); App.removeFolder('${esc(node.path)}')">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
              </button>
            </div>
          </div>
          ${videosHTML}
          ${childrenBlock}
        </div>`
    };

    treeEl.innerHTML = renderNode(root);
  },

  _renderAssignList() {
    const list = document.getElementById('video-assign-list');
    list.innerHTML = state.videos.map(v => {
      const assigned = state.assignments[v.url] || '';
      const thumb = v.thumbnail
        ? `<img class="assign-thumb" src="${esc(v.thumbnail)}" alt="" loading="lazy" onerror="this.style.display='none'">`
        : `<div class="assign-thumb-ph">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4h-4z"/></svg>
           </div>`;

      return `
        <div class="assign-item" draggable="true"
          ondragstart="event.dataTransfer.setData('url','${esc(v.url)}'); this.classList.add('dragging')"
          ondragend="this.classList.remove('dragging')"
        >
          ${thumb}
          <div class="assign-info">
            <div class="assign-title">${esc(v.title)}</div>
            <div class="assign-folder ${assigned ? 'assigned' : ''}">
              ${assigned
                ? `<svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor" style="vertical-align:middle;margin-right:3px"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>${esc(assigned)}`
                : `<svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor" style="vertical-align:middle;margin-right:3px"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>downloads/ (未配置)`}
            </div>
          </div>
          <svg class="drag-handle" viewBox="0 0 24 24" width="15" height="15" fill="currentColor" title="ドラッグして移動">
            <path d="M11 18c0 1.1-.9 2-2 2s-2-.9-2-2 .9-2 2-2 2 .9 2 2zm-2-8c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0-6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm6 4c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"/>
          </svg>
        </div>`;
    }).join('');
  },

  // ----------------------------------------------------------
  // Step 3 → Step 4: Save config & Start
  // ----------------------------------------------------------

  async saveAndDownload() {
    const config = {
      format: {
        container: state.format,
        quality: state.quality,
      },
      structure: {
        root: 'downloads',
        folders: [...state.folders],
        assignments: { ...state.assignments },
      },
    };

    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
    } catch (e) {
      alert('設定の保存に失敗しました: ' + e.message);
      return;
    }

    goToStep(4);
  },

  // ----------------------------------------------------------
  // Step 4: Download
  // ----------------------------------------------------------

  initDownloadView() {
    App._renderDlList();
    App._updateOverall();
    App._startDownload();
  },

  _renderDlList() {
    const list = document.getElementById('dl-list');
    list.innerHTML = state.videos.map(v => `
      <div class="dl-item status-pending" id="dli-${CSS.escape(v.url)}">
        <div class="dl-header">
          <span class="dl-status-icon" id="dlicon-${CSS.escape(v.url)}">⏸</span>
          <span class="dl-title">${esc(v.title)}</span>
          <span class="dl-percent" id="dlpct-${CSS.escape(v.url)}">-</span>
        </div>
        <div class="dl-progress-track">
          <div class="dl-progress-fill" id="dlbar-${CSS.escape(v.url)}" style="width:0%"></div>
        </div>
        <div class="dl-meta" id="dlmeta-${CSS.escape(v.url)}">
          <span>待機中...</span>
        </div>
      </div>`).join('');
  },

  _updateOverall() {
    const total = state.videos.length;
    const done = state.videos.filter(v => {
      const p = state.dlProgress[v.url];
      return p && (p.status === 'done' || p.status === 'error');
    }).length;

    const pct = total > 0 ? Math.round((done / total) * 100) : 0;

    document.getElementById('overall-label').textContent =
      done >= total ? '完了' : `ダウンロード中... (${pct}%)`;
    document.getElementById('overall-count').textContent = `${done} / ${total} 完了`;

    const fill = document.getElementById('overall-fill');
    fill.style.width = pct + '%';
    if (done >= total && total > 0) fill.classList.add('success');

    if (done >= total && total > 0) {
      document.getElementById('step4-actions').style.display = 'flex';
    }
  },

  _updateDlItem(url, info) {
    const idSafe = CSS.escape(url);
    const item   = document.getElementById(`dli-${idSafe}`);
    const icon   = document.getElementById(`dlicon-${idSafe}`);
    const pctEl  = document.getElementById(`dlpct-${idSafe}`);
    const bar    = document.getElementById(`dlbar-${idSafe}`);
    const meta   = document.getElementById(`dlmeta-${idSafe}`);
    if (!item) return;

    const { status = 'pending', percent = 0, speed = '', eta = '' } = info;

    item.className = `dl-item status-${status}`;
    bar.style.width = percent + '%';

    switch (status) {
      case 'pending':
        icon.textContent = '⏸';
        pctEl.textContent = '-';
        meta.innerHTML = '<span>待機中...</span>';
        break;
      case 'downloading':
        icon.innerHTML = '<span class="spinning">⟳</span>';
        pctEl.textContent = percent.toFixed(1) + '%';
        meta.innerHTML = [
          speed ? `<span>速度: ${esc(speed)}</span>` : '',
          eta   ? `<span>残り: ${esc(eta)}</span>`   : '',
        ].filter(Boolean).join('') || '<span>ダウンロード中...</span>';
        break;
      case 'done':
        icon.textContent = '✅';
        pctEl.textContent = '100%';
        meta.innerHTML = '<span style="color:var(--green)">完了</span>';
        bar.style.width = '100%';
        break;
      case 'error':
        icon.textContent = '❌';
        pctEl.textContent = 'エラー';
        meta.innerHTML = '<span style="color:var(--red)">ダウンロードに失敗しました</span>';
        break;
    }
  },

  async _startDownload() {
    try {
      const res = await fetch('/api/start', { method: 'POST' });
      const data = await res.json();
      if (data.error) {
        alert('ダウンロード開始エラー: ' + data.error);
        return;
      }
      state.dlTotal = data.total;
    } catch (e) {
      alert('通信エラー: ' + e.message);
      return;
    }

    App._connectSSE();
  },

  _connectSSE() {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }

    const es = new EventSource('/api/progress');
    state.eventSource = es;

    es.onmessage = (e) => {
      let data;
      try { data = JSON.parse(e.data); } catch { return; }

      if (data.type === 'state') {
        state.dlProgress = data.progress || {};
        for (const [url, info] of Object.entries(state.dlProgress)) {
          App._updateDlItem(url, info);
        }
        App._updateOverall();

      } else if (data.type === 'start') {
        state.dlTotal = data.total;

      } else if (data.type === 'progress') {
        const url = data.url;
        if (!state.dlProgress[url]) state.dlProgress[url] = {};
        Object.assign(state.dlProgress[url], data);
        App._updateDlItem(url, state.dlProgress[url]);
        App._updateOverall();

      } else if (data.type === 'complete') {
        App._updateOverall();
        es.close();
        state.eventSource = null;
      }
    };

    es.onerror = () => {
      es.close();
      if (state.step === 4) {
        setTimeout(() => App._connectSSE(), 3000);
      }
    };
  },

  // ----------------------------------------------------------
  // Shutdown
  // ----------------------------------------------------------

  async shutdown() {
    if (!confirm('アプリを終了しますか？\n（config.json と list.txt が削除されます）')) return;
    try {
      await fetch('/api/shutdown', { method: 'POST' });
    } catch {
      // Server shutting down — connection will be refused, that's expected
    }
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    document.body.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:center;min-height:100vh;flex-direction:column;gap:16px;background:#0d0d0d;color:#999;font-family:system-ui">
        <svg viewBox="0 0 24 24" width="48" height="48" fill="#333"><path d="M10.09 15.59L11.5 17l5-5-5-5-1.41 1.41L12.67 11H3v2h9.67l-2.58 2.59zM19 3H5c-1.11 0-2 .9-2 2v4h2V5h14v14H5v-4H3v4c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2z"/></svg>
        <div style="font-size:15px">サーバーが終了しました。このタブは閉じて構いません。</div>
      </div>`;
  },

  // ----------------------------------------------------------
  // Reset
  // ----------------------------------------------------------

  resetAll() {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    state.videos = [];
    state.folders = [];
    state.assignments = {};
    state.dlProgress = {};
    state.dlTotal = 0;
    state.format = 'mp4';
    state.quality = '1080p';

    document.getElementById('url-input').value = '';
    setStatus('', '');
    document.getElementById('video-grid').classList.add('hidden');
    document.getElementById('step1-actions').classList.add('hidden');
    document.getElementById('step4-actions').style.display = 'none';
    document.getElementById('dl-list').innerHTML = '';

    document.querySelectorAll('#format-group .opt-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.val === 'mp4'));
    document.querySelectorAll('#quality-group .opt-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.val === '1080p'));

    goToStep(1);
  },
};

// ============================================================
// Enter key on URL input
// ============================================================

document.getElementById('url-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') App.fetchVideos();
});

// ============================================================
// Initial render
// ============================================================

goToStep(1);
