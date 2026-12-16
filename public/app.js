'use strict';

/* ---------------------------------------------------------------------------
 * FileScope 前端：总览 / 目录树图 / 文件表 / 实时变化
 * ------------------------------------------------------------------------- */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const state = {
  status: null,
  path: '',
  listing: null,
  sortKey: 'size',
  sortDir: -1,
  scope: 'local',
  feed: [],
  reqToken: 0,
  lastAutoRefresh: 0,
  lastDriveHtml: '',
  tableRenderToken: 0,
  tableAppendTimer: null,
  feedInitialized: false,
  searchTimer: null,
  chartItems: [],
  modalKind: null,
  autostart: null,
  view3d: false,
  viewNeural: false,
  viewTree: false,
  network: null,
  processes: null,
  memory: null,
  lastAlertPid: null,
  lastProcAt: 0,
  usbFiles: {
    letter: '',
    page: 1,
    pageSize: 50,
    q: '',
    total: 0,
    items: [],
    token: 0,
    state: '',
    renderedSig: '',
  },
  history: {
    range: 24,
    points: [],
    drives: [],
    interval: 60,
    series: { total: true },
    hoverT: null,
    hoverIndex: -1,
  },
  platform: 'win32',
  osName: '',
  viewRequest: 0,
  lastRevealPath: '',
  lastRevealAt: 0,
  lastMiniDriveOpenPath: '',
  lastMiniDriveOpenAt: 0,
  bookmarks: [],
  recentDirs: [],
};

let interfaceMode = 'normal';
let modeDragValue = 1;
let modeDragging = false;
let serverUiMode = '';

function setServerUiMode(mode) {
  const next = mode === 'normal' ? 'normal' : 'mini';
  if (serverUiMode === next) return;
  serverUiMode = next;
  fetch('/api/ui-mode?mode=' + encodeURIComponent(next), { method: 'POST', cache: 'no-store', keepalive: true })
    .catch(() => { serverUiMode = ''; });
}

const viewState = {
  scale: 1,
  x: 0,
  y: 0,
  dragging: false,
  pointerId: null,
  button: 0,
  startX: 0,
  startY: 0,
  startPanX: 0,
  startPanY: 0,
  raf: 0,
};

const searchState = {
  phase: 'idle',
  query: '',
  results: [],
  token: 0,
  litPaths: new Set(),
  hoverPath: null,
  selectedPath: null,
  selectedItem: null,
  charge: null,
  revealTimer: 0,
  chargeTimer: 0,
  revealed: 0,
  rankVisible: false,
};

const treeState = {
  canvas: null,
  ctx: null,
  wrap: null,
  tip: null,
  nodes: new Map(),
  rootId: '__root__',
  loaded: false,
  loading: null,
  fetchedAt: 0,
  starLocal: null,
  starUsb: null,
  topFiles: [],
  modelVersion: 0,
  hover: null,
  width: 0,
  height: 0,
  dpr: 1,
  raf: 0,
  chargeRaf: 0,
  lastChargeAt: 0,
};

const chart = {
  canvas: null,
  ctx: null,
  rects: [],
  hover: null,
  wrap: null,
  items: [],
  view: { scale: 1, ox: 0, oy: 0, dragging: false, lastX: 0, lastY: 0, moved: false },
};

const PALETTE = [
  '#9beeff', '#8bffc0', '#ffd37a', '#c9a7ff', '#ff9fcf',
  '#8fb8ff', '#b6ffdd', '#ffb08a', '#a8f0ff', '#d7c4ff',
];
const driveColors = new Map();

const ICONS = {
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7.2A2.2 2.2 0 0 1 5.2 5h3.5l2 2.2h8.1A2.2 2.2 0 0 1 21 9.4v7.4a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 16.8z" fill="currentColor"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M6.5 2.5h7l4.5 4.5v14a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5 21V4a1.5 1.5 0 0 1 1.5-1.5z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M13.5 2.5V7H18" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  drive: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M6 9.5h7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="17" cy="15" r="1.3" fill="currentColor"/></svg>',
};

/* ------------------------------ 格式化 ------------------------------ */

function fmtBytes(n) {
  if (n === null || n === undefined || !isFinite(n)) return '—';
  if (n < 1024) return Math.round(n) + ' B';
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  const digits = v >= 100 ? 0 : v >= 10 ? 1 : 2;
  return v.toFixed(digits) + ' ' + units[i];
}

function fmtNum(n) {
  if (n === null || n === undefined || !isFinite(n)) return '—';
  return Number(n).toLocaleString('zh-CN');
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function fmtDateTime(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtClock(ms) {
  const d = new Date(ms || Date.now());
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function hexA(hex, alpha) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function driveColor(letter) {
  const key = String(letter || '?').slice(0, 2).toUpperCase();
  if (!driveColors.has(key)) {
    let h = 0;
    for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    driveColors.set(key, PALETTE[h % PALETTE.length]);
  }
  return driveColors.get(key);
}

/* ------------------------------ 路径 / 字号工具 ------------------------------ */

function slashPath(value) {
  return String(value == null ? '' : value).replace(/\\/g, '/');
}

function pathKey(value) {
  const raw = slashPath(value);
  if (raw === '/') return '/';
  return raw.replace(/\/+$/, '').toLowerCase();
}

function pathPrefixes(value) {
  const raw = slashPath(value);
  if (!raw) return [];
  const result = [];
  const winDrive = raw.match(/^([A-Za-z]:)(?:\/|$)/);
  if (winDrive) {
    const drive = winDrive[1].toLowerCase();
    result.push(drive);
    const rest = raw.slice(winDrive[0].length).split('/').filter(Boolean);
    let current = drive;
    for (const part of rest) {
      current += '/' + part;
      result.push(current.toLowerCase());
    }
    return result;
  }
  if (raw.startsWith('/')) {
    result.push('/');
    const parts = raw.split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
      current += '/' + part;
      result.push(current.toLowerCase());
    }
    return result;
  }
  const parts = raw.split('/').filter(Boolean);
  let current = '';
  for (const part of parts) {
    current = current ? current + '/' + part : part;
    result.push(current.toLowerCase());
  }
  return result;
}

function pathLabelParts(value) {
  const raw = slashPath(value);
  const winDrive = raw.match(/^([A-Za-z]:)(?:\/|$)/);
  if (winDrive) {
    const drive = winDrive[1].toUpperCase();
    const rest = raw.slice(winDrive[0].length).split('/').filter(Boolean);
    const names = [drive].concat(rest);
    return names.map((name, index) => ({
      name,
      path: index === 0 ? drive + '/' : drive + '/' + rest.slice(0, index).join('/'),
    }));
  }
  if (raw.startsWith('/')) {
    const rest = raw.split('/').filter(Boolean);
    const names = ['/'].concat(rest);
    return names.map((name, index) => ({
      name,
      path: index === 0 ? '/' : '/' + rest.slice(0, index).join('/'),
    }));
  }
  const parts = raw.split('/').filter(Boolean);
  return parts.map((name, index) => ({
    name,
    path: parts.slice(0, index + 1).join('/'),
  }));
}

function pathDepth(value) {
  return Math.max(0, pathPrefixes(value).length);
}

function pathInSet(prefixSet, value) {
  return prefixSet.has(pathKey(value));
}

const TEXT_SCALE_KEY = 'fs_text_scale';
const DEFAULT_TEXT_SCALE = 110;

function getTextScalePercent() {
  try {
    const raw = Number(localStorage.getItem(TEXT_SCALE_KEY));
    if (Number.isFinite(raw) && raw >= 90 && raw <= 120) return Math.round(raw);
  } catch {}
  return DEFAULT_TEXT_SCALE;
}

function applyTextScale(percent, persist) {
  const value = Math.max(90, Math.min(120, Math.round(Number(percent) || DEFAULT_TEXT_SCALE)));
  try {
    document.documentElement.style.setProperty('--text-scale', String(value / 100));
    if (persist) localStorage.setItem(TEXT_SCALE_KEY, String(value));
  } catch {}
  const label = $('#textSizeValue');
  if (label) label.textContent = value + '%';
  const range = $('#textSizeRange');
  if (range && Number(range.value) !== value) range.value = String(value);
  return value;
}

function within(child, parent) {
  const c = String(child || '').toLowerCase();
  const p = String(parent || '').toLowerCase().replace(/\\+$/, '');
  return c === p || c.startsWith(p + '\\');
}

function toast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  }, 3200);
}

/* ------------------------------ 文件浏览辅助 ------------------------------ */

function loadFileBrowserState() {
  try {
    const b = JSON.parse(localStorage.getItem(BOOKMARKS_KEY) || '[]');
    if (Array.isArray(b)) state.bookmarks = b.filter((x) => x && x.path).slice(0, 24);
  } catch {}
  try {
    const r = JSON.parse(localStorage.getItem(RECENT_DIRS_KEY) || '[]');
    if (Array.isArray(r)) state.recentDirs = r.filter((x) => x && x.path).slice(0, 12);
  } catch {}
}

function saveBookmarks() {
  try { localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(state.bookmarks)); } catch {}
}
function saveRecentDirs() {
  try { localStorage.setItem(RECENT_DIRS_KEY, JSON.stringify(state.recentDirs)); } catch {}
}

function currentDirName() {
  const L = state.listing;
  return (L && (L.name || L.path)) || state.path || '';
}

function addCurrentBookmark() {
  if (!state.path) {
    toast('请先进入一个目录，再收藏');
    return;
  }
  if (state.bookmarks.some((b) => b.path === state.path)) {
    toast('当前目录已经在收藏夹');
    return;
  }
  state.bookmarks.unshift({
    path: state.path,
    name: currentDirName(),
    scope: state.scope,
  });
  state.bookmarks = state.bookmarks.slice(0, 24);
  saveBookmarks();
  renderBookmarks();
  toast('已收藏当前目录');
}

function removeBookmark(path) {
  state.bookmarks = state.bookmarks.filter((b) => b.path !== path);
  saveBookmarks();
  renderBookmarks();
}

function trackRecentDir() {
  if (!state.path) return;
  const item = { path: state.path, name: currentDirName(), scope: state.scope };
  state.recentDirs = [item, ...state.recentDirs.filter((r) => r.path !== item.path)].slice(0, 12);
  saveRecentDirs();
  renderRecentDirs();
}

function clearRecentDirs() {
  state.recentDirs = [];
  saveRecentDirs();
  renderRecentDirs();
  toast('最近访问目录已清空');
}

function renderBookmarks() {
  const box = $('#bookmarksList');
  if (!box) return;
  if (!state.bookmarks.length) {
    box.innerHTML = '<div class="browser-empty">还没有收藏目录。进入目录后点“收藏当前”。</div>';
    return;
  }
  box.innerHTML = state.bookmarks.map((b) => `
    <div class="browser-row" data-bookmark-path="${esc(b.path)}" title="${esc(b.path)}">
      <span class="bi">★</span>
      <span class="bn"><b>${esc(b.name || b.path)}</b><small>${esc(b.path)}</small></span>
      <button class="bx" type="button" data-bookmark-remove="${esc(b.path)}" title="取消收藏">✕</button>
    </div>`).join('');
}

function renderRecentDirs() {
  const box = $('#recentDirsList');
  if (!box) return;
  if (!state.recentDirs.length) {
    box.innerHTML = '<div class="browser-empty">进入过的目录会出现在这里。</div>';
    return;
  }
  box.innerHTML = state.recentDirs.map((r) => `
    <button class="browser-row" type="button" data-recent-path="${esc(r.path)}" title="${esc(r.path)}">
      <span class="bi">↺</span>
      <span class="bn"><b>${esc(r.name || r.path)}</b><small>${esc(r.path)}</small></span>
    </button>`).join('');
}

/* ------------------------------ 模块系统 ------------------------------ */

const MODULE_DEFS = [
  { id: 'net', name: '网络吞吐' },
  { id: 'appmem', name: '本软件内存' },
  { id: 'sysmem', name: '系统运行内存' },
  { id: 'proc', name: '占用运行内存最多的软件' },
  { id: 'usbstat', name: '外部 U 盘状态' },
  { id: 'drives', name: '本地磁盘' },
  { id: 'usbside', name: '外部 U 盘' },
  { id: 'feed', name: '实时变化' },
  { id: 'bookmarks', name: '收藏夹' },
  { id: 'recentdirs', name: '最近访问目录' },
  { id: 'viz', name: '磁盘总览 / 2D / 3D / 星图' },
  { id: 'table', name: '文件列表' },
  { id: 'process', name: '进程内存排行' },
  { id: 'topdirs', name: '占用空间最大的文件夹' },
  { id: 'largest', name: '最大文件' },
  { id: 'types', name: '文件类型排行' },
  { id: 'recent', name: '最近修改的文件' },
  { id: 'age', name: '文件年龄分布' },
  { id: 'size', name: '文件大小分布' },
  { id: 'empty', name: '空文件夹' },
  { id: 'old', name: '旧的大文件' },
  { id: 'junk', name: '临时与缓存文件' },
  { id: 'capacity', name: '磁盘使用率' },
  { id: 'index', name: '索引状态' },
  { id: 'activity', name: '文件监控活动' },
  { id: 'watch', name: '监控目录状态' },
  { id: 'tree', name: '目录树' },
  { id: 'fileinfo', name: '当前目录信息' },
  { id: 'usbfiles', name: '外部 U 盘文件' },
];
const MODULE_STORAGE_KEY = 'fs_module_layout_v1.8.0';
const BOOKMARKS_KEY = 'fs_bookmarks_v1';
const RECENT_DIRS_KEY = 'fs_recent_dirs_v1';
const DEFAULT_APPLIED_MODULES = new Set([
  'net', 'appmem', 'sysmem', 'proc', 'usbstat',
  'drives', 'usbside', 'feed',
  'viz', 'table', 'process', 'usbfiles',
]);
const EDIT_LAYOUT_BTN_HTML = '<svg viewBox="0 0 24 24"><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>编辑模块';
const moduleUI = {
  initialized: false,
  edit: false,
  freeform: false,
  entries: new Map(),
  drag: null,
  layoutDirty: false,
  contentHeight: 0,
  lastW: 0,
  lastH: 0,
};

function moduleEntry(id) {
  return moduleUI.entries.get(id) || null;
}

function moduleEl(id) {
  const entry = moduleEntry(id);
  return entry ? entry.el : null;
}

function moduleAppliedEntries() {
  return [...moduleUI.entries.values()].filter((e) => e.applied && !e.docked && e.el);
}

function clearSavedModuleLayoutsForLaunch() {
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith('fs_module_layout_')) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {}
}

function setupModuleLayout() {
  if (moduleUI.initialized) return;
  moduleUI.initialized = true;

  for (const def of MODULE_DEFS) {
    const el = document.querySelector(`[data-module-id="${def.id}"]`);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    moduleUI.entries.set(def.id, {
      id: def.id,
      name: def.name,
      el,
      applied: true,
      docked: false,
      homeParent: el.parentElement,
      homeNext: el.nextElementSibling,
      homeStyle: el.getAttribute('style') || '',
      rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      defaultRect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
    });
  }
  moduleUI.lastW = window.innerWidth;
  moduleUI.lastH = window.innerHeight;
  updateWorkspaceHeight();

  const saved = loadModuleLayout();
  if (saved) applyModuleLayout(saved);
  else applyDefaultModuleState();
  updateWorkspaceHeight();

  $('#btnEditModules').addEventListener('click', () => {
    if (moduleUI.edit) exitModuleEdit();
    else enterModuleEdit();
  });
  $('#btnDoneEdit').addEventListener('click', exitModuleEdit);
  $('#btnAllModules').addEventListener('click', openAllModules);
  $('#btnRequestModule').addEventListener('click', openRequestModule);
  $('#btnResetLayout').addEventListener('click', resetModuleLayout);
  $('#modalBody').addEventListener('click', onModuleModalClick);
  window.addEventListener('resize', scaleModulesToViewport);
  if (window.ResizeObserver) {
    new ResizeObserver(() => scaleModulesToViewport()).observe($('#moduleLayer'));
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && moduleUI.edit && !$('#modal').classList.contains('hidden')) {
      return;
    }
    if (e.key === 'Escape' && moduleUI.edit) exitModuleEdit();
  });
}

function loadModuleLayout() {
  try {
    const raw = JSON.parse(localStorage.getItem(MODULE_STORAGE_KEY) || 'null');
    if (!raw || !raw.modules) return null;
    return raw;
  } catch {
    return null;
  }
}

function saveModuleLayout() {
  try {
    const modules = {};
    for (const entry of moduleUI.entries.values()) {
      modules[entry.id] = {
        x: Math.round(entry.rect.x),
        y: Math.round(entry.rect.y),
        w: Math.round(entry.rect.w),
        h: Math.round(entry.rect.h),
        applied: !!entry.applied,
        docked: !!entry.docked,
      };
    }
    localStorage.setItem(MODULE_STORAGE_KEY, JSON.stringify({ version: 2, modules }));
    moduleUI.layoutDirty = false;
  } catch {}
}

function applyModuleLayout(saved) {
  for (const entry of moduleUI.entries.values()) {
    const m = saved.modules[entry.id];
    if (!m) continue;
    if (Number.isFinite(m.w) && Number.isFinite(m.h)) {
      entry.rect = { x: Number(m.x) || 0, y: Number(m.y) || 0, w: Number(m.w) || entry.rect.w, h: Number(m.h) || entry.rect.h };
    }
    entry.applied = m.applied !== false;
    entry.docked = !!m.docked;
  }
  updateWorkspaceHeight();
  const hasApplied = [...moduleUI.entries.values()].some((e) => e.applied);  if (!hasApplied) {
    // 全部卸载时仍然保留自由布局，用户可重新从模块仓库应用。
  }
  activateFreeform();
  for (const entry of moduleUI.entries.values()) {
    if (!entry.applied) {
      $('#moduleVault').appendChild(entry.el);
      entry.el.classList.add('module-vaulted');
      removeModuleEditChrome(entry);
    } else if (entry.docked) {
      $('#moduleVault').appendChild(entry.el);
      entry.el.classList.add('module-vaulted');
      removeModuleEditChrome(entry);
    } else {
      ensureLayerEntry(entry);
      clampEntryRect(entry);
      applyEntryRect(entry);
    }
  }
  updateWorkspaceHeight();
  renderModuleDock();
}

function applyDefaultModuleState() {
  for (const entry of moduleUI.entries.values()) {
    entry.applied = DEFAULT_APPLIED_MODULES.has(entry.id);
    entry.docked = false;
    removeModuleEditChrome(entry);
    entry.el.classList.remove('module-detached', 'dragging');
    if (entry.applied) {
      entry.el.classList.remove('module-vaulted');
    } else {
      entry.el.classList.add('module-vaulted');
      $('#moduleVault').appendChild(entry.el);
    }
  }
}

function activateFreeform() {
  if (moduleUI.freeform) return;  moduleUI.freeform = true;
  moduleUI.lastW = window.innerWidth;
  moduleUI.lastH = window.innerHeight;
  document.body.classList.add('module-freeform');
  $('#moduleLayer').classList.remove('hidden');
  for (const entry of moduleUI.entries.values()) {
    if (entry.applied && !entry.docked) {
      ensureLayerEntry(entry);
      clampEntryRect(entry);
      applyEntryRect(entry);
    }
  }
  updateWorkspaceHeight();
}

function ensureLayerEntry(entry) {
  const layer = $('#moduleLayer');
  if (entry.el.parentElement !== layer) layer.appendChild(entry.el);
  entry.el.classList.add('module-detached');
  entry.el.classList.remove('module-vaulted');
  entry.el.hidden = false;
}

function applyEntryRect(entry) {
  const el = entry.el;
  if (!el) return;
  el.style.position = 'absolute';
  el.style.left = entry.rect.x + 'px';
  el.style.top = entry.rect.y + 'px';
  el.style.width = entry.rect.w + 'px';
  el.style.height = entry.rect.h + 'px';
}

function clampEntryRect(entry) {
  const minW = entry.id === 'viz' ? 360 : 220;
  const minH = entry.id === 'viz' ? 220 : 80;
  const maxW = Math.max(minW, window.innerWidth - 16);
  const maxH = Math.max(minH, window.innerHeight - 16);
  const maxY = Math.max(window.innerHeight, moduleUI.contentHeight || 0);
  entry.rect.w = Math.max(minW, Math.min(maxW, entry.rect.w));
  entry.rect.h = Math.max(minH, Math.min(maxH, entry.rect.h));
  entry.rect.x = Math.max(4, Math.min(window.innerWidth - entry.rect.w - 4, entry.rect.x));
  entry.rect.y = Math.max(4, Math.min(maxY - entry.rect.h - 4, entry.rect.y));
}

function updateWorkspaceHeight() {
  let maxBottom = window.innerHeight;
  for (const entry of moduleUI.entries.values()) {
    if (!entry.applied || entry.docked) continue;
    maxBottom = Math.max(maxBottom, entry.rect.y + entry.rect.h + 40);
  }
  moduleUI.contentHeight = maxBottom;
}

function scaleModulesToViewport() {
  if (!moduleUI.freeform) return;
  if (document.body.classList.contains('mini-mode')) return;
  const nw = window.innerWidth;
  const nh = window.innerHeight;
  const ow = moduleUI.lastW || nw;
  const oh = moduleUI.lastH || nh;
  if (ow === nw && oh === nh) return;
  const sx = nw / ow;
  const sy = nh / oh;
  moduleUI.contentHeight = Math.max(nh, (moduleUI.contentHeight || nh) * sy);
  for (const entry of moduleUI.entries.values()) {
    if (!entry.applied || entry.docked) continue;
    entry.rect.x *= sx;
    entry.rect.w *= sx;
    entry.rect.y *= sy;
    entry.rect.h *= sy;
    clampEntryRect(entry);
    applyEntryRect(entry);
  }
  moduleUI.lastW = nw;
  moduleUI.lastH = nh;
  updateWorkspaceHeight();
  saveModuleLayout();
}

function resetModuleLayout() {
  if (moduleUI.edit) exitModuleEdit();
  hideSnapPreview();
  for (const entry of moduleUI.entries.values()) {
    removeModuleEditChrome(entry);
    entry.el.classList.remove('module-detached', 'module-vaulted');
    if (entry.homeStyle) entry.el.setAttribute('style', entry.homeStyle);
    else entry.el.removeAttribute('style');
    if (entry.homeParent) {
      const next = entry.homeNext && entry.homeNext.parentElement === entry.homeParent
        ? entry.homeNext
        : null;
      entry.homeParent.insertBefore(entry.el, next);
    }
    entry.applied = true;
    entry.docked = false;
  }
  applyDefaultModuleState();
  moduleUI.edit = false;
  moduleUI.freeform = false;
  moduleUI.contentHeight = 0;
  document.body.classList.remove('module-freeform', 'module-edit-mode');
  $('#moduleLayer').classList.add('hidden');
  $('#moduleEditBar').classList.add('hidden');
  $('#moduleDock').classList.add('hidden');
  $('#btnEditModules').innerHTML = EDIT_LAYOUT_BTN_HTML;
  try { localStorage.removeItem(MODULE_STORAGE_KEY); } catch {}
  requestAnimationFrame(() => {
    renderChart();
    renderTable();
  });
  toast('已恢复默认布局');
}

function layerScroll() {
  const layer = $('#moduleLayer');
  return { x: layer ? layer.scrollLeft : 0, y: layer ? layer.scrollTop : 0 };
}

function enterModuleEdit() {
  if (moduleUI.edit) return;
  if (document.body.classList.contains('view-mode')) exitViewMode();
  if (!moduleUI.freeform) {
    for (const entry of moduleUI.entries.values()) {
      const r = entry.el.getBoundingClientRect();
      entry.rect = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
      entry.defaultRect = { ...entry.rect };
    }
    updateWorkspaceHeight();
    activateFreeform();
    for (const entry of moduleUI.entries.values()) {
      if (!entry.applied) {
        $('#moduleVault').appendChild(entry.el);
      } else if (entry.docked) {
        $('#moduleVault').appendChild(entry.el);
      } else {
        ensureLayerEntry(entry);
        clampEntryRect(entry);
        applyEntryRect(entry);
      }
    }
  }
  moduleUI.edit = true;
  moduleUI.lastW = window.innerWidth;
  moduleUI.lastH = window.innerHeight;
  document.body.classList.add('module-edit-mode');
  $('#moduleEditBar').classList.remove('hidden');
  $('#btnEditModules').innerHTML = '完成模块编辑';
  for (const entry of moduleUI.entries.values()) addModuleEditChrome(entry);
  renderModuleDock();
  saveModuleLayout();
  interfaceMode = 'edit';
  syncModeUI();
}

function exitModuleEdit() {
  if (!moduleUI.edit) return;
  moduleUI.edit = false;
  document.body.classList.remove('module-edit-mode');
  $('#moduleEditBar').classList.add('hidden');
  if (!moduleUI.entries.size || ![...moduleUI.entries.values()].some((e) => e.docked)) {
    $('#moduleDock').classList.add('hidden');
  }
  $('#btnEditModules').innerHTML = EDIT_LAYOUT_BTN_HTML;
  hideSnapPreview();
  for (const entry of moduleUI.entries.values()) removeModuleEditChrome(entry);
  updateWorkspaceHeight();
  if (moduleUI.freeform) saveModuleLayout();
  if (interfaceMode === 'edit') interfaceMode = 'normal';
  syncModeUI();
}

function addModuleEditChrome(entry) {
  if (!entry.applied || entry.docked) return;
  const el = entry.el;
  if (el.querySelector(':scope > .module-edit-overlay')) return;
  const overlay = document.createElement('div');
  overlay.className = 'module-edit-overlay';
  overlay.innerHTML = `<span class="module-edit-name">${esc(entry.name)}</span><span class="module-edit-size"></span>`;
  overlay.addEventListener('pointerdown', (e) => beginEntryDrag(entry, e, 'move'));
  el.appendChild(overlay);
  const handle = document.createElement('div');
  handle.className = 'module-resize-handle';
  handle.title = '拖动缩放';
  handle.addEventListener('pointerdown', (e) => beginEntryDrag(entry, e, 'resize'));
  el.appendChild(handle);
  updateEntryChrome(entry);
}

function removeModuleEditChrome(entry) {
  const el = entry.el;
  if (!el) return;
  el.querySelectorAll(':scope > .module-edit-overlay, :scope > .module-resize-handle').forEach((n) => n.remove());
}

function updateEntryChrome(entry) {
  const size = entry.el && entry.el.querySelector(':scope > .module-edit-overlay .module-edit-size');
  if (size) size.textContent = `${Math.round(entry.rect.w)} × ${Math.round(entry.rect.h)}`;
}

function beginEntryDrag(entry, e, mode) {
  if (!moduleUI.edit || !entry.applied || entry.docked) return;
  if (e.button !== undefined && e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  hideSnapPreview();
  const sc = layerScroll();
  const startX = e.clientX + sc.x;
  const startY = e.clientY + sc.y;
  const orig = { ...entry.rect };
  moduleUI.drag = { entry, mode, startX, startY, orig, pointerId: e.pointerId };
  entry.el.classList.add('dragging');
  document.addEventListener('pointermove', onModulePointerMove);
  document.addEventListener('pointerup', onModulePointerUp, { once: true });
  document.addEventListener('pointercancel', onModulePointerUp, { once: true });
}

function onModulePointerMove(e) {
  const drag = moduleUI.drag;
  if (!drag) return;
  const { entry, mode, startX, startY, orig } = drag;
  if (mode === 'resize') {
    const rs = layerScroll();
    entry.rect.w = Math.max(entry.id === 'viz' ? 360 : 220, orig.w + (e.clientX + rs.x) - startX);
    entry.rect.h = Math.max(entry.id === 'viz' ? 220 : 110, orig.h + (e.clientY + rs.y) - startY);
    clampEntryRect(entry);
    applyEntryRect(entry);
    updateWorkspaceHeight();
    updateEntryChrome(entry);
    return;
  }
  const sc = layerScroll();
  let x = orig.x + (e.clientX + sc.x) - startX;
  let y = orig.y + (e.clientY + sc.y) - startY;
  entry.rect.x = x;
  entry.rect.y = y;
  clampEntryRect(entry);
  applyEntryRect(entry);
  updateEntryChrome(entry);
  const snap = findModuleSnap(entry);
  if (snap) showSnapPreview(snap);
  else hideSnapPreview();
  drag.snap = snap;
}

function onModulePointerUp() {
  const drag = moduleUI.drag;
  if (!drag) return;
  const { entry } = drag;
  entry.el.classList.remove('dragging');
  if (drag.mode === 'move' && drag.snap) {
    entry.rect.x = drag.snap.x;
    entry.rect.y = drag.snap.y;
    clampEntryRect(entry);
    applyEntryRect(entry);
  }
  hideSnapPreview();
  moduleUI.drag = null;
  document.removeEventListener('pointermove', onModulePointerMove);
  updateWorkspaceHeight();
  saveModuleLayout();
  updateEntryChrome(entry);
}

function findModuleSnap(entry) {
  const SNAP = 16;
  const r = entry.rect;
  let bestX = null;
  let bestY = null;
  const considerX = (value, target) => {
    const d = Math.abs(r.x - value);
    if (d <= SNAP && (!bestX || d < bestX.d)) bestX = { value, d, target };
  };
  const considerY = (value, target) => {
    const d = Math.abs(r.y - value);
    if (d <= SNAP && (!bestY || d < bestY.d)) bestY = { value, d, target };
  };
  for (const other of moduleAppliedEntries()) {
    if (other === entry || other.docked) continue;
    const o = other.rect;
    // 右边贴左边、左边贴右边
    considerX(o.x - r.w, other);
    considerX(o.x + o.w, other);
    // 左/右边缘对齐
    considerX(o.x, other);
    considerX(o.x + o.w - r.w, other);
    // 下边贴上边、上边贴下边
    considerY(o.y - r.h, other);
    considerY(o.y + o.h, other);
    considerY(o.y, other);
    considerY(o.y + o.h - r.h, other);
  }
  const vw = window.innerWidth;
  const vh = Math.max(window.innerHeight, moduleUI.contentHeight || 0);
  considerX(4, null);
  considerX(vw - r.w - 4, null);
  considerY(4, null);
  considerY(vh - r.h - 4, null);
  if (!bestX && !bestY) return null;
  return {
    x: bestX ? bestX.value : r.x,
    y: bestY ? bestY.value : r.y,
    w: r.w,
    h: r.h,
  };
}

function showSnapPreview(rect) {
  const el = $('#snapPreview');
  const sc = layerScroll();
  el.classList.remove('hidden');
  el.style.left = Math.round(rect.x - sc.x) + 'px';
  el.style.top = Math.round(rect.y - sc.y) + 'px';
  el.style.width = Math.round(rect.w) + 'px';
  el.style.height = Math.round(rect.h) + 'px';
}

function hideSnapPreview() {
  $('#snapPreview').classList.add('hidden');
}

function beginDockDrag(entry, e) {
  if (!entry.applied || !entry.docked) return;
  e.preventDefault();
  e.stopPropagation();
  entry.docked = false;
  ensureLayerEntry(entry);
  entry.rect.w = entry.rect.w || entry.defaultRect.w;
  entry.rect.h = entry.rect.h || entry.defaultRect.h;
  const sc = layerScroll();
  entry.rect.x = Math.max(8, e.clientX + sc.x - entry.rect.w / 2);
  entry.rect.y = Math.max(8, e.clientY + sc.y - 28);
  clampEntryRect(entry);
  applyEntryRect(entry);
  addModuleEditChrome(entry);
  if (!moduleUI.edit) enterModuleEdit();
  moduleUI.drag = {
    entry,
    mode: 'move',
    startX: e.clientX,
    startY: e.clientY,
    orig: { ...entry.rect },
    fromDock: true,
  };
  entry.el.classList.add('dragging');
  renderModuleDock();
  document.addEventListener('pointermove', onModulePointerMove);
  document.addEventListener('pointerup', onDockDrop, { once: true });
  document.addEventListener('pointercancel', onDockDrop, { once: true });
}

function onDockDrop(e) {
  const drag = moduleUI.drag;
  document.removeEventListener('pointermove', onModulePointerMove);
  hideSnapPreview();
  if (!drag) return;
  const entry = drag.entry;
  entry.el.classList.remove('dragging');
  const dockRect = $('#moduleDock').getBoundingClientRect();
  const overDock = e.clientX >= dockRect.left && e.clientX <= dockRect.right && e.clientY >= dockRect.top && e.clientY <= dockRect.bottom;
  if (overDock || !moduleUI.edit) {
    entry.docked = true;
    $('#moduleVault').appendChild(entry.el);
    entry.el.classList.add('module-vaulted');
    removeModuleEditChrome(entry);
  } else {
    entry.docked = false;
    if (drag.snap) {
      entry.rect.x = drag.snap.x;
      entry.rect.y = drag.snap.y;
    }
    clampEntryRect(entry);
    applyEntryRect(entry);
  }
  moduleUI.drag = null;
  updateWorkspaceHeight();
  saveModuleLayout();
  renderModuleDock();
}

function renderModuleDock() {
  const dock = $('#moduleDock');
  if (!dock) return;
  const docked = [...moduleUI.entries.values()].filter((e) => e.applied && e.docked);
  const grid = $('#moduleDockGrid');
  if (!grid) return;
  if (!moduleUI.edit && !docked.length) {
    dock.classList.add('hidden');
    return;
  }
  dock.classList.remove('hidden');
  if (!docked.length) {
    dock.classList.add('empty');
    grid.innerHTML = '';
    return;
  }
  dock.classList.remove('empty');
  grid.innerHTML = docked.map((entry) => `
    <div class="module-dock-card" data-module-dock="${esc(entry.id)}" title="拖出虚线框放置：${esc(entry.name)}">
      <div class="module-dock-thumb">${modulePreviewHtml(entry, true)}</div>
      <div class="module-dock-meta"><b>${esc(entry.name)}</b><span>待放置 · 拖动</span></div>
    </div>`).join('');
  grid.querySelectorAll('[data-module-dock]').forEach((card) => {
    const entry = moduleEntry(card.dataset.moduleDock);
    if (!entry) return;
    card.addEventListener('pointerdown', (e) => beginDockDrag(entry, e));
  });
}

function modulePreviewHtml(entry, small = false) {
  const rect = entry.rect || entry.defaultRect;
  const clone = entry.el.cloneNode(true);
  clone.removeAttribute('id');
  clone.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  clone.querySelectorAll('.module-edit-overlay, .module-resize-handle').forEach((n) => n.remove());
  clone.classList.remove('module-detached', 'dragging', 'hidden', 'module-vaulted');
  clone.classList.add('module-preview-clone');
  clone.style.left = '0px';
  clone.style.top = '0px';
  clone.style.right = 'auto';
  clone.style.bottom = 'auto';
  clone.style.width = Math.max(120, Math.round(rect.w)) + 'px';
  clone.style.height = Math.max(70, Math.round(rect.h)) + 'px';
  clone.querySelectorAll('.file-table tbody tr').forEach((tr, i) => { if (i > 16) tr.remove(); });
  clone.querySelectorAll('.proc-list > *').forEach((n, i) => { if (i > 8) n.remove(); });
  clone.querySelectorAll('.feed > *').forEach((n, i) => { if (i > 8) n.remove(); });
  if (small) clone.style.transform = 'scale(0.2)';
  return `<div class="module-preview-shell" data-preview-w="${rect.w}" data-preview-h="${rect.h}">${clone.outerHTML}</div>`;
}

function preparePreviewCanvases() {
  requestAnimationFrame(() => {
    $$('.module-preview-shell').forEach((shell) => {
      const source = shell.dataset.moduleSource;
      if (!source) return;
      const entry = moduleEntry(source);
      const clone = shell.querySelector('.module-preview-clone');
      if (!entry || !clone) return;
      const srcCanvases = entry.el.querySelectorAll('canvas');
      const dstCanvases = clone.querySelectorAll('canvas');
      srcCanvases.forEach((src, i) => {
        const dst = dstCanvases[i];
        if (!dst || !src.width || !src.height) return;
        dst.width = src.width;
        dst.height = src.height;
        try { dst.getContext('2d').drawImage(src, 0, 0); } catch {}
      });
      const shellRect = shell.getBoundingClientRect();
      const scale = Math.min(
        shellRect.width / Math.max(1, Number(shell.dataset.previewW)),
        shellRect.height / Math.max(1, Number(shell.dataset.previewH))
      );
      clone.style.transform = `scale(${Math.max(0.05, scale)})`;
    });
  });
}

function openAllModules() {
  if (!moduleUI.freeform) {
    enterModuleEdit();
  }
  const unapplied = [...moduleUI.entries.values()].filter((e) => !e.applied);
  const cards = [...moduleUI.entries.values()].map((entry) => {
    const applied = entry.applied;
    const status = applied ? 'applied' : 'unapplied';
    return `
      <div class="module-gallery-card ${applied ? '' : 'packed'}" data-module-card="${esc(entry.id)}">
        <div class="module-thumb" data-module-preview="${esc(entry.id)}">${modulePreviewHtml(entry)}${applied ? '' : '<span class="module-pack-tag">压缩包</span>'}</div>
        <div class="module-gallery-meta">
          <span class="module-gallery-name">${esc(entry.name)}</span>
          <button type="button" class="module-status ${status}" data-module-status="${esc(entry.id)}">${applied ? '已应用' : '应用'}</button>
        </div>
      </div>`;
  }).join('');
  const folder = `
    <div class="module-pack-folder">
      <h3>模块仓库 / 压缩包</h3>
      <p>${unapplied.length ? '已卸载或未应用的模块以压缩包形式存放：' + unapplied.map((e) => esc(e.name)).join('、') : '当前所有带标题模块都已应用，暂无压缩包。'}</p>
    </div>`;
  openModal(
    '所有模块',
    '点击状态块应用或卸载模块；卸载后模块会压缩并放回模块仓库',
    `<p class="module-gallery-note">截图来自当前软件的真实面板。已应用状态块为绿色，鼠标移上去会变红显示“卸载”。</p>
     <div class="module-gallery">${cards}</div>${folder}`,
    'module-gallery'
  );
  preparePreviewCanvases();
  $$('#modalBody [data-module-preview]').forEach((thumb) => {
    const entry = moduleEntry(thumb.dataset.modulePreview);
    const shell = thumb.querySelector('.module-preview-shell');
    if (shell && entry) shell.dataset.moduleSource = entry.id;
  });
  $$('#modalBody [data-module-status]').forEach((btn) => {
    const entry = moduleEntry(btn.dataset.moduleStatus);
    if (!entry || !entry.applied) return;
    btn.addEventListener('mouseenter', () => { btn.textContent = '卸载'; });
    btn.addEventListener('mouseleave', () => { btn.textContent = '已应用'; });
  });
  preparePreviewCanvases();
}

function onModuleModalClick(e) {
  const status = e.target.closest('[data-module-status]');
  if (status) {
    const entry = moduleEntry(status.dataset.moduleStatus);
    if (!entry) return;
    if (entry.applied) openUninstallConfirm(entry);
    else applyModule(entry);
    return;
  }
  const applyAll = e.target.closest('[data-module-apply]');
  if (applyAll) {
    const entry = moduleEntry(applyAll.dataset.moduleApply);
    if (entry) applyModule(entry);
    return;
  }
  const confirmYes = e.target.closest('[data-module-uninstall-yes]');
  if (confirmYes) {
    const entry = moduleEntry(confirmYes.dataset.moduleUninstallYes);
    if (entry) {
      uninstallModule(entry);
      closeModal();
      openAllModules();
    }
    return;
  }
  const confirmNo = e.target.closest('[data-module-uninstall-no]');
  if (confirmNo) {
    openAllModules();
  }
}

function openUninstallConfirm(entry) {
  openModal(
    '卸载模块',
    '模块会被压缩并放回模块仓库',
    `<div class="confirm-module">
      <p>确定要卸载 <b>${esc(entry.name)}</b> 吗？<br>卸载后它会从界面移除，以压缩包状态保存在模块仓库；需要时可以再次应用。</p>
      <div class="confirm-module-actions">
        <button type="button" class="danger" data-module-uninstall-yes="${esc(entry.id)}">是，卸载</button>
        <button type="button" data-module-uninstall-no="${esc(entry.id)}">否，返回</button>
      </div>
    </div>`,
    'module-confirm'
  );
}

function applyModule(entry) {
  entry.applied = true;
  entry.docked = true;
  $('#moduleVault').appendChild(entry.el);
  entry.el.classList.add('module-vaulted');
  removeModuleEditChrome(entry);
  if (!moduleUI.freeform) activateFreeform();
  moduleUI.edit = true;
  moduleUI.lastW = window.innerWidth;
  moduleUI.lastH = window.innerHeight;
  document.body.classList.add('module-edit-mode');
  $('#moduleEditBar').classList.remove('hidden');
  $('#moduleDock').classList.remove('hidden');
  $('#btnEditModules').innerHTML = '完成模块编辑';
  renderModuleDock();
  saveModuleLayout();
  toast(`${entry.name} 已装入虚线框，拖出后放置`);
  openAllModules();
}

function uninstallModule(entry) {
  entry.applied = false;
  entry.docked = false;
  removeModuleEditChrome(entry);
  $('#moduleVault').appendChild(entry.el);
  entry.el.classList.add('module-vaulted');
  renderModuleDock();
  saveModuleLayout();
  toast(`${entry.name} 已卸载并放回模块仓库`);
}

function openRequestModule() {
  openModal(
    '没有想要的模块？',
    '描述越详细，越容易被理解',
    `<div class="request-module-card">
      <p>没有想要的模块？直接说出来，描述越详细越好<br>
      （<a href="https://github.com/afegar/FileScope" target="_blank" rel="noopener">https://github.com/afegar/FileScope</a>）<br>
      不过，作者可能很久才会更新，甚至可能一直不更新。</p>
    </div>`,
    'request-module'
  );
}


function init() {
  // 每次启动都使用默认布局，避免上次保存的模块位置/卸载状态影响本次打开。
  clearSavedModuleLayoutsForLaunch();
  const startupMini = new URLSearchParams(location.search).get('mini') === '1';
  setServerUiMode(startupMini ? 'mini' : 'normal');
  applyTextScale(getTextScalePercent(), false);
  chart.canvas = $('#treemap');
  chart.wrap = $('#canvasWrap');
  chart.ctx = chart.canvas.getContext('2d');

  SoundFX.init();
  loadFileBrowserState();
  bindUI();
  setupModeUI();
  setupChart();
  setup3D();
  setupUsb3D();
  setupNeural();
  setupTree();
  setupAmbient();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopAmbient();
      if (neural.visible) stopNeural();
      if (three.visible) stop3D();
    } else if (!document.body.classList.contains('mini-mode')) {
      startAmbient();
      if (state.viewNeural) startNeural();
      if (state.view3d) start3D();
    }
  });
  setupAiNotice();
  bindTelemetry();
  setupHints();
  setupModuleLayout();
  refreshMemory();
  setInterval(refreshMemory, 3000);
  loadTopDirs();
  setInterval(loadTopDirs, 12000);
  loadRankPanels();
  setInterval(loadRankPanels, 15000);
  loadInsights();
  setInterval(loadInsights, 20000);
  runBoot();
  if (startupMini) setMiniMode(true);

  const savedMode = localStorage.getItem('fs_view_mode') || (localStorage.getItem('fs_view3d') === '1' ? '3d' : '2d');
  if (savedMode === '3d' || savedMode === 'neural' || savedMode === 'tree') {
    let waited = 0;
    const timer = setInterval(() => {
      waited += 1;
      if (state.view3d || state.viewNeural || state.viewTree) {
        clearInterval(timer);
        return;
      }
      if (state.status && !state.status.scanning) {
        clearInterval(timer);
        setViewMode(savedMode);
      } else if (waited > 120) {
        clearInterval(timer);
      }
    }, 1000);
  }

  connectSSE();
  loadDir('');
  setInterval(tick, 1000);
}

function bindUI() {
  $('#btnMini').addEventListener('click', () => setMiniMode(true));
  $('#btnMiniRestore').addEventListener('click', () => setMiniMode(false));
  const miniPanel = $('#miniPanel');
  if (miniPanel) {
    const openDriveCard = (card) => {
      if (!card) return;
      const path = card.dataset.drivePath;
      if (!path) return;
      const now = Date.now();
      if (state.lastMiniDriveOpenPath === path && now - (state.lastMiniDriveOpenAt || 0) < 900) return;
      state.lastMiniDriveOpenPath = path;
      state.lastMiniDriveOpenAt = now;
      openPath(path);
    };
    miniPanel.addEventListener('click', (e) => {
      openDriveCard(e.target.closest('.mini-drive[data-drive-path]'));
    });
    miniPanel.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('.mini-drive[data-drive-path]');
      if (!card) return;
      e.preventDefault();
      openDriveCard(card);
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.body.classList.contains('mini-mode')) setMiniMode(false);
    if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'f') {
      e.preventDefault();
      if (document.body.classList.contains('view-mode')) return;
      const box = $('#search');
      if (box) {
        box.focus();
        box.select();
      }
    }
    if (e.ctrlKey && (e.key === 'm' || e.key === 'M')) {
      e.preventDefault();
      setMiniMode(!document.body.classList.contains('mini-mode'));
    }
  });
  $('#driveList').addEventListener('click', (e) => {
    const card = e.target.closest('.drive-card');
    if (!card) return;
    state.scope = 'local';
    updateScopeTabs();
    loadDir(card.dataset.path);
  });

  $('#breadcrumb').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-path]');
    if (!btn) return;
    loadDir(btn.dataset.path);
  });

  $('#tableBody').addEventListener('click', (e) => {
    const tr = e.target.closest('tr');
    if (!tr) return;
    const isDir = tr.dataset.dir === '1';
    if (isDir) {
      clearTimeout(state.fileDetailTimer);
      loadDir(tr.dataset.path);
      return;
    }
    clearTimeout(state.fileDetailTimer);
    state.fileDetailTimer = setTimeout(() => {
      openFileDetail({
        name: tr.dataset.name,
        path: tr.dataset.path,
        size: Number(tr.dataset.size),
        mtime: Number(tr.dataset.mtime) || 0,
        drive: tr.dataset.drive,
        isDir: false,
      });
    }, 320);
  });

  $('#tableBody').addEventListener('dblclick', (e) => {
    const tr = e.target.closest('tr');
    if (!tr || tr.dataset.dir === '1') return;
    clearTimeout(state.fileDetailTimer);
    openPath(tr.dataset.path);
  });

  $('#tableBody').addEventListener('contextmenu', (e) => {
    const tr = e.target.closest('tr');
    if (!tr || !tr.dataset.path) return;
    e.preventDefault();
    revealPath(tr.dataset.path);
  });

  $('#topDirsList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-dir-path]');
    if (!row) return;
    const letter = String(row.dataset.drive || '').toUpperCase();
    const usb = (state.status && state.status.drives || []).some((d) => d.letter === letter && d.removable);
    state.scope = usb ? 'usb' : 'local';
    updateScopeTabs();
    loadDir(row.dataset.dirPath);
  });

  const bindFileRank = (selector) => {
    const box = $(selector);
    if (!box) return;
    box.addEventListener('click', (e) => {
      const row = e.target.closest('[data-file-path]');
      if (!row) return;
      openFileDetail({
        name: row.dataset.name || '',
        path: row.dataset.filePath,
        size: Number(row.dataset.size) || 0,
        mtime: Number(row.dataset.mtime) || 0,
      });
    });
  };
  bindFileRank('#largestList');
  bindFileRank('#recentList');
  bindFileRank('#oldList');
  $('#emptyList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-dir-path]');
    if (!row) return;
    const letter = String(row.dataset.drive || '').toUpperCase();
    const usb = (state.status && state.status.drives || []).some((d) => d.letter === letter && d.removable);
    state.scope = usb ? 'usb' : 'local';
    updateScopeTabs();
    loadDir(row.dataset.dirPath);
  });
  $('#typesRankList').addEventListener('click', () => openTypes());
  $('#capacityList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-drive-letter]');
    if (!row) return;
    const letter = row.dataset.driveLetter;
    const drive = (state.status && state.status.drives || []).find((d) => d.letter === letter);
    if (!drive) return;
    state.scope = drive.removable ? 'usb' : 'local';
    updateScopeTabs();
    loadDir(drive.root);
  });

  $('#btnBookmarkCurrent').addEventListener('click', addCurrentBookmark);
  $('#btnClearRecentDirs').addEventListener('click', clearRecentDirs);
  $('#bookmarksList').addEventListener('click', (e) => {
    const remove = e.target.closest('[data-bookmark-remove]');
    if (remove) {
      e.stopPropagation();
      removeBookmark(remove.dataset.bookmarkRemove);
      return;
    }
    const row = e.target.closest('[data-bookmark-path]');
    if (row) loadDir(row.dataset.bookmarkPath);
  });
  $('#recentDirsList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-recent-path]');
    if (row) loadDir(row.dataset.recentPath);
  });
  $('#treeList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-tree-path]');
    if (row) loadDir(row.dataset.treePath);
  });

  const bindReveal = (selector, getItem) => {
    const el = $(selector);
    if (!el) return;
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const item = getItem();
      if (item && !item.isOther && item.path) revealPath(item.path);
    });
  };
  bindReveal('#canvasWrap', () => chart.hover && chart.hover.item);
  bindReveal('#threeWrap', () => three.hover && three.hover.userData && three.hover.userData.item);
  bindReveal('#neuralWrap', () => neural.hover && neural.hover.item);

  $$('.file-table th.sortable').forEach((th) => {
    th.addEventListener('click', () => setSort(th.dataset.sort));
  });

  $('#btnRefresh').addEventListener('click', () => loadDir(state.path, { nocache: true }));
  $('#scopeTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-scope]');
    if (!btn) return;
    setScope(btn.dataset.scope);
  });

  $('#usbTelemetry').addEventListener('click', jumpToUsbFiles);
  $('#usbSideList').addEventListener('click', (e) => {
    const card = e.target.closest('[data-usb-letter]');
    if (!card) return;
    selectUsb(card.dataset.usbLetter);
    jumpToUsbFiles();
  });
  $('#usbFileSearch').addEventListener('input', () => {
    clearTimeout(state.usbSearchTimer);
    state.usbSearchTimer = setTimeout(() => {
      state.usbFiles.q = $('#usbFileSearch').value.trim();
      state.usbFiles.page = 1;
      loadUsbFiles(true);
    }, 260);
  });
  $('#usbPrev').addEventListener('click', () => {
    if (state.usbFiles.page <= 1) return;
    state.usbFiles.page -= 1;
    loadUsbFiles(true);
  });
  $('#usbNext').addEventListener('click', () => {
    const pages = Math.max(1, Math.ceil(state.usbFiles.total / state.usbFiles.pageSize));
    if (state.usbFiles.page >= pages) return;
    state.usbFiles.page += 1;
    loadUsbFiles(true);
  });
  $('#usbFileBody').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-path]');
    if (!tr) return;
    openFileDetail({
      name: tr.dataset.name,
      path: tr.dataset.path,
      size: Number(tr.dataset.size) || 0,
      mtime: Number(tr.dataset.mtime) || 0,
      drive: tr.dataset.drive,
      isDir: false,
    });
  });
  $('#usbFileBody').addEventListener('dblclick', (e) => {
    const tr = e.target.closest('tr[data-path]');
    if (!tr) return;
    openPath(tr.dataset.path);
  });

  $('#btnTop').addEventListener('click', openTopFiles);
  $('#btnTypes').addEventListener('click', openTypes);
  $('#btnHistory').addEventListener('click', () => openHistory(state.history.range || 24));
  $('#btnSettings').addEventListener('click', openSettings);

  $('#modal').addEventListener('input', (e) => {
    if (e.target && e.target.id === 'textSizeRange') {
      applyTextScale(e.target.value, true);
      if (document.body.classList.contains('view-mode')) applyViewTransform();
      if (state.viewTree) scheduleTreeDraw();
    }
  });

  $('#modal').addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) closeModal();
    const rangeBtn = e.target.closest('[data-range]');
    if (rangeBtn) {
      loadHistoryRange(Number(rangeBtn.dataset.range));
      return;
    }
    const seriesChip = e.target.closest('[data-series]');
    if (seriesChip) {
      toggleHistorySeries(seriesChip.dataset.series);
      return;
    }
    if (e.target.closest('#autostartSwitch')) {
      toggleAutostart();
      return;
    }
    const positionBtn = e.target.closest('[data-autostart-position]');
    if (positionBtn) {
      setAutostartPosition(positionBtn.dataset.autostartPosition);
      return;
    }
    const action = e.target.closest('[data-action]');
    if (action) {
      const path = action.dataset.path;
      if (action.dataset.action === 'reveal') {
        fetch('/api/reveal?path=' + encodeURIComponent(path))
          .then((r) => r.json())
          .then((d) => {
            if (d.error) toast(d.error);
          })
          .catch(() => toast('无法打开资源管理器'));
      } else if (action.dataset.action === 'open') {
        openPath(path);
      } else if (action.dataset.action === 'opendir') {
        closeModal();
        loadDir(path);
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#modal').classList.contains('hidden')) closeModal();
      hideSearch();
    }
  });

  const search = $('#search');
  if (search) {
    search.addEventListener('input', searchInputChanged);
    search.addEventListener('focus', searchFocusState);
    search.addEventListener('mousedown', searchFocusState);
    search.addEventListener('blur', searchBlurState);
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        startSearch();
      }
    });
  }
  const searchGo = $('#searchGo');
  if (searchGo) searchGo.addEventListener('click', startSearch);

  const rankList = $('#searchRankList');
  if (rankList) {
    rankList.addEventListener('mouseover', (e) => {
      const row = e.target.closest('.search-rank-item');
      if (!row) return;
      const item = searchState.results[Number(row.dataset.searchIndex)];
      if (item) setSearchHoverPath(item.path);
    });
    rankList.addEventListener('mouseleave', () => setSearchHoverPath(null));
    rankList.addEventListener('click', (e) => {
      const row = e.target.closest('.search-rank-item');
      if (!row) return;
      const item = searchState.results[Number(row.dataset.searchIndex)];
      if (item) startPathCharge(item.path, item);
    });
    rankList.addEventListener('dblclick', (e) => {
      const row = e.target.closest('.search-rank-item');
      if (!row) return;
      const item = searchState.results[Number(row.dataset.searchIndex)];
      if (item) revealPath(item.path);
    });
    rankList.addEventListener('contextmenu', (e) => {
      const row = e.target.closest('.search-rank-item');
      if (!row) return;
      e.preventDefault();
      const item = searchState.results[Number(row.dataset.searchIndex)];
      if (item) revealPath(item.path);
    });
  }

  const settingsTop = $('#btnSettingsTop');
  if (settingsTop) settingsTop.addEventListener('click', openSettings);
}

/* ------------------------------ SSE ------------------------------ */

function connectSSE() {
  const es = new EventSource('/api/events');
  es.addEventListener('status', (e) => {
    try {
      applyStatus(JSON.parse(e.data));
    } catch {}
  });
  es.addEventListener('changes', (e) => {
    try {
      pushFeed(JSON.parse(e.data));
      renderMonitorActivity();
    } catch {}
  });
  es.addEventListener('invalidate', (e) => {
    try {
      onInvalidate(JSON.parse(e.data));
    } catch {}
  });
  es.addEventListener('history', (e) => {
    try {
      onHistoryEvent(JSON.parse(e.data));
    } catch {}
  });
  es.onopen = () => {
    if (!state.status) setLive('scan', '已连接', '正在读取索引…');
  };
  es.onerror = () => {
    setLive('off', '实时连接断开', '正在自动重连…');
  };
}

function setLive(kind, title, sub) {
  const el = $('#liveBadge');
  el.classList.remove('on', 'off');
  if (kind === 'on') el.classList.add('on');
  if (kind === 'off') el.classList.add('off');
  $('#liveTitle').textContent = title;
  $('#liveSub').textContent = sub;
}

let miniSnapshotSeq = 0;

function setMiniMode(on) {
  const next = !!on;
  if (next === document.body.classList.contains('mini-mode')) return;
  if (next && interfaceMode !== 'normal') applyInterfaceMode('normal');
  document.body.classList.toggle('mini-mode', next);
  setServerUiMode(next ? 'mini' : 'normal');
  if (next) {
    hideTooltip();
    hideNeuralTip();
    hide3DTip();
    hideTreeTip();
    if (neural.visible) stopNeural();
    if (three.visible) stop3D();
    stopAmbient();
  } else {
    startAmbient();
    if (state.viewNeural) startNeural();
    if (state.view3d) start3D();
  }
  const panel = $('#miniPanel');
  if (panel) panel.classList.toggle('hidden', !next);
  miniSnapshotSeq += 1;
  if (next) {
    const seq = miniSnapshotSeq;
    renderMini(state.status);
    loadMiniSnapshot(seq);
  }
  try {
    if (window.chrome && window.chrome.webview && window.chrome.webview.postMessage) {
      window.chrome.webview.postMessage(next ? 'mini' : 'normal');
    } else if (next) {
      window.resizeTo(620, 420);
    }
  } catch {}
}

async function loadMiniSnapshot(seq) {
  let status = null;
  try {
    const res = await fetch('/api/status', { cache: 'no-store' });
    if (res.ok) status = await res.json();
  } catch {}
  if (seq !== miniSnapshotSeq || !document.body.classList.contains('mini-mode')) return;
  if (status && Array.isArray(status.drives)) {
    renderMini(status);
    return;
  }
  if (state.status) renderMini(state.status);
  else renderMiniUnavailable('暂时无法读取磁盘信息');
}

function renderMiniUnavailable(text) {
  const localCount = $('#miniLocalCount');
  const usbCount = $('#miniUsbCount');
  if (localCount) localCount.textContent = '—';
  if (usbCount) usbCount.textContent = '—';
  const empty = `<div class="mini-empty">${esc(text)}</div>`;
  const localList = $('#miniLocalList');
  const usbList = $('#miniUsbList');
  if (localList) localList.innerHTML = empty;
  if (usbList) usbList.innerHTML = empty;
}

function renderMini(status) {
  if (!document.body.classList.contains('mini-mode')) return;
  const s = status;
  const setText = (id, value) => {
    const el = $('#' + id);
    if (el) el.textContent = value;
  };
  if (!s || !Array.isArray(s.drives)) {
    setText('miniLocalCount', '—');
    setText('miniUsbCount', '—');
    const waiting = '<div class="mini-empty">正在读取磁盘信息…</div>';
    const localList = $('#miniLocalList');
    const usbList = $('#miniUsbList');
    if (localList) localList.innerHTML = waiting;
    if (usbList) usbList.innerHTML = waiting;
    return;
  }
  const byLetter = (a, b) => String(a.letter || '').localeCompare(String(b.letter || ''), 'en', { numeric: true });
  const local = (s.drives || []).filter((d) => !d.removable).sort(byLetter);
  const usb = (s.drives || []).filter((d) => d.removable).sort(byLetter);
  setText('miniLocalCount', local.length ? `${local.length} 个本地磁盘` : '未检测到');
  setText('miniUsbCount', usb.length ? `${usb.length} 个外部 U 盘` : '未连接');

  const driveHtml = (d) => {
    const total = d.total != null && isFinite(Number(d.total)) ? Number(d.total) : null;
    const free = d.free != null && isFinite(Number(d.free)) ? Number(d.free) : null;
    const used = total != null && free != null ? Math.max(0, total - free) : null;
    const pct = total && used != null ? Math.max(0, Math.min(100, (used / total) * 100)) : null;
    const color = driveColor(d.letter);
    const name = d.volumeName || (d.removable ? '可移动磁盘' : '本地磁盘');
    const usedText = used != null ? `已用 ${fmtBytes(used)}` : '已用 未知';
    const freeText = free != null ? `剩余 ${fmtBytes(free)}` : '剩余 未知';
    const pctText = pct != null ? `${pct.toFixed(0)}%` : '—';
    const root = d.root || (d.letter ? `${d.letter}:\\` : '');
    const driveAction = root
      ? ` data-drive-path="${esc(root)}" role="button" tabindex="0" title="在资源管理器中打开 ${esc(d.letter || '')} 盘" aria-label="在资源管理器中打开 ${esc(d.letter || '')} 盘"`
      : '';
    return `<div class="mini-drive${root ? ' mini-drive-open' : ''}"${driveAction}>
      <div class="mini-drive-top">
        <span class="mini-drive-letter" style="color:${color}">${esc(d.letter || '?')}</span>
        <span class="mini-drive-name">${esc(name)}</span>
        <span class="mini-drive-total">${total != null ? fmtBytes(total) : '容量未知'}</span>
      </div>
      <div class="mini-drive-bar"><i style="width:${pct != null ? pct.toFixed(1) : 0}%;background:${color}"></i></div>
      <div class="mini-drive-meta">
        <span>${usedText}</span>
        <span>${freeText} · ${pctText}</span>
      </div>
    </div>`;
  };

  const localList = $('#miniLocalList');
  const usbList = $('#miniUsbList');
  if (localList) {
    localList.innerHTML = local.length
      ? local.map(driveHtml).join('')
      : '<div class="mini-empty">未检测到系统硬盘</div>';
  }
  if (usbList) {
    usbList.innerHTML = usb.length
      ? usb.map(driveHtml).join('')
      : '<div class="mini-empty">未连接外部 U 盘</div>';
  }
}

/* ------------------------------ 三模式 / 查看模式 ------------------------------ */

function clampValue(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function normalizeInterfaceMode(mode) {
  return mode === 'edit' || mode === 'view' ? mode : 'normal';
}

function interfaceModeIndex(mode) {
  return mode === 'edit' ? 0 : mode === 'view' ? 2 : 1;
}

function interfaceModeLabel(mode) {
  return mode === 'edit' ? '编辑模式' : mode === 'view' ? '查看模式' : '普通模式';
}

function positionModeThumb(value, dragging) {
  const track = $('#modeTrack');
  const thumb = $('#modeThumb');
  if (!track || !thumb) return;
  const width = track.clientWidth;
  const thumbWidth = thumb.offsetWidth;
  if (!width || !thumbWidth) return;
  const usable = Math.max(0, width - thumbWidth - 8);
  const left = 4 + usable * (clampValue(value, 0, 2) / 2);
  thumb.style.left = left.toFixed(1) + 'px';
  if (!dragging) thumb.style.transition = 'left 0.2s cubic-bezier(0.2, 0.8, 0.2, 1)';
}

function syncModeUI(value) {
  const slider = $('#modeSlider');
  if (!slider) return;
  const modeList = ['edit', 'normal', 'view'];
  const index = modeDragging && typeof value === 'number'
    ? Math.round(clampValue(value, 0, 2))
    : interfaceModeIndex(interfaceMode);
  for (const option of $$('.mode-option')) {
    option.classList.toggle('active', option.dataset.mode === modeList[index]);
  }
  slider.setAttribute('aria-valuenow', String(index));
  slider.setAttribute('aria-valuetext', interfaceModeLabel(modeList[index]));
  if (!modeDragging) positionModeThumb(index, false);
}

function setModeProvisional(value) {
  modeDragValue = clampValue(value, 0, 2);
  positionModeThumb(modeDragValue, true);
  syncModeUI(modeDragValue);
}

function modeValueFromPointer(event) {
  const track = $('#modeTrack');
  const thumb = $('#modeThumb');
  if (!track || !thumb) return 0;
  const rect = track.getBoundingClientRect();
  const usable = Math.max(1, rect.width - thumb.offsetWidth - 8);
  const left = clampValue(event.clientX - rect.left - thumb.offsetWidth / 2, 4, rect.width - thumb.offsetWidth - 4);
  thumb.style.left = left.toFixed(1) + 'px';
  return ((left - 4) / usable) * 2;
}

function applyInterfaceMode(mode) {
  const next = normalizeInterfaceMode(mode);
  if (next === 'view') {
    if (moduleUI.edit) exitModuleEdit();
    enterViewMode();
    return;
  }
  if (interfaceMode === 'view') exitViewMode();
  if (next === 'edit') {
    if (!moduleUI.edit) enterModuleEdit();
    interfaceMode = 'edit';
    syncModeUI();
    return;
  }
  if (moduleUI.edit) exitModuleEdit();
  interfaceMode = 'normal';
  syncModeUI();
}

function viewOriginY() {
  const stage = $('#viewStage');
  if (!stage) return 0;
  const rect = stage.getBoundingClientRect();
  return Math.max(0, Math.round(rect.top));
}

function applyViewTransform() {
  const stage = $('#viewStage');
  if (!stage) return;
  const vw = stage.clientWidth;
  const vh = stage.clientHeight;
  if (!vw || !vh) return;
  const scale = clampValue(viewState.scale, 0.75, 3.2);
  viewState.scale = scale;
  const sw = vw * scale;
  const sh = vh * scale;
  if (scale <= 1) {
    viewState.x = (vw - sw) / 2;
    viewState.y = (vh - sh) / 2;
  } else {
    viewState.x = clampValue(viewState.x, vw - sw, 0);
    viewState.y = clampValue(viewState.y, vh - sh, 0);
  }
  const root = document.documentElement;
  root.style.setProperty('--view-x', viewState.x.toFixed(1) + 'px');
  root.style.setProperty('--view-y', viewState.y.toFixed(1) + 'px');
  root.style.setProperty('--view-scale', String(scale));
  root.style.setProperty('--view-origin-y', viewOriginY() + 'px');
}

function zoomViewAt(clientX, clientY, factor) {
  const stage = $('#viewStage');
  if (!stage) return;
  const rect = stage.getBoundingClientRect();
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  const oldScale = viewState.scale;
  const newScale = clampValue(oldScale * factor, 0.75, 3.2);
  if (Math.abs(newScale - oldScale) < 0.001) return;
  const contentX = (px - viewState.x) / oldScale;
  const contentY = (py - viewState.y) / oldScale;
  viewState.scale = newScale;
  viewState.x = px - contentX * newScale;
  viewState.y = py - contentY * newScale;
  applyViewTransform();
}

function enterViewMode() {
  if (moduleUI.edit) exitModuleEdit();
  interfaceMode = 'view';
  treeState.hover = null;
  neural.hover = null;
  hideTreeTip();
  hideNeuralTip();
  hide3DTip();
  hideTooltip();
  viewState.scale = 1;
  viewState.x = 0;
  viewState.y = 0;
  viewState.dragging = false;
  viewState.pointerId = null;
  document.body.classList.add('view-mode');
  const shield = $('#viewShield');
  if (shield) shield.classList.remove('hidden');
  applyViewTransform();
  syncModeUI();
}

function exitViewMode() {
  if (!document.body.classList.contains('view-mode')) {
    if (interfaceMode === 'view') {
      interfaceMode = 'normal';
      syncModeUI();
    }
    return;
  }
  document.body.classList.remove('view-mode');
  const shield = $('#viewShield');
  if (shield) shield.classList.add('hidden');
  viewState.dragging = false;
  viewState.pointerId = null;
  viewState.scale = 1;
  viewState.x = 0;
  viewState.y = 0;
  interfaceMode = 'normal';
  syncModeUI();
}

function setupModeUI() {
  const slider = $('#modeSlider');
  const track = $('#modeTrack');
  const shield = $('#viewShield');
  if (slider && track) {
    track.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      modeDragging = true;
      slider.classList.add('dragging');
      track.setPointerCapture && track.setPointerCapture(e.pointerId);
      const value = modeValueFromPointer(e);
      setModeProvisional(value);
      e.preventDefault();
    });
    track.addEventListener('pointermove', (e) => {
      if (!modeDragging) return;
      setModeProvisional(modeValueFromPointer(e));
    });
    const end = () => {
      if (!modeDragging) return;
      modeDragging = false;
      slider.classList.remove('dragging');
      applyInterfaceMode(['edit', 'normal', 'view'][Math.round(modeDragValue)]);
    };
    track.addEventListener('pointerup', end);
    track.addEventListener('pointercancel', () => {
      modeDragging = false;
      slider.classList.remove('dragging');
      syncModeUI();
    });
    slider.addEventListener('keydown', (e) => {
      let next = interfaceModeIndex(interfaceMode);
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next -= 1;
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next += 1;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = 2;
      else return;
      e.preventDefault();
      applyInterfaceMode(['edit', 'normal', 'view'][clampValue(next, 0, 2)]);
    });
  }
  if (shield) {
    shield.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.button !== 2) return;
      viewState.dragging = true;
      viewState.pointerId = e.pointerId;
      viewState.button = e.button;
      viewState.startX = e.clientX;
      viewState.startY = e.clientY;
      viewState.startPanX = viewState.x;
      viewState.startPanY = viewState.y;
      shield.setPointerCapture && shield.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    shield.addEventListener('pointermove', (e) => {
      if (!viewState.dragging || e.pointerId !== viewState.pointerId) return;
      viewState.x = viewState.startPanX + (e.clientX - viewState.startX);
      viewState.y = viewState.startPanY + (e.clientY - viewState.startY);
      applyViewTransform();
      e.preventDefault();
    });
    const endDrag = (e) => {
      if (!viewState.dragging) return;
      if (e && e.pointerId !== viewState.pointerId) return;
      viewState.dragging = false;
      viewState.pointerId = null;
      try { shield.releasePointerCapture && shield.releasePointerCapture(e.pointerId); } catch {}
    };
    shield.addEventListener('pointerup', endDrag);
    shield.addEventListener('pointercancel', endDrag);
    shield.addEventListener('contextmenu', (e) => e.preventDefault());
    shield.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0014);
      zoomViewAt(e.clientX, e.clientY, factor);
    }, { passive: false });
  }
  window.addEventListener('resize', () => {
    if (!modeDragging) syncModeUI();
    if (document.body.classList.contains('view-mode')) applyViewTransform();
  });
  syncModeUI();
}

function applyStatus(s) {
  if (!s || !Array.isArray(s.drives)) return;
  state.status = s;
  if (s.platform) state.platform = s.platform;

  $('#statTotal').textContent = fmtBytes(s.totals.bytes);
  $('#statFiles').textContent = fmtNum(s.totals.files);
  $('#statDirs').textContent = fmtNum(s.totals.dirs);
  const usbCount = s.drives.filter((d) => d.removable).length;
  $('#statDrives').textContent = fmtNum(s.drives.length - usbCount);
  const statUsb = $('#statUsb');
  if (statUsb) statUsb.textContent = fmtNum(usbCount);

  renderDrives(s);
  renderScanStrip(s);
  if (s.network) renderNetwork(s.network);
  if (s.processes) renderProcesses(s.processes);
  renderCapacity(s);
  renderIndexStatus(s);
  renderMonitorActivity();
  renderWatchStatus(s);

  const scanningDrive = s.drives.find((d) => d.state === 'scanning');
  if (s.scanning) {
    setLive('scan', '正在索引磁盘', `${scanningDrive ? scanningDrive.letter : ''} · ${fmtNum(s.totals.files)} 个文件`);
  } else {
    const allWatching = s.drives.every((d) => d.watchState === 'on' || d.state === 'skipped');
    if (allWatching) {
      setLive('on', '实时监控中', `${s.drives.length} 个磁盘/U 盘 · ${fmtNum(s.totals.files)} 个文件`);
    } else {
      setLive('off', '部分磁盘未监听', '文件变化可能无法实时更新');
    }
  }

  if (!state.feedInitialized) {
    state.feedInitialized = true;
    if (Array.isArray(s.recentChanges) && s.recentChanges.length) {
      state.feed = s.recentChanges.slice(0, 60);
      renderFeed();
    }
  }

  if (state.listing && state.listing.overview) {
    const byLetter = new Map(s.drives.map((d) => [d.letter, d]));
    for (const c of state.listing.children) {
      const d = byLetter.get(c.drive);
      if (!d) continue;
      c.size = d.bytes;
      c.files = d.files;
      c.dirs = d.dirs;
      c.state = d.state;
      c.capacity = d.total;
      c.free = d.free;
    }
    state.listing.size = state.listing.children.reduce((a, c) => a + (c.size || 0), 0);
    state.listing.files = state.listing.children.reduce((a, c) => a + (c.files || 0), 0);
    state.listing.dirs = state.listing.children.reduce((a, c) => a + (c.dirs || 0), 0);
    renderChart();
    renderTable();
    updateHeadings();
  }

  document.title = `FileScope · ${fmtBytes(s.totals.bytes)} · ${fmtNum(s.totals.files)} 个文件`;
  treeOnStatusChange();
}

function renderScanStrip(s) {
  const el = $('#scanstrip');
  const text = $('#scanstripText');
  const active = s.drives.find((d) => d.state === 'scanning');
  if (active) {
    el.classList.remove('done');
    text.innerHTML =
      `正在索引 <b>${esc(active.letter)}</b> · 已读取 <b>${fmtBytes(active.bytes)}</b>` +
      ` · ${fmtNum(active.files)} 个文件 · ${fmtNum(active.dirs)} 个文件夹` +
      `<span class="cur" title="${esc(active.currentDir)}">${esc(active.currentDir)}</span>`;
  } else {
    el.classList.add('done');
    const skipped = s.drives.filter((d) => d.watchState === 'error').length;
    const err = s.errorCount
      ? ` <span class="err">· 跳过 ${fmtNum(s.errorCount)} 个无权限目录</span>`
      : '';
    const watchErr = skipped ? ` <span class="err">· ${skipped} 个磁盘监听受限</span>` : '';
    text.innerHTML =
      `索引完成 · <b>${s.drives.length}</b> 个磁盘 · <b>${fmtBytes(s.totals.bytes)}</b>` +
      ` · <b>${fmtNum(s.totals.files)}</b> 个文件 · 正在实时监控变化${err}${watchErr}`;
  }
}

function renderDrives(s) {
  const all = s.drives || [];
  const local = all.filter((d) => !d.removable);
  const usb = all.filter((d) => d.removable);
  $('#driveNote').textContent = `${local.length} 个本地磁盘 · ${s.scanning ? '统计中' : '实时'}`;
  renderUSBModules(usb);
  const html = local.map((d) => {
    const stateText = {
      queued: '排队中', scanning: '扫描中', watch: '实时监控', skipped: '已跳过', error: '错误',
    }[d.state] || d.state;
    const stateClass = d.state === 'scanning' ? 'scanning' : d.state === 'watch' ? 'watch' : d.watchState === 'error' ? 'error' : '';
    const used = d.total != null && d.free != null ? d.total - d.free : null;
    const pct = used != null && d.total ? Math.max(0, Math.min(100, (used / d.total) * 100)) : 0;
    const color = driveColor(d.letter);
    return `
      <button class="drive-card" data-path="${esc(d.root)}" title="进入 ${esc(d.letter)}"
        data-tip="${esc(`${d.letter} 磁盘：已经统计到 ${fmtBytes(d.bytes)}，一共 ${fmtNum(d.files)} 个文件。\n磁盘总共 ${d.total != null ? fmtBytes(d.total) : '未知'}，已经用了 ${used != null ? fmtBytes(used) : '未知'}，还剩 ${d.free != null ? fmtBytes(d.free) : '未知'}。`)}">
        <div class="dc-top">
          <span class="dc-letter" style="color:${color}">${esc(d.letter)}</span>
          <span class="dc-state ${stateClass}">${stateText}</span>
        </div>
        <div class="dc-size" data-tip="${esc(`这个磁盘上已经统计到的文件加起来有 ${fmtBytes(d.bytes)}。`)}">${d.state === 'queued' ? '<span style="color:var(--muted-2);font-weight:400;font-size:12px">等待统计…</span>' : fmtBytes(d.bytes)}</div>
        <div class="dc-sub" data-tip="${esc(`这个磁盘上一共有 ${fmtNum(d.files)} 个文件、${fmtNum(d.dirs)} 个文件夹。`)}">${fmtNum(d.files)} 个文件 · ${fmtNum(d.dirs)} 个文件夹</div>
        <div class="cap"><i style="width:${pct.toFixed(1)}%;background:linear-gradient(90deg, ${hexA(color, 0.9)}, ${hexA(color, 0.55)})"></i></div>
        <div class="cap-text" data-tip="${esc(`这个磁盘一共 ${d.total != null ? fmtBytes(d.total) : '未知'}，已经用了 ${used != null ? fmtBytes(used) : '未知'}，还剩 ${d.free != null ? fmtBytes(d.free) : '未知'}。`)}">
          <span>${used != null ? `已用 ${fmtBytes(used)} / ${fmtBytes(d.total)}` : '容量未知'}</span>
          <span>${d.free != null ? `剩余 ${fmtBytes(d.free)}` : ''}</span>
        </div>
      </button>`;
  }).join('');

  if (html !== state.lastDriveHtml) {
    state.lastDriveHtml = html;
    $('#driveList').innerHTML = html;
  }
}

function renderUSB(usb) {
  const box = $('#usbList');
  const count = $('#usbCount');
  if (!box) return;
  const drives = usb || [];
  if (count) count.textContent = drives.length ? `${drives.length} 个` : '未检测到';
  if (!drives.length) {
    box.innerHTML = '<div class="usb-empty">未检测到外部 U 盘。插入 U 盘后会自动出现在这里。</div>';
    return;
  }

  box.innerHTML = drives.map((d) => {
    const used = d.total != null && d.free != null ? d.total - d.free : null;
    const risk = Number(d.suspiciousCount) || 0;
    const exec = Number(d.executableCount) || 0;
    const types = Array.isArray(d.types) ? d.types.slice(0, 8) : [];
    const scanning = d.state === 'scanning';
    const typeHtml = types.length
      ? types.map((t) => {
          const color = driveColor('U' + t.ext);
          const ext = t.ext === '无扩展名' ? '无扩展名' : '.' + t.ext;
          return `<span class="usb-type" style="border-color:${hexA(color, 0.22)}"><em style="color:${color}">${esc(ext)}</em> ${fmtBytes(t.bytes)} <small>${fmtNum(t.files)} 个</small></span>`;
        }).join('')
      : `<span class="usb-type-empty">${scanning ? '正在统计文件类型…' : '暂无文件类型数据'}</span>`;

    let riskHtml;
    if (risk) {
      riskHtml = `<div class="usb-risk" data-tip="${esc(`发现 ${fmtNum(risk)} 个高风险文件，例如自动运行配置、伪装文件、脚本或快捷方式。这里只根据文件名和扩展名判断，不代表一定是病毒。`)}">
           <b>发现 ${fmtNum(risk)} 个高风险文件</b>
           <small>只根据文件名和扩展名判断，仅供参考</small>
           <ul>${(d.suspicious || []).slice(0, 5).map((f) => `<li title="${esc(f.path)}">${esc(f.name)} <em>${esc(f.reason)}</em></li>`).join('')}</ul>
         </div>`;
    } else if (exec) {
      riskHtml = `<div class="usb-caution" data-tip="${esc(`这个 U 盘里有 ${fmtNum(exec)} 个可执行程序或快捷方式，不是一定有问题，但建议确认来源后再打开。`)}">
           <b>有 ${fmtNum(exec)} 个可执行程序/快捷方式</b>
           <small>不是一定有问题，建议确认来源后再打开</small>
           <ul>${(d.executables || []).slice(0, 3).map((f) => `<li title="${esc(f.path)}">${esc(f.name)} <em>${esc(f.reason)}</em></li>`).join('')}</ul>
         </div>`;
    } else {
      riskHtml = '<div class="usb-safe">未发现明显可疑文件</div>';
    }

    return `<div class="usb-card${risk ? ' has-risk' : ''}">
      <div class="usb-top">
        <div class="usb-letter">${esc(d.letter)}</div>
        <div class="usb-title">
          <b>${esc(d.volumeName || '可移动磁盘')}</b>
          <small>U 盘 · ${fmtNum(d.files || 0)} 个文件 · ${fmtNum(d.dirs || 0)} 个文件夹</small>
        </div>
        <div class="usb-speed">
          <span data-tip="读取速度：电脑刚刚从 U 盘读取数据的速度。"><b>${scanning ? '统计中' : fmtSpeed(d.readBps || 0)}</b><small>读取</small></span>
          <span data-tip="写入速度：电脑刚刚向 U 盘写入数据的速度。"><b>${scanning ? '统计中' : fmtSpeed(d.writeBps || 0)}</b><small>写入</small></span>
        </div>
      </div>
      <div class="usb-meta">
        <span>已统计 <b>${fmtBytes(d.bytes || 0)}</b></span>
        <span>容量 <b>${d.total != null ? fmtBytes(d.total) : '未知'}</b></span>
        <span>已用 <b>${used != null ? fmtBytes(used) : '未知'}</b></span>
        <span>剩余 <b>${d.free != null ? fmtBytes(d.free) : '未知'}</b></span>
      </div>
      <div class="usb-types" data-tip="这里是这个 U 盘里文件最多的类型。扩展名后面的数字是该类型文件占了多大、一共有多少个。">${typeHtml}</div>
      ${riskHtml}
    </div>`;
  }).join('');
}

function setScope(scope) {
  const next = scope === 'usb' ? 'usb' : 'local';
  if (state.scope === next && state.listing && state.listing.overview) {
    updateScopeTabs();
    return;
  }
  state.scope = next;
  updateScopeTabs();
  loadDir('', { scope: next, nocache: true });
}

function updateScopeTabs() {
  $$('#scopeTabs [data-scope]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.scope === state.scope);
  });
}

/* ------------------------------ 外部 U 盘模块 ------------------------------ */

function usbRiskSummary(d) {
  const risk = Number(d.suspiciousCount) || 0;
  const exec = Number(d.executableCount) || 0;
  if (risk) return { kind: 'risk', text: `高风险 ${fmtNum(risk)}`, risk, exec };
  if (exec) return { kind: 'caution', text: `可执行 ${fmtNum(exec)}`, risk, exec };
  return { kind: 'safe', text: '未发现可疑文件', risk, exec };
}

function renderUSBModules(usb) {
  const drives = usb || [];
  const st = state.usbFiles;
  const first = drives[0] || null;
  const current = drives.find((d) => d.letter === st.letter) || first;
  const summary = first ? usbRiskSummary(first) : null;

  const note = $('#usbNote');
  if (note) note.textContent = drives.length ? `${drives.length} 个` : '未检测到';
  const letter = $('#usbLetter');
  if (letter) letter.textContent = first ? first.letter : '—';
  const speed = $('#usbSpeedMini');
  if (speed) {
    if (!first) speed.textContent = '插入后自动识别';
    else if (first.state === 'scanning') speed.textContent = '正在统计…';
    else speed.textContent = `读 ${fmtSpeed(first.readBps || 0)} · 写 ${fmtSpeed(first.writeBps || 0)}`;
  }
  const riskMini = $('#usbRiskMini');
  if (riskMini) {
    riskMini.textContent = summary ? summary.text : '—';
    riskMini.className = 'tc-foot' + (summary && summary.kind !== 'safe' ? ' usb-risk-text' : '');
  }
  const usbTelemetry = $('#usbTelemetry');
  if (usbTelemetry) {
    usbTelemetry.dataset.tip = first
      ? `外部 U 盘：${first.letter} ${first.volumeName || ''}。\n读取 ${fmtSpeed(first.readBps || 0)}，写入 ${fmtSpeed(first.writeBps || 0)}。\n点击可以跳到下面的 U 盘文件列表。`
      : '未检测到外部 U 盘。插入后会自动识别。';
    usbTelemetry.classList.toggle('alert-card', !!(summary && summary.kind === 'risk'));
  }

  const sideNote = $('#usbSideNote');
  if (sideNote) sideNote.textContent = drives.length ? `${drives.length} 个` : '未检测到';
  const side = $('#usbSideList');
  if (side) {
    if (!drives.length) {
      side.innerHTML = '<div class="usb-side-empty">未检测到外部 U 盘。插入后会自动出现。</div>';
    } else {
      side.innerHTML = drives.map((d) => {
        const sum = usbRiskSummary(d);
        return `<button class="usb-side-card${sum.kind === 'risk' ? ' has-risk' : ''}" type="button" data-usb-letter="${esc(d.letter)}">
          <div class="usb-side-top"><b>${esc(d.letter)}</b><span>${esc(d.volumeName || '可移动磁盘')}</span></div>
          <div class="usb-side-size">${fmtBytes(d.bytes || 0)} <small>/ ${d.total != null ? fmtBytes(d.total) : '未知'}</small></div>
          <div class="usb-side-speed">读 ${d.state === 'scanning' ? '…' : fmtSpeed(d.readBps || 0)} · 写 ${d.state === 'scanning' ? '…' : fmtSpeed(d.writeBps || 0)}</div>
          <div class="usb-side-risk ${sum.kind}">${sum.text}</div>
        </button>`;
      }).join('');
    }
  }

  const title = $('#usbFilesTitle');
  const filesNote = $('#usbFilesNote');
  const typesBox = $('#usbFileTypes');
  const riskBox = $('#usbFileRisk');
  const body = $('#usbFileBody');
  const pageEl = $('#usbPage');
  const prev = $('#usbPrev');
  const next = $('#usbNext');
  const search = $('#usbFileSearch');

  if (!first) {
    st.letter = '';
    st.items = [];
    st.total = 0;
    st.renderedSig = '';
    updateUsb3D(null);
    if (title) title.textContent = '未检测到外部 U 盘';
    if (filesNote) filesNote.textContent = '—';
    if (typesBox) typesBox.innerHTML = '';
    if (riskBox) riskBox.innerHTML = '';
    if (body) body.innerHTML = '<tr><td colspan="4" class="usb-file-empty">未检测到外部 U 盘。插入后这里会显示 U 盘里的文件。</td></tr>';
    if (pageEl) pageEl.textContent = '—';
    if (prev) prev.disabled = true;
    if (next) next.disabled = true;
    if (search) search.value = '';
    return;
  }

  if (title) title.textContent = `${current.letter} ${current.volumeName || '可移动磁盘'} · ${fmtNum(current.files || 0)} 个文件`;
  if (filesNote) filesNote.textContent = current.state === 'scanning' ? '正在统计…' : `共 ${fmtNum(current.files || 0)} 个文件`;
  if (typesBox) renderUsbTypes(typesBox, current);
  if (riskBox) renderUsbRisk(riskBox, current);
  updateUsb3D(current);

  if (st.letter !== current.letter) {
    st.letter = current.letter;
    st.page = 1;
    st.q = '';
    st.items = [];
    st.total = 0;
    st.state = current.state;
    if (search) search.value = '';
    loadUsbFiles(true);
  } else if (st.state === 'scanning' && current.state === 'watch') {
    st.state = current.state;
    loadUsbFiles(true);
  } else {
    st.state = current.state;
    renderUsbFilePage();
  }
}

function renderUsbTypes(box, d) {
  const types = Array.isArray(d.types) ? d.types.slice(0, 8) : [];
  if (!types.length) {
    box.innerHTML = `<span class="usb-type-empty">${d.state === 'scanning' ? '正在统计文件类型…' : '暂无文件类型数据'}</span>`;
    return;
  }
  box.innerHTML = types.map((t) => {
    const color = driveColor('U' + t.ext);
    const ext = t.ext === '无扩展名' ? '无扩展名' : '.' + t.ext;
    return `<span class="usb-type" style="border-color:${hexA(color, 0.22)}"><em style="color:${color}">${esc(ext)}</em> ${fmtBytes(t.bytes)} <small>${fmtNum(t.files)} 个</small></span>`;
  }).join('');
}

function renderUsbRisk(box, d) {
  const risk = Number(d.suspiciousCount) || 0;
  const exec = Number(d.executableCount) || 0;
  if (risk) {
    box.innerHTML = `<div class="usb-risk" data-tip="${esc(`发现 ${fmtNum(risk)} 个高风险文件。这里只根据文件名和扩展名判断，不代表一定是病毒。`)}">
      <b>发现 ${fmtNum(risk)} 个高风险文件</b>
      <small>只根据文件名和扩展名判断，仅供参考</small>
      <ul>${(d.suspicious || []).slice(0, 5).map((f) => `<li title="${esc(f.path)}">${esc(f.name)} <em>${esc(f.reason)}</em></li>`).join('')}</ul>
    </div>`;
  } else if (exec) {
    box.innerHTML = `<div class="usb-caution"><b>有 ${fmtNum(exec)} 个可执行程序或快捷方式</b><small>不是一定有问题，建议确认来源后再打开</small></div>`;
  } else {
    box.innerHTML = '<div class="usb-safe">未发现明显可疑文件</div>';
  }
}

async function loadUsbFiles(force) {
  const st = state.usbFiles;
  if (!st.letter) return;
  const token = ++st.token;
  try {
    const qs = new URLSearchParams({
      letter: st.letter,
      page: String(st.page),
      pageSize: String(st.pageSize),
      q: st.q || '',
    });
    const res = await fetch('/api/usb-files?' + qs.toString(), { cache: 'no-store' });
    if (token !== st.token) return;
    if (!res.ok) {
      st.items = [];
      st.total = 0;
      renderUsbFilePage();
      return;
    }
    const data = await res.json();
    if (token !== st.token) return;
    st.items = data.items || [];
    st.total = data.total || 0;
    renderUsbFilePage();
  } catch {}
}

function renderUsbFilePage() {
  const st = state.usbFiles;
  const body = $('#usbFileBody');
  const pageEl = $('#usbPage');
  const prev = $('#usbPrev');
  const next = $('#usbNext');
  const note = $('#usbFilesNote');
  const sig = `${st.letter}|${st.page}|${st.q}|${st.total}|${st.items.map((f) => f.path).join('|')}`;
  if (sig === st.renderedSig) return;
  st.renderedSig = sig;
  const pages = Math.max(1, Math.ceil(st.total / st.pageSize));
  if (note) note.textContent = st.q ? `搜索到 ${fmtNum(st.total)} 个文件` : `共 ${fmtNum(st.total)} 个文件`;
  if (pageEl) pageEl.textContent = `${st.page} / ${pages}`;
  if (prev) prev.disabled = st.page <= 1;
  if (next) next.disabled = st.page >= pages;
  if (!body) return;
  if (!st.items.length) {
    body.innerHTML = `<tr><td colspan="4" class="usb-file-empty">${st.q ? '没有找到匹配的文件' : '正在读取 U 盘文件…'}</td></tr>`;
    return;
  }
  body.innerHTML = st.items.map((f) => {
    const ext = f.name.includes('.') ? f.name.split('.').pop().toLowerCase() : '无扩展名';
    return `<tr data-path="${esc(f.path)}" data-name="${esc(f.name)}" data-size="${f.size || 0}" data-mtime="${f.mtime || 0}" data-drive="${esc(st.letter)}">
      <td><div class="td-name"><span class="ficon file">${ICONS.file}</span><div class="name-text"><div class="name-main">${esc(f.name)}</div><div class="name-path">${esc(f.path)}</div></div></div></td>
      <td><span class="usb-ext">${esc(ext)}</span></td>
      <td><div class="size-main">${fmtBytes(f.size)}</div><div class="size-exact">${fmtNum(f.size)} 字节</div></td>
      <td class="td-time">${f.mtime ? fmtDateTime(f.mtime) : '—'}</td>
    </tr>`;
  }).join('');
}

function selectUsb(letter) {
  if (!letter || state.usbFiles.letter === letter) return;
  state.usbFiles.letter = letter;
  state.usbFiles.page = 1;
  state.usbFiles.q = '';
  state.usbFiles.items = [];
  const search = $('#usbFileSearch');
  if (search) search.value = '';
  loadUsbFiles(true);
}

function jumpToUsbFiles() {
  const panel = $('#usbFilesPanel');
  if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

/* ------------------------------ U 盘 3D 模型 ------------------------------ */

const usb3D = {
  ready: false,
  renderer: null,
  scene: null,
  camera: null,
  group: null,
  host: null,
  led: null,
  raf: 0,
  visible: false,
  risk: false,
  speed: 0,
};

function setupUsb3D() {
  usb3D.host = $('#usbModelCanvas');
  if (!usb3D.host) return;
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => resizeUsb3D()).observe(usb3D.host);
  }
  if (typeof IntersectionObserver !== 'undefined') {
    const observer = new IntersectionObserver(
      (entries) => {
        usb3D.visible = entries.some((e) => e.isIntersecting);
        if (usb3D.visible) startUsb3D();
        else stopUsb3D();
      },
      { threshold: 0.05 }
    );
    observer.observe($('#usbModel'));
  } else {
    usb3D.visible = true;
  }
}

function ensureUsb3D() {
  if (usb3D.ready) return true;
  if (!window.THREE || !usb3D.host) return false;
  try {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(usb3D.host.clientWidth || 154, usb3D.host.clientHeight || 74, false);
    renderer.setClearColor(0x020506, 0);
    if (THREE.sRGBEncoding) renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.2;
    usb3D.host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, (usb3D.host.clientWidth || 154) / (usb3D.host.clientHeight || 74), 0.1, 40);
    camera.position.set(2.5, 1.7, 3.6);
    camera.lookAt(0, 0, 0);

    const group = new THREE.Group();
    scene.add(group);

    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x0a1114, metalness: 0.7, roughness: 0.3 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.48, 2.5), bodyMat);
    body.position.set(0, 0, -0.2);
    group.add(body);

    const bodyEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(body.geometry),
      new THREE.LineBasicMaterial({ color: 0x8bffc0, transparent: true, opacity: 0.55 })
    );
    bodyEdges.position.copy(body.position);
    group.add(bodyEdges);

    const metalMat = new THREE.MeshStandardMaterial({ color: 0xbfefff, metalness: 0.95, roughness: 0.16 });
    const connector = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.28, 0.62), metalMat);
    connector.position.set(0, 0, 1.43);
    group.add(connector);

    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.1, 0.13), new THREE.MeshStandardMaterial({ color: 0x071013, metalness: 0.4, roughness: 0.5 }));
    tip.position.set(0, 0, 1.8);
    group.add(tip);

    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(1.26, 0.045, 0.46),
      new THREE.MeshBasicMaterial({ color: 0x8bffc0 })
    );
    stripe.position.set(0, 0.255, -0.5);
    group.add(stripe);

    const led = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, 0.1, 0.1),
      new THREE.MeshBasicMaterial({ color: 0x8bffc0 })
    );
    led.position.set(0.45, 0.27, -1.05);
    group.add(led);
    usb3D.led = led;

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.17, 0.035, 8, 18),
      new THREE.MeshStandardMaterial({ color: 0x5a7b82, metalness: 0.8, roughness: 0.3 })
    );
    ring.position.set(0, 0, -1.52);
    group.add(ring);

    scene.add(new THREE.AmbientLight(0xbdefff, 0.9));
    const key = new THREE.DirectionalLight(0xffffff, 1.5);
    key.position.set(4, 6, 5);
    scene.add(key);
    const rim = new THREE.PointLight(0x8bffc0, 8, 12);
    rim.position.set(-3, 2, -3);
    scene.add(rim);
    const top = new THREE.PointLight(0x5ff3ff, 5, 10);
    top.position.set(2, 4, 2);
    scene.add(top);

    usb3D.renderer = renderer;
    usb3D.scene = scene;
    usb3D.camera = camera;
    usb3D.group = group;
    usb3D.ready = true;
    resizeUsb3D();
    return true;
  } catch {
    return false;
  }
}

function resizeUsb3D() {
  if (!usb3D.ready || !usb3D.host) return;
  const w = usb3D.host.clientWidth || 154;
  const h = usb3D.host.clientHeight || 74;
  usb3D.renderer.setSize(w, h, false);
  usb3D.camera.aspect = w / h;
  usb3D.camera.updateProjectionMatrix();
}

function updateUsb3D(d) {
  const box = $('#usbModel');
  if (!box) return;
  if (!d) {
    box.classList.add('hidden');
    stopUsb3D();
    return;
  }
  box.classList.remove('hidden');
  if (!window.THREE) {
    loadThree().then(() => updateUsb3D(d)).catch(() => {});
    return;
  }
  if (!ensureUsb3D()) return;
  const label = $('#usbModelLabel');
  if (label) label.textContent = `${d.letter} ${d.volumeName || 'U盘'}`;
  const risk = (Number(d.suspiciousCount) || 0) > 0;
  usb3D.risk = risk;
  if (usb3D.led) usb3D.led.material.color.set(risk ? 0xff4b5f : 0x8bffc0);
  usb3D.speed = (d.readBps || 0) + (d.writeBps || 0);
  resizeUsb3D();
  if (usb3D.visible) startUsb3D();
}

function startUsb3D() {
  if (!usb3D.ready || !usb3D.visible || usb3D.raf) return;
  usb3D.raf = requestAnimationFrame(animateUsb3D);
}

function stopUsb3D() {
  if (usb3D.raf) cancelAnimationFrame(usb3D.raf);
  usb3D.raf = 0;
}

function animateUsb3D() {
  if (!usb3D.visible || !usb3D.ready) {
    usb3D.raf = 0;
    return;
  }
  usb3D.raf = requestAnimationFrame(animateUsb3D);
  const boost = Math.min(0.025, usb3D.speed / 80 / 1024 / 1024);
  usb3D.group.rotation.y += 0.006 + boost;
  if (usb3D.led) {
    const pulse = 0.9 + Math.sin(performance.now() / 260) * 0.25;
    usb3D.led.scale.setScalar(pulse);
  }
  usb3D.renderer.render(usb3D.scene, usb3D.camera);
}

/* ------------------------------ 目录加载 ------------------------------ */

async function loadDir(p, opts = {}) {
  const scope = opts.scope || state.scope || 'local';
  if (!p) {
    state.scope = scope;
    updateScopeTabs();
  } else if (p.startsWith('/')) {
    state.scope = 'local';
    updateScopeTabs();
  } else if (state.status) {
    const letter = String(p).slice(0, 2).toUpperCase();
    const drive = state.status.drives.find((d) => d.letter === letter);
    if (drive) {
      state.scope = drive.removable ? 'usb' : 'local';
      updateScopeTabs();
    }
  }
  const token = ++state.reqToken;
  try {
    let url = '/api/dir';
    const params = [];
    if (p) params.push('path=' + encodeURIComponent(p));
    else params.push('scope=' + encodeURIComponent(scope));
    if (opts.nocache) params.push('nocache=1');
    if (params.length) url += '?' + params.join('&');
    const res = await fetch(url, { cache: 'no-store' });
    const data = await res.json();
    if (token !== state.reqToken) return;
    if (!res.ok) {
      toast(data.error || '无法读取目录');
      return;
    }
    const previousPath = state.path;
    state.listing = data;
    state.path = data.path;
    if (previousPath !== data.path) resetChartZoom(false);
    render();
    if (!data.overview) trackRecentDir();
    if (!opts.silent) {
      document.querySelector('.table-scroll').scrollTop = 0;
    }
  } catch (err) {
    if (token === state.reqToken) toast('连接服务失败：' + err.message);
  }
}

let topDirsToken = 0;
async function loadTopDirs() {
  if (document.body.classList.contains('mini-mode')) return;
  const box = $('#topDirsList');
  if (!box) return;
  const token = ++topDirsToken;
  try {
    const res = await fetch('/api/top-dirs?limit=10', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (token !== topDirsToken) return;
    const dirs = Array.isArray(data.dirs) ? data.dirs : [];
    const note = $('#topDirsNote');
    if (note) note.textContent = dirs.length ? `Top ${dirs.length} · 实时` : '统计中';
    if (!dirs.length) {
      box.innerHTML = '<div class="topdirs-empty">正在统计目录大小…</div>';
      return;
    }
    box.innerHTML = dirs.map((d, i) => {
      const color = driveColor(d.drive);
      return `<button class="topdir-row" type="button" data-dir-path="${esc(d.path)}" data-drive="${esc(d.drive || '')}" title="${esc(d.path)}">
        <span class="topdir-rank">${String(i + 1).padStart(2, '0')}</span>
        <span class="topdir-name"><b style="color:${color}">${esc(d.name || d.path)}</b><small>${esc(d.path)}</small></span>
        <span class="topdir-size">${fmtBytes(d.size)}</span>
      </button>`;
    }).join('');
  } catch {}
}

function rankEmpty(selector, text) {
  const box = $(selector);
  if (box) box.innerHTML = `<div class="rank-empty">${esc(text)}</div>`;
}

function rankRows(items, renderer) {
  return items.map((item, i) => renderer(item, i)).join('');
}

async function loadRankPanels() {
  if (document.body.classList.contains('mini-mode')) return;
  try {
    const [largest, types, recent] = await Promise.all([
      fetch('/api/top?limit=8', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null),
      fetch('/api/types?limit=8', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null),
      fetch('/api/recent-files?limit=8', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null),
    ]);
    if (largest && Array.isArray(largest.files)) {
      const files = largest.files.slice(0, 8);
      const note = $('#largestNote');
      if (note) note.textContent = `Top ${files.length}`;
      const box = $('#largestList');
      if (box) box.innerHTML = files.length ? rankRows(files, (f, i) => `
        <button class="rank-row" type="button" data-file-path="${esc(f.path)}" data-name="${esc(f.name)}" data-size="${f.size || 0}" data-mtime="${f.mtime || 0}" title="${esc(f.path)}">
          <span class="rank-index">${String(i + 1).padStart(2, '0')}</span>
          <span class="rank-main"><b>${esc(f.name)}</b><small>${esc(f.path)}</small></span>
          <span class="rank-value">${fmtBytes(f.size)}</span>
        </button>`) : '<div class="rank-empty">暂无大文件数据</div>';
    }
    if (types && Array.isArray(types.types)) {
      const list = types.types.slice(0, 8);
      const note = $('#typesNote');
      if (note) note.textContent = `${fmtNum(types.typeCount)} 种 · 按大小`;
      const box = $('#typesRankList');
      if (box) box.innerHTML = list.length ? rankRows(list, (t, i) => {
        const color = driveColor('T' + (t.ext || 'x'));
        return `<button class="rank-row" type="button" title="点击查看全部文件类型">
          <span class="rank-index">${String(i + 1).padStart(2, '0')}</span>
          <span class="rank-main"><b style="color:${color}">${esc(t.ext === '无扩展名' ? '无扩展名' : '.' + t.ext)}</b><small>${fmtNum(t.files)} 个文件</small></span>
          <span class="rank-value">${fmtBytes(t.bytes)}</span>
        </button>`;
      }) : '<div class="rank-empty">暂无文件类型数据</div>';
    }
    if (recent && Array.isArray(recent.files)) {
      const files = recent.files.slice(0, 8);
      const note = $('#recentNote');
      if (note) note.textContent = `最近 ${files.length} 个`;
      const box = $('#recentList');
      if (box) box.innerHTML = files.length ? rankRows(files, (f, i) => `
        <button class="rank-row" type="button" data-file-path="${esc(f.path)}" data-name="${esc(f.name)}" data-size="${f.size || 0}" data-mtime="${f.mtime || 0}" title="${esc(f.path)}">
          <span class="rank-index">${String(i + 1).padStart(2, '0')}</span>
          <span class="rank-main"><b>${esc(f.name)}</b><small>${fmtDateTime(f.mtime)} · ${esc(f.path)}</small></span>
          <span class="rank-value">${fmtBytes(f.size)}</span>
        </button>`) : '<div class="rank-empty">暂无最近修改数据</div>';
    }
  } catch (err) {
    console.warn('rank panels failed', err && (err.stack || err.message) || String(err));
  }
}

async function loadInsights() {
  if (document.body.classList.contains('mini-mode')) return;
  try {
    const res = await fetch('/api/insights', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    renderDistribution('#ageList', data.age, '#ageNote');
    renderDistribution('#sizeList', data.sizes, '#sizeNote');
    const empty = Array.isArray(data.emptyDirs) ? data.emptyDirs : [];
    const emptyNote = $('#emptyNote');
    if (emptyNote) emptyNote.textContent = empty.length ? `${empty.length} 个` : '暂无';
    const emptyBox = $('#emptyList');
    if (emptyBox) emptyBox.innerHTML = empty.length ? empty.map((d, i) => `
      <button class="rank-row" type="button" data-dir-path="${esc(d.path)}" data-drive="${esc(d.drive || '')}" title="${esc(d.path)}">
        <span class="rank-index">${String(i + 1).padStart(2, '0')}</span>
        <span class="rank-main"><b>${esc(d.name || d.path)}</b><small>${esc(d.path)}</small></span>
        <span class="rank-value">空</span>
      </button>`).join('') : '<div class="rank-empty">未发现空文件夹</div>';

    const old = Array.isArray(data.oldLarge) ? data.oldLarge : [];
    const oldNote = $('#oldNote');
    if (oldNote) oldNote.textContent = old.length ? `${old.length} 个` : '暂无';
    const oldBox = $('#oldList');
    if (oldBox) oldBox.innerHTML = old.length ? old.map((f, i) => `
      <button class="rank-row" type="button" data-file-path="${esc(f.path)}" data-name="${esc(f.name)}" data-size="${f.size || 0}" data-mtime="${f.mtime || 0}" title="${esc(f.path)}">
        <span class="rank-index">${String(i + 1).padStart(2, '0')}</span>
        <span class="rank-main"><b>${esc(f.name)}</b><small>${fmtDateTime(f.mtime)} · ${esc(f.path)}</small></span>
        <span class="rank-value">${fmtBytes(f.size)}</span>
      </button>`).join('') : '<div class="rank-empty">暂无超过 1 年的大文件</div>';

    const junk = data.junk || { files: 0, bytes: 0, kinds: [], top: [] };
    const junkNote = $('#junkNote');
    if (junkNote) junkNote.textContent = junk.files ? `${fmtNum(junk.files)} 个` : '暂无';
    const kindLabels = { temp: '临时', cache: '缓存', log: '日志', backup: '备份/转储' };
    const junkBox = $('#junkList');
    if (junkBox) {
      if (!junk.files) {
        junkBox.innerHTML = '<div class="rank-empty">未发现明显的临时/缓存文件</div>';
      } else {
        const max = Math.max(1, ...(junk.kinds || []).map((k) => k.bytes));
        junkBox.innerHTML = `<div class="junk-total"><b>${fmtBytes(junk.bytes)}</b><span>${fmtNum(junk.files)} 个文件 · 只读统计，不会自动删除</span></div>
          <div class="junk-kinds">${(junk.kinds || []).map((k) => `<span class="junk-kind">${esc(kindLabels[k.kind] || k.kind)} <b>${fmtBytes(k.bytes)}</b></span>`).join('')}</div>
          <div class="dist-list">${(junk.kinds || []).map((k) => `<div class="dist-row"><span class="dist-label">${esc(kindLabels[k.kind] || k.kind)}</span><div class="dist-track"><i style="width:${(k.bytes / max * 100).toFixed(1)}%"></i></div><span class="dist-value">${fmtBytes(k.bytes)}</span></div>`).join('')}</div>`;
      }
    }
  } catch {}
}

function renderDistribution(selector, rows, noteSelector) {
  const box = $(selector);
  if (!box || !Array.isArray(rows)) return;
  const total = rows.reduce((s, r) => s + (Number(r.bytes) || 0), 0);
  const max = Math.max(1, ...rows.map((r) => Number(r.bytes) || 0));
  const note = $(noteSelector);
  if (note) note.textContent = total ? `合计 ${fmtBytes(total)}` : '暂无数据';
  box.innerHTML = rows.map((r) => `<div class="dist-row">
    <span class="dist-label">${esc(r.label)}</span>
    <div class="dist-track"><i style="width:${((Number(r.bytes) || 0) / max * 100).toFixed(1)}%"></i></div>
    <span class="dist-value">${fmtBytes(r.bytes || 0)} · ${fmtNum(r.files || 0)}</span>
  </div>`).join('');
}

function renderCapacity(s) {
  const box = $('#capacityList');
  if (!box || !s) return;  const drives = (s.drives || []).filter((d) => !d.removable);
  const note = $('#capacityNote');
  if (note) note.textContent = `${drives.length} 个本地磁盘`;
  if (!drives.length) {
    box.innerHTML = '<div class="rank-empty">未检测到本地磁盘</div>';
    return;
  }
  box.innerHTML = drives.map((d) => {
    const total = Number(d.total) || 0;
    const used = total ? Math.max(0, total - (Number(d.free) || 0)) : 0;
    const pct = total ? Math.min(100, (used / total) * 100) : 0;
    return `<div class="capacity-row" data-drive-letter="${esc(d.letter)}" title="点击进入 ${esc(d.root)}">
      <div class="capacity-top"><b>${esc(d.letter)}</b><span>${fmtBytes(used)} / ${total ? fmtBytes(total) : '—'} · ${pct.toFixed(1)}%</span></div>
      <div class="capacity-bar ${pct > 88 ? 'warn' : ''}"><i style="width:${pct.toFixed(1)}%"></i></div>
    </div>`;
  }).join('');
}

function renderIndexStatus(s) {
  const box = $('#indexGrid');
  if (!box || !s) return;
  const note = $('#indexNote');
  if (note) note.textContent = s.scanning ? '正在扫描' : '实时监控';
  const active = (s.drives || []).find((d) => d.state === 'scanning');
  const elapsed = Math.max(0, Math.round((Date.now() - (s.startedAt || Date.now())) / 1000));
  box.innerHTML = `
    <div class="index-cell"><b>${fmtNum(s.totals.files)}</b><span>文件数</span></div>
    <div class="index-cell"><b>${fmtNum(s.totals.dirs)}</b><span>文件夹数</span></div>
    <div class="index-cell"><b>${fmtBytes(s.totals.bytes)}</b><span>已索引大小</span></div>
    <div class="index-cell"><b>${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}</b><span>运行时间</span></div>
    <div class="index-cell wide"><span>当前状态</span><b>${s.scanning ? '扫描中' : '实时监控'}${active ? ' · ' + esc(active.letter) : ''}</b><span>${active ? esc(active.currentDir || '') : '索引已完成'}</span></div>`;
}

function renderMonitorActivity() {
  const box = $('#activitySummary');
  if (!box) return;
  const feed = Array.isArray(state.feed) ? state.feed : [];
  const note = $('#activityNote');
  if (note) note.textContent = feed.length ? `最近 ${feed.length} 条` : '等待变化';
  if (!feed.length) {
    box.innerHTML = '<div class="monitor-empty">文件变化会实时出现在这里。</div>';
    return;
  }
  const counts = { dir: 0, update: 0, delete: 0 };
  const hot = new Map();
  for (const it of feed) {
    if (counts[it.kind] !== undefined) counts[it.kind] += 1;
    const p = String(it.path || '');
    const parent = p.replace(/[\\/][^\\/]*$/, '') || p;
    if (!parent) continue;
    hot.set(parent, (hot.get(parent) || 0) + 1);
  }
  const hotRows = [...hot.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([p, n]) => `<div class="monitor-hot-row"><span title="${esc(p)}">${esc(p)}</span><b>${n}</b></div>`)
    .join('');
  box.innerHTML = `<div class="monitor-counts">
      <div class="monitor-count"><b>${fmtNum(counts.update)}</b><span>修改</span></div>
      <div class="monitor-count"><b>${fmtNum(counts.dir)}</b><span>新增目录</span></div>
      <div class="monitor-count"><b>${fmtNum(counts.delete)}</b><span>删除</span></div>
    </div>
    ${hotRows ? `<div class="monitor-hot">${hotRows}</div>` : ''}`;
}

function renderWatchStatus(s) {
  const box = $('#watchList');
  if (!box || !s) return;
  const drives = s.drives || [];
  const note = $('#watchNote');
  const on = drives.filter((d) => d.watchState === 'on').length;
  if (note) note.textContent = `${on}/${drives.length} 已监听`;
  box.innerHTML = drives.map((d) => {
    const state = d.watchState === 'on' ? 'on' : d.watchState === 'error' ? 'error' : '';
    const label = d.watchState === 'on' ? '实时监听' : d.watchState === 'error' ? '监听受限' : d.state === 'scanning' ? '扫描中' : '未监听';
    return `<div class="watch-row"><b>${esc(d.letter)}</b><span class="watch-state ${state}">${label}</span></div>`;
  }).join('') || '<div class="browser-empty">暂无监控目录。</div>';
}

function renderDirectoryTree() {
  const box = $('#treeList');
  if (!box) return;
  const L = state.listing;
  if (!L) {
    box.innerHTML = '<div class="browser-empty">正在读取目录…</div>';
    return;
  }
  const note = $('#treeNote');
  if (note) note.textContent = L.overview ? (state.scope === 'usb' ? 'U 盘总览' : '磁盘总览') : (L.path || '当前目录');
  const children = (L.children || []).slice().sort((a, b) => {
    if (!!b.isDir !== !!a.isDir) return b.isDir ? 1 : -1;
    return (b.size || 0) - (a.size || 0);
  }).slice(0, 80);
  const root = `<div class="tree-row is-file"><span class="ti">◆</span><span class="tn">${esc(L.name || L.path || '总览')}</span><span class="ts">${fmtBytes(L.size || 0)}</span></div>`;
  const rows = children.map((c) => {
    if (c.isDir) {
      return `<button class="tree-row" type="button" data-tree-path="${esc(c.path)}" title="${esc(c.path)}"><span class="ti">▸</span><span class="tn">${esc(c.name)}</span><span class="ts">${fmtBytes(c.size || 0)}</span></button>`;
    }
    return `<div class="tree-row is-file" title="${esc(c.path)}"><span class="ti">·</span><span class="tn">${esc(c.name)}</span><span class="ts">${fmtBytes(c.size || 0)}</span></div>`;
  }).join('');
  box.innerHTML = root + rows;
}

function renderFileInfo() {
  const box = $('#fileInfoGrid');
  if (!box) return;
  const L = state.listing;
  if (!L) {
    box.innerHTML = '<div class="browser-empty">选择一个目录后显示信息。</div>';
    return;
  }
  const note = $('#fileInfoNote');
  if (note) note.textContent = L.overview ? '总览' : '目录详情';
  box.innerHTML = `
    <div class="info-cell wide"><b>${esc(L.path || (L.overview ? '磁盘 / U 盘总览' : '—'))}</b><span>当前路径</span></div>
    <div class="info-cell"><b>${fmtBytes(L.size || 0)}</b><span>大小</span></div>
    <div class="info-cell"><b>${fmtNum(L.files || 0)}</b><span>文件数</span></div>
    <div class="info-cell"><b>${fmtNum(L.dirs || 0)}</b><span>文件夹数</span></div>
    <div class="info-cell"><b>${fmtNum(L.totalChildren || L.children?.length || 0)}</b><span>子项</span></div>
    <div class="info-cell"><b>${L.capacity ? fmtBytes(L.capacity) : '—'}</b><span>所在磁盘容量</span></div>
    <div class="info-cell"><b>${L.free != null ? fmtBytes(L.free) : '—'}</b><span>剩余空间</span></div>`;
}

function render() {
  if (!state.listing) return;
  renderBreadcrumb();
  updateHeadings();
  renderChart();
  renderTable();
  renderBookmarks();
  renderRecentDirs();
  renderDirectoryTree();
  renderFileInfo();
}

function updateHeadings() {
  const L = state.listing;
  if (!L) return;
  const usbScope = L.overview ? (L.overviewScope === 'usb' || state.scope === 'usb') : state.scope === 'usb';
  const baseTitle = L.overview ? (usbScope ? '外部 U 盘总览' : '本地磁盘总览') : L.path;
  const title = state.viewNeural
    ? `星图 · ${baseTitle}`
    : state.viewTree
      ? `树状图 · ${baseTitle}`
      : baseTitle;
  $('#vizTitle').textContent = title;
  $('#tableTitle').textContent = baseTitle;

  let extra = '';
  if (L.scanning) extra = ' · 正在统计，数字还在变化';
  if (L.truncated) extra += ` · 仅显示前 ${fmtNum(L.children.length)} 项（共 ${fmtNum(L.totalChildren)} 项）`;

  $('#vizSub').textContent = state.viewNeural
    ? '星图 · 每颗粒子 = 一个文件 · 形状 = 格式 · 拖拽旋转 / 滚轮缩放'
    : state.viewTree
      ? '树状图 · 根目录向上分支 · 搜索或点击文件点亮路径'
    : L.overview
      ? (usbScope ? '每个矩形 = 一个外部 U 盘，面积 = U 盘里的文件大小' : '每个矩形 = 一个本地磁盘，面积 = 磁盘里的文件大小')
      : `面积 = 大小 · ${fmtBytes(L.size)} · ${fmtNum(L.files)} 个文件${extra}`;

  $('#tableSub').textContent = L.overview
    ? (usbScope
        ? `${fmtBytes(L.size)} · ${fmtNum(L.files)} 个文件 · 点击 U 盘进入，查看所有文件`
        : `${fmtBytes(L.size)} · ${fmtNum(L.files)} 个文件 · 点击本地磁盘进入`)
    : `${fmtBytes(L.size)} · ${fmtNum(L.files)} 个文件 · ${fmtNum(L.totalChildren)} 个项目${extra}`;

  $('#tableFoot').textContent = L.overview
    ? (usbScope
        ? `共 ${fmtNum(L.children.length)} 个外部 U 盘 · 合计 ${fmtBytes(L.size)} · ${fmtNum(L.files)} 个文件`
        : `共 ${fmtNum(L.children.length)} 个本地磁盘 · 合计 ${fmtBytes(L.size)} · ${fmtNum(L.files)} 个文件`)
    : `当前目录 ${fmtNum(L.totalChildren)} 个项目 · 合计 ${fmtBytes(L.size)} · ${fmtNum(L.files)} 个文件`;

  $('#tableHint').textContent = L.overview
    ? (usbScope ? '点击 U 盘进入，查看 U 盘里的所有文件' : '点击本地磁盘卡片进入')
    : '单击查看详情 · 双击打开 · 右键定位';
}

function renderBreadcrumb() {
  const bc = $('#breadcrumb');
  const L = state.listing;
  const localLabel = state.platform === 'linux' ? '文件系统' : '本地磁盘';
  if (!L || L.overview) {
    bc.innerHTML = `<button class="root-btn current" data-path="">${state.scope === 'usb' ? '外部 U 盘' : localLabel}</button>`;
    return;
  }
  const p = L.path;
  const items = [{ label: state.scope === 'usb' ? '外部 U 盘' : localLabel, path: '' }];
  if (p.startsWith('/')) {
    let acc = '';
    for (const seg of p.split('/').filter(Boolean)) {
      acc += '/' + seg;
      items.push({ label: seg, path: acc });
    }
  } else {
    const root = p.slice(0, 3);
    items.push({ label: p.slice(0, 2), path: root });
    let acc = root;
    const rest = p.slice(3).split('\\').filter(Boolean);
    for (const seg of rest) {
      acc = acc.endsWith('\\') ? acc + seg : acc + '\\' + seg;
      items.push({ label: seg, path: acc });
    }
  }
  bc.innerHTML = items.map((it, i) => {
    const cur = i === items.length - 1;
    const title = it.path || (state.scope === 'usb' ? '外部 U 盘总览' : `${localLabel}总览`);
    return `${i ? '<span class="sep">›</span>' : ''}<button class="${cur ? 'current' : ''} ${i === 0 ? 'root-btn' : ''}" data-path="${esc(it.path)}" title="${esc(title)}">${esc(it.label)}</button>`;
  }).join('');
}

/* ------------------------------ 图表 ------------------------------ */

function setupChart() {
  const ro = new ResizeObserver(() => {
    clampChartView();
    drawChart();
  });
  ro.observe(chart.wrap);

  const canvas = chart.canvas;

  canvas.addEventListener('mousemove', (e) => {
    if (chart.view.dragging) {
      const dx = e.clientX - chart.view.lastX;
      const dy = e.clientY - chart.view.lastY;
      chart.view.lastX = e.clientX;
      chart.view.lastY = e.clientY;
      if (dx || dy) {
        chart.view.ox += dx;
        chart.view.oy += dy;
        chart.view.moved = true;
        clampChartView();
        drawChart();
        hideTooltip();
      }
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = chart.rects.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) || null;
    if (hit !== chart.hover) {
      chart.hover = hit;
      drawChart();
    }
    if (hit) showTooltip(e, hit.item);
    else hideTooltip();
  });

  canvas.addEventListener('mousedown', (e) => {
    if (chart.view.scale <= 1) return;
    chart.view.dragging = true;
    chart.view.moved = false;
    chart.view.lastX = e.clientX;
    chart.view.lastY = e.clientY;
    canvas.classList.add('dragging');
    e.preventDefault();
  });

  window.addEventListener('mouseup', () => {
    if (!chart.view.dragging) return;
    chart.view.dragging = false;
    canvas.classList.remove('dragging');
    setTimeout(() => {
      chart.view.moved = false;
    }, 0);
  });

  canvas.addEventListener('mouseleave', () => {
    chart.hover = null;
    hideTooltip();
    drawChart();
  });

  canvas.addEventListener('click', () => {
    if (chart.view.moved) {
      chart.view.moved = false;
      return;
    }
    const item = chart.hover && chart.hover.item;
    if (!item) return;
    if (item.isOther) return;
    if (item.isDir || item.isDrive) loadDir(item.path);
    else openFileDetail(item);
  });

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = chart.rects.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) || null;
    const item = hit ? hit.item : chart.hover && chart.hover.item;
    if (item && !item.isOther && item.path) revealPath(item.path);
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const factor = e.deltaY < 0 ? 1.2 : 0.83;
    zoomChartAt(e.clientX - rect.left, e.clientY - rect.top, factor);
  }, { passive: false });

  $('#zoomIn').addEventListener('click', () => {
    zoomChartAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1.25);
  });
  $('#zoomOut').addEventListener('click', () => {
    zoomChartAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 0.8);
  });
  $('#zoomReset').addEventListener('click', () => resetChartZoom(true));

  $('#view2d').addEventListener('click', () => setViewMode('2d'));
  $('#view3d').addEventListener('click', () => setViewMode('3d'));
  $('#viewNeural').addEventListener('click', () => setViewMode('neural'));
  $('#viewTree').addEventListener('click', () => setViewMode('tree'));
  $('#threeAuto').addEventListener('click', () => {
    if (!three.ready) return;
    three.auto = !three.auto;
    $('#threeAuto').classList.toggle('active', three.auto);
  });
  $('#threeReset').addEventListener('click', () => reset3DView());
}

function clampChartView() {
  const v = chart.view;
  const cv = chart.canvas;
  if (!cv) return;
  const w = cv.clientWidth;
  const h = cv.clientHeight;
  if (v.scale <= 1.001) {
    v.scale = 1;
    v.ox = 0;
    v.oy = 0;
  } else {
    const cw = w * v.scale;
    const ch = h * v.scale;
    v.ox = Math.min(0, Math.max(w - cw, v.ox));
    v.oy = Math.min(0, Math.max(h - ch, v.oy));
  }
  const label = $('#zoomReset');
  if (label) label.textContent = v.scale === 1 ? '1:1' : Math.round(v.scale * 100) + '%';
  cv.classList.toggle('zoomed', v.scale > 1);
}

function zoomChartAt(px, py, factor) {
  const v = chart.view;
  const oldScale = v.scale;
  const newScale = Math.max(1, Math.min(8, oldScale * factor));
  const bx = (px - v.ox) / oldScale;
  const by = (py - v.oy) / oldScale;
  v.scale = newScale;
  v.ox = px - bx * newScale;
  v.oy = py - by * newScale;
  clampChartView();
  drawChart();
}

function resetChartZoom(draw) {
  chart.view.scale = 1;
  chart.view.ox = 0;
  chart.view.oy = 0;
  chart.view.moved = false;
  clampChartView();
  if (draw) drawChart();
}

function buildChartItems() {
  const L = state.listing;
  if (!L) return [];
  let items = L.children
    .filter((c) => c.size != null && c.size > 0)
    .map((c) => ({ ...c, value: c.size }))
    .sort((a, b) => b.value - a.value);

  const MAX = 280;
  if (items.length > MAX) {
    const rest = items.slice(MAX);
    const sum = rest.reduce((s, c) => s + c.value, 0);
    items = items.slice(0, MAX);
    if (sum > 0) {
      items.push({
        name: `其他 ${rest.length} 项`,
        size: sum,
        value: sum,
        isDir: false,
        isOther: true,
        drive: items[0] ? items[0].drive : '',
        path: null,
      });
    }
  }
  return items;
}

function renderChart() {
  chart.items = buildChartItems();
  chart.hover = null;
  const empty = $('#chartEmpty');
  if (!chart.items.length) {
    empty.classList.remove('hidden');
    empty.textContent = state.listing && state.listing.scanning
      ? '索引正在建立，稍候即可看到大小分布…'
      : '此目录没有已索引的文件';
    chart.rects = [];
    const ctx = chart.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, chart.canvas.width, chart.canvas.height);
  } else {
    empty.classList.add('hidden');
  }

  const drives = [...new Set(chart.items.map((i) => i.drive).filter(Boolean))].slice(0, 8);
  $('#legend').innerHTML = drives
    .map((d) => `<span class="lg"><i class="sw" style="background:${driveColor(d)}"></i>${esc(d)}</span>`)
    .join('');

  drawChart();

  if (state.view3d) {
    if (three.lastPath !== state.path) {
      three.lastPath = state.path;
      build3D(true);
    } else {
      schedule3D();
    }
  } else if (state.viewNeural) {
    if (neural.lastPath !== state.path || neural.lastScope !== state.scope) {
      neural.lastPath = state.path;
      neural.lastScope = state.scope;
      buildNeural(true);
    } else {
      scheduleNeural();
    }
  } else if (state.viewTree) {
    treeEnsureData();
    scheduleTreeDraw();
  }
}

function layoutTreemap(items, x, y, w, h) {
  const rects = [];
  if (!items.length || w <= 0 || h <= 0) return rects;
  const total = items.reduce((s, i) => s + i.value, 0);
  if (!total) return rects;
  const scale = (w * h) / total;
  let rest = items.map((i) => ({ item: i, area: i.value * scale }));
  let rx = x;
  let ry = y;
  let rw = w;
  let rh = h;

  const worst = (row, side) => {
    let sum = 0;
    for (const it of row) sum += it.area;
    const t = sum / side;
    let worstRatio = 0;
    for (const it of row) {
      const other = it.area / t;
      const ratio = Math.max(t / other, other / t);
      if (ratio > worstRatio) worstRatio = ratio;
    }
    return worstRatio;
  };

  while (rest.length) {
    const side = Math.min(rw, rh);
    if (side <= 0) break;
    let count = 1;
    let best = worst([rest[0]], side);
    while (count < rest.length) {
      const cand = rest.slice(0, count + 1);
      const ratio = worst(cand, side);
      if (ratio > best * 1.02) break;
      best = ratio;
      count += 1;
    }
    const row = rest.slice(0, count);
    rest = rest.slice(count);
    let rowArea = 0;
    for (const it of row) rowArea += it.area;
    if (rowArea <= 0) continue;

    if (rw >= rh) {
      const sw = rowArea / rh;
      let cy = ry;
      for (const it of row) {
        const ih = it.area / sw;
        rects.push({ item: it.item, x: rx, y: cy, w: sw, h: ih });
        cy += ih;
      }
      rx += sw;
      rw -= sw;
    } else {
      const sh = rowArea / rw;
      let cx = rx;
      for (const it of row) {
        const iw = it.area / sh;
        rects.push({ item: it.item, x: cx, y: ry, w: iw, h: sh });
        cx += iw;
      }
      ry += sh;
      rh -= sh;
    }
  }
  return rects;
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function fitText(ctx, text, maxWidth) {
  if (!text) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxWidth) t = t.slice(0, -1);
  return t + '…';
}

function drawChart() {
  const canvas = chart.canvas;
  if (!canvas) return;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = chart.ctx;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!chart.items.length) return;

  const pad = 8;
  const baseRects = layoutTreemap(chart.items, pad, pad, w - pad * 2, h - pad * 2);
  const view = chart.view;
  const rects = [];
  for (const base of baseRects) {
    const x = base.x * view.scale + view.ox;
    const y = base.y * view.scale + view.oy;
    const rw = base.w * view.scale;
    const rh = base.h * view.scale;
    if (x + rw < 0 || y + rh < 0 || x > w || y > h) continue;
    rects.push({ item: base.item, x, y, w: rw, h: rh });
  }
  chart.rects = rects;

  const hashName = (s) => {
    let n = 0;
    for (const ch of String(s)) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
    return n;
  };

  for (const r of rects) {
    const item = r.item;
    const color = item.isOther ? '#7f8da8' : driveColor(item.drive);
    const hovered = !!chart.hover && chart.hover.item === item;
    const tint = hashName(item.name);
    const alpha = item.isDrive
      ? 0.3
      : item.isDir
        ? 0.25 + (tint % 5) * 0.03
        : 0.15 + (tint % 3) * 0.025;
    const x = r.x + 1;
    const y = r.y + 1;
    const rw = Math.max(0, r.w - 2);
    const rh = Math.max(0, r.h - 2);
    if (rw < 2 || rh < 2) continue;

    roundRectPath(ctx, x, y, rw, rh, 4);
    ctx.fillStyle = hexA(color, hovered ? alpha + 0.16 : alpha);
    ctx.fill();
    if (hovered) {
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      ctx.fill();
    }
    ctx.strokeStyle = hovered ? hexA(color, 0.85) : 'rgba(255,255,255,0.07)';
    ctx.lineWidth = hovered ? 1.4 : 1;
    ctx.stroke();

    if (rw < 34 || rh < 20) continue;

    ctx.save();
    roundRectPath(ctx, x, y, rw, rh, 4);
    ctx.clip();
    const textX = x + 7;
    const maxText = rw - 12;
    ctx.textBaseline = 'top';

    if (item.isDrive && rw >= 130 && rh >= 86) {
      const cx = x + rw / 2;
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(242,247,255,0.97)';
      ctx.font = '700 32px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.fillText(item.name, cx, y + rh / 2 - 48);
      ctx.fillStyle = '#dce8ff';
      ctx.font = '600 15px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.fillText(`已索引 ${fmtBytes(item.size)}`, cx, y + rh / 2 - 2);
      if (item.capacity) {
        ctx.fillStyle = 'rgba(214,228,250,0.66)';
        ctx.font = '11.5px "Segoe UI", "Microsoft YaHei", sans-serif';
        const used = item.capacity - (item.free || 0);
        ctx.fillText(
          `磁盘已用 ${fmtBytes(used)} / ${fmtBytes(item.capacity)} · 剩余 ${fmtBytes(item.free)}`,
          cx,
          y + rh / 2 + 26
        );
      }
      ctx.textAlign = 'left';
      ctx.restore();
      continue;
    }

    if (rw >= 64 && rh >= 42) {
      ctx.fillStyle = 'rgba(238,245,255,0.95)';
      ctx.font = '600 12px "Segoe UI", "Microsoft YaHei", sans-serif';
      const name = fitText(ctx, item.name, maxText);
      ctx.fillText(name, textX, y + 6);

      ctx.font = '500 10.5px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = 'rgba(214,228,250,0.75)';
      const label = item.isOther
        ? fmtBytes(item.size)
        : `${fmtBytes(item.size)} · ${item.drive || ''}`;
      ctx.fillText(fitText(ctx, label, maxText), textX, y + 22);
    } else if (rw >= 38 && rh >= 22) {
      ctx.fillStyle = 'rgba(232,241,255,0.92)';
      ctx.font = '600 10.5px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.fillText(fitText(ctx, item.name, maxText), textX, y + 5);
    }
    ctx.restore();
  }
}

function showTooltip(e, item) {
  const tip = $('#tooltip');
  const wrapRect = chart.wrap.getBoundingClientRect();
  const x = e.clientX - wrapRect.left;
  const y = e.clientY - wrapRect.top;

  const drive = item.drive ? `<span class="tt-drive">${esc(item.drive)}</span>` : '';
  const meta = item.isDir
    ? `${fmtNum(item.files)} 个文件 · ${fmtNum(item.dirs)} 个文件夹`
    : item.isOther
      ? `其余 ${item.name.replace(/[^\d]/g, '')} 个项目的合计`
      : '文件';
  const pathLine = item.path ? `<div class="tt-row">${esc(item.path)}</div>` : '';
  tip.innerHTML = `
    <div class="tt-name">${esc(item.name)}${drive}</div>
    <div class="tt-size">${fmtBytes(item.size)}<small>${fmtNum(item.size)} 字节</small></div>
    <div class="tt-row">${meta}</div>
    ${pathLine}
    ${item.isDir || item.isDrive ? '<div class="tt-row" style="color:#8fb4ff">点击进入 →</div>' : ''}
  `;
  tip.classList.remove('hidden');

  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  let left = x + 16;
  let top = y + 16;
  if (left + tw > chart.wrap.clientWidth - 6) left = x - tw - 14;
  if (top + th > chart.wrap.clientHeight - 6) top = y - th - 14;
  tip.style.left = Math.max(4, left) + 'px';
  tip.style.top = Math.max(4, top) + 'px';
}

function hideTooltip() {
  $('#tooltip').classList.add('hidden');
}

/* ------------------------------ 表格 ------------------------------ */

function setSort(key) {
  if (state.sortKey === key) state.sortDir *= -1;
  else {
    state.sortKey = key;
    state.sortDir = key === 'name' ? 1 : -1;
  }
  renderTable();
}

function sortRows(rows) {
  const key = state.sortKey;
  const dir = state.sortDir;
  rows.sort((a, b) => {
    if (key === 'name') return dir * a.name.localeCompare(b.name, 'zh-CN');
    if (key === 'drive') return dir * String(a.drive).localeCompare(String(b.drive));
    if (key === 'mtime') return dir * ((a.mtime || 0) - (b.mtime || 0));
    return dir * ((a.size || 0) - (b.size || 0));
  });
  return rows;
}

function renderTable() {
  const L = state.listing;
  const tbody = $('#tableBody');
  if (!L) return;
  const rows = sortRows(L.children.slice());
  const totalSize = rows.reduce((s, c) => s + (c.size || 0), 0) || L.size || 1;

  const html = rows.map((c) => {
    const color = driveColor(c.drive);
    const pct = c.size != null ? Math.min(100, (c.size / totalSize) * 100) : 0;
    const isDir = !!c.isDir;
    const icon = isDir ? (c.isDrive ? ICONS.drive : ICONS.folder) : ICONS.file;
    const name = c.name;
    const pending = c.size == null || (isDir && c.state === 'queued' && !c.size);
    const sizeHtml = pending
      ? '<div class="size-main pending" data-tip="这个文件夹还在统计中，大小暂时没有算完。">待统计</div>'
      : `<div class="size-main" data-tip="${esc(`这个文件有 ${fmtBytes(c.size)} 大。\n${isDir ? '文件夹的大小是里面所有文件加起来的大小。' : ''}1 GB 等于 1024 MB。`)}">${fmtBytes(c.size)}</div><div class="size-exact">${fmtNum(c.size)} 字节</div>`;
    const files = isDir ? (c.files == null ? '—' : fmtNum(c.files)) : '1';
    const filesTip = isDir
      ? `这个文件夹里一共有 ${c.files == null ? '未知' : fmtNum(c.files)} 个文件。`
      : '这是一个文件，所以数量是 1。';
    const mtime = isDir && !c.mtime ? '—' : fmtDateTime(c.mtime);
    const mtimeTip = c.mtime ? `最后一次修改是在 ${fmtDateTime(c.mtime)}。` : '暂时没有记录修改时间。';
    const pctTip = `这个文件或文件夹，占当前目录总大小的 ${pct.toFixed(1)}%。`;
    return `
      <tr data-path="${esc(c.path)}" data-dir="${isDir ? 1 : 0}" data-name="${esc(name)}"
          data-size="${c.size == null ? 0 : c.size}" data-mtime="${c.mtime || 0}" data-drive="${esc(c.drive)}">
        <td>
          <div class="td-name">
            <span class="ficon ${isDir ? '' : 'file'}" style="${isDir ? `color:${color};background:${hexA(color, 0.13)}` : ''}">${icon}</span>
            <div class="name-text">
              <div class="name-main" title="${esc(name)}" data-tip="${esc(`${isDir ? '文件夹' : '文件'}：${name}\n完整路径：${c.path}\n放在：${c.drive || '未知'} 磁盘`)}">${esc(name)}</div>
              <div class="name-path" title="${esc(c.path)}">${esc(c.path)}</div>
            </div>
          </div>
        </td>
        <td class="col-size">${sizeHtml}</td>
        <td><span class="drive-badge" data-tip="${esc(`这个文件放在 ${c.drive || '未知'} 磁盘。`)}" style="color:${color};background:${hexA(color, 0.12)};border-color:${hexA(color, 0.26)}"><i class="drive-dot" style="background:${color}"></i>${esc(c.drive || '—')}</span></td>
        <td class="col-files"><span data-tip="${esc(filesTip)}">${files}</span></td>
        <td>
          <div class="share">
            <div class="share-bar"><i style="width:${pct.toFixed(1)}%;background:${color}"></i></div>
            <span class="share-text" data-tip="${esc(pctTip)}">${pct.toFixed(1)}%</span>
          </div>
        </td>
        <td class="td-time" data-tip="${esc(mtimeTip)}">${mtime}</td>
      </tr>`;
  });

  // 大目录先渲染前 250 行，其余分块追加，避免一次性布局 1000+ 行卡住界面。
  const token = ++state.tableRenderToken;
  if (state.tableAppendTimer) {
    clearTimeout(state.tableAppendTimer);
    state.tableAppendTimer = null;
  }
  const FIRST = 250;
  const CHUNK = 250;
  tbody.innerHTML = html.slice(0, FIRST).join('');
  let cursor = FIRST;
  const append = () => {
    if (token !== state.tableRenderToken) return;
    if (cursor >= html.length) {
      state.tableAppendTimer = null;
      return;
    }
    tbody.insertAdjacentHTML('beforeend', html.slice(cursor, cursor + CHUNK).join(''));
    cursor += CHUNK;
    if (cursor < html.length) {
      state.tableAppendTimer = setTimeout(append, 0);
    } else {
      state.tableAppendTimer = null;
    }
  };
  if (html.length > FIRST) state.tableAppendTimer = setTimeout(append, 0);

  $$('.file-table th.sortable').forEach((th) => {
    const active = th.dataset.sort === state.sortKey;
    th.classList.toggle('active', active);
    const arrow = th.querySelector('.arrow');
    if (arrow) arrow.remove();
    if (active) {
      const span = document.createElement('span');
      span.className = 'arrow';
      span.textContent = state.sortDir === 1 ? '↑' : '↓';
      th.appendChild(span);
    }
  });
}

/* ------------------------------ 实时变化 ------------------------------ */

function pushFeed(items) {
  if (!Array.isArray(items) || !items.length) return;
  for (const it of items) {
    if (!it || !it.path) continue;
    state.feed.unshift(it);
  }
  if (state.feed.length > 100) state.feed.length = 100;
  renderFeed();
}

function renderFeed() {
  const box = $('#feed');
  $('#feedCount').textContent = fmtNum(state.feed.length);
  if (!state.feed.length) {
    box.innerHTML = '<div class="feed-empty">文件的新增、修改、删除会实时出现在这里。</div>';
    return;
  }
  const html = state.feed.slice(0, 60).map((it) => {
    const deleted = it.kind === 'delete';
    const isDir = it.kind === 'dir';
    const sizeText = deleted
      ? '已删除'
      : isDir
        ? '文件夹'
        : fmtBytes(it.size);
    const color = driveColor(it.drive);
    return `
      <div class="feed-item ${deleted ? 'del' : ''}">
        <span class="ft">${fmtClock(it.time)}</span>
        <span class="fdr"><span class="drive-badge" style="color:${color};background:${hexA(color, 0.1)};border-color:${hexA(color, 0.22)};font-size:9.5px;padding:1px 5px">${esc(it.drive || '')}</span></span>
        <div class="feed-main">
          <div class="feed-name" title="${esc(it.path)}">${esc(it.name)}</div>
          <div class="feed-meta"><span class="fsz">${sizeText}</span> · ${esc(it.path)}</div>
        </div>
      </div>`;
  }).join('');
  box.innerHTML = html;
  box.scrollTop = 0;
}

function tick() {
  if (document.body.classList.contains('mini-mode')) return;
  const s = state.status;
  const now = Date.now();
  if (!s || now - (s.now || 0) > 5000) {
    refreshStatusFallback();
  }
  if (!s || !s.scanning) return;
  if (!state.listing || state.listing.overview || !state.path) return;
  if (now - state.lastAutoRefresh > 4500) {
    state.lastAutoRefresh = now;
    loadDir(state.path, { silent: true });
  }
}

let lastFallbackAt = 0;

async function refreshStatusFallback() {
  if (Date.now() - lastFallbackAt < 4000) return;
  lastFallbackAt = Date.now();
  try {
    const res = await fetch('/api/status', { cache: 'no-store' });
    if (res.ok) applyStatus(await res.json());
  } catch {}
}

function onInvalidate(data) {
  if (!data || !Array.isArray(data.paths) || !state.path) return;
  const related = data.paths.some((p) => within(state.path, p) || within(p, state.path));
  if (!related) return;
  clearTimeout(state.refreshTimer);
  state.refreshTimer = setTimeout(() => {
    loadDir(state.path, { silent: true });
  }, 300);
}

/* ------------------------------ 树状图数据 ------------------------------ */

const TREE_ROOT_ID = '__tree_root__';
const TREE_STAR_LIMIT_LOCAL = 420;
const TREE_STAR_LIMIT_USB = 180;
const TREE_TOP_FILE_LIMIT = 200;
const SEARCH_RESULT_LIMIT = 40;

function treeNodeEnsure(id, data) {
  let node = treeState.nodes.get(id);
  if (!node) {
    node = {
      id,
      name: '',
      path: null,
      parentId: null,
      drive: '',
      isRoot: false,
      isDrive: false,
      isDir: true,
      isFile: false,
      size: null,
      files: null,
      dirs: null,
      mtime: 0,
      source: 'base',
      isSearchResult: false,
      children: [],
      depth: 0,
      x: 0,
      y: 0,
    };
    treeState.nodes.set(id, node);
  }
  const d = data || {};
  if (d.name !== undefined && (!node.isDrive || !node.name)) node.name = d.name;
  if (d.path !== undefined) node.path = d.path;
  if (d.parentId !== undefined) node.parentId = d.parentId;
  if (d.drive !== undefined && d.drive) node.drive = d.drive;
  if (d.isRoot !== undefined) node.isRoot = !!d.isRoot;
  if (d.isDrive !== undefined) node.isDrive = !!d.isDrive;
  if (d.isDir !== undefined) node.isDir = !!d.isDir;
  if (d.isFile !== undefined) node.isFile = !!d.isFile;
  if (d.size !== undefined) node.size = d.size;
  if (d.files !== undefined) node.files = d.files;
  if (d.dirs !== undefined) node.dirs = d.dirs;
  if (d.mtime !== undefined) node.mtime = d.mtime;
  if (d.source !== undefined) node.source = d.source;
  if (d.isSearchResult) node.isSearchResult = true;
  return node;
}

function treeEnsureRoot() {
  return treeNodeEnsure(TREE_ROOT_ID, {
    name: '根目录',
    path: null,
    parentId: null,
    isRoot: true,
    isDrive: false,
    isDir: true,
    isFile: false,
    source: 'base',
  });
}

function treeEnsureDrive(drive) {
  const rootPath = slashPath(drive.root || (drive.letter ? drive.letter + ':\\' : ''));
  if (!rootPath) return null;
  const id = pathKey(rootPath);
  const existed = treeState.nodes.get(id);
  const fallback = drive.removable ? '外部 U 盘' : '系统硬盘';
  const label = [drive.letter, drive.volumeName || fallback].filter(Boolean).join(' ');
  const node = treeNodeEnsure(id, {
    name: existed && existed.name ? existed.name : label,
    path: rootPath,
    parentId: TREE_ROOT_ID,
    drive: drive.letter,
    isDrive: true,
    isDir: true,
    isFile: false,
    files: drive.files,
    dirs: drive.dirs,
    size: drive.bytes,
    source: 'base',
  });
  if (existed && existed.name && existed.name !== drive.letter && !existed.isSearchResult) {
    // keep a nicer drive label once the real volume name has arrived
    node.name = existed.name;
  }
  if (!node.name) node.name = label;
  node.isDrive = true;
  node.isDir = true;
  node.isFile = false;
  node.parentId = TREE_ROOT_ID;
  return node;
}

function treeAddPath(rawPath, item, source) {
  const parts = pathLabelParts(rawPath);
  if (!parts.length) return null;
  const isSearch = source === 'search';
  let parentId = TREE_ROOT_ID;
  let node = null;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const id = pathKey(part.path);
    if (!id) continue;
    const isLast = i === parts.length - 1;
    const existing = treeState.nodes.get(id);
    const driveNode = (i === 0 && /^[A-Za-z]:$/.test(part.name)) || !!(existing && existing.isDrive);
    const driveLetter = driveNode
      ? part.name.toUpperCase()
      : (item && item.drive) || (node && node.drive) || '';
    const leafIsFile = isLast && item && (item.isDir === false || item.isFile === true);
    const name = driveNode && existing && existing.name ? existing.name : part.name;
    node = treeNodeEnsure(id, {
      name,
      path: part.path,
      parentId,
      drive: driveLetter,
      isDrive: driveNode,
      isDir: !leafIsFile,
      isFile: !!leafIsFile,
      size: isLast && item ? item.size : undefined,
      files: isLast && item ? item.files : undefined,
      dirs: isLast && item ? item.dirs : undefined,
      mtime: isLast && item ? item.mtime : undefined,
      source: source || 'base',
      isSearchResult: isSearch && isLast,
    });
    if (driveNode) {
      node.isDrive = true;
      node.isDir = true;
      node.isFile = false;
      node.parentId = TREE_ROOT_ID;
    }
    parentId = id;
  }
  return node;
}

function treeRebuildChildren() {
  for (const node of treeState.nodes.values()) node.children = [];
  for (const node of treeState.nodes.values()) {
    if (!node.parentId) continue;
    const parent = treeState.nodes.get(node.parentId);
    if (parent) parent.children.push(node);
  }
}

function treeAddStarBranches(data, removable) {
  if (!data || !Array.isArray(data.nodes) || !data.nodes.length) return;
  const byParent = new Map();
  for (const item of data.nodes) {
    if (!item || !item.path) continue;
    if (item.parent) {
      const key = pathKey(item.parent);
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(item);
    }
  }
  const topLimit = removable ? 2 : 4;
  const childLimit = removable ? 1 : 2;
  const drives = (state.status && state.status.drives) || [];
  for (const drive of drives) {
    if (!!drive.removable !== !!removable) continue;
    const rootKey = pathKey(drive.root);
    const children = (byParent.get(rootKey) || [])
      .filter((item) => item.path && !item.isOther)
      .sort((a, b) => (b.size || 0) - (a.size || 0))
      .slice(0, topLimit);
    for (const child of children) {
      treeAddPath(child.path, {
        name: child.name,
        drive: child.drive || drive.letter,
        isDir: true,
        size: child.size,
        files: child.files,
        dirs: child.dirs,
      }, 'base');
      const grand = (byParent.get(pathKey(child.path)) || [])
        .filter((item) => item.path && !item.isOther)
        .sort((a, b) => (b.size || 0) - (a.size || 0))
        .slice(0, childLimit);
      for (const sub of grand) {
        treeAddPath(sub.path, {
          name: sub.name,
          drive: sub.drive || drive.letter,
          isDir: true,
          size: sub.size,
          files: sub.files,
          dirs: sub.dirs,
        }, 'base');
      }
    }
  }
}

function treeAddTopFiles() {
  if (!Array.isArray(treeState.topFiles) || !treeState.topFiles.length) return;
  const removeAt = new Map();
  const drives = (state.status && state.status.drives) || [];
  for (const drive of drives) removeAt.set(drive.letter, !!drive.removable);
  const buckets = new Map();
  for (const file of treeState.topFiles) {
    if (!file || !file.path) continue;
    const letter = String(file.drive || '').slice(0, 2).toUpperCase();
    if (!buckets.has(letter)) buckets.set(letter, []);
    buckets.get(letter).push(file);
  }
  for (const [letter, files] of buckets) {
    const take = removeAt.get(letter) ? 2 : 3;
    files
      .slice()
      .sort((a, b) => (b.size || 0) - (a.size || 0))
      .slice(0, take)
      .forEach((file) => {
        treeAddPath(file.path, {
          name: file.name,
          drive: file.drive || letter,
          isDir: false,
          isFile: true,
          size: file.size,
          mtime: file.mtime || 0,
        }, 'base');
      });
  }
}

function treeRebuildModel() {
  treeState.nodes = new Map();
  treeState.hover = null;
  hideTreeTip();
  const root = treeNodeEnsure(TREE_ROOT_ID, {
    name: '根目录', path: null, parentId: null, isRoot: true, isDrive: false, isDir: true, isFile: false,
  });
  root.children = [];
  const drives = ((state.status && state.status.drives) || []).slice().sort((a, b) => {
    if (!!a.removable !== !!b.removable) return a.removable ? 1 : -1;
    return String(a.letter).localeCompare(String(b.letter));
  });
  for (const drive of drives) treeEnsureDrive(drive);
  treeAddStarBranches(treeState.starLocal, false);
  treeAddStarBranches(treeState.starUsb, true);
  treeAddTopFiles();
  for (const item of searchState.results || []) {
    if (item && item.path) treeAddPath(item.path, item, 'search');
  }
  if (searchState.selectedItem && searchState.selectedItem.path) {
    treeAddPath(searchState.selectedItem.path, searchState.selectedItem, 'selected');
  }
  treeRebuildChildren();
  treeState.modelVersion += 1;
  if (state.viewTree) scheduleTreeDraw();
}

function treeDriveSignature() {
  const drives = (state.status && state.status.drives) || [];
  return drives
    .map((d) => `${d.letter}:${d.removable ? 'u' : 'l'}:${d.volumeName || ''}`)
    .sort()
    .join('|');
}

async function treeEnsureData(force) {
  if (!treeState.nodes.size) treeRebuildModel();
  if (!force && treeState.loaded && Date.now() - treeState.fetchedAt < 60000) return;
  if (treeState.loading) return treeState.loading;
  treeState.loading = Promise.all([
    fetch(`/api/star?scope=local&limit=${TREE_STAR_LIMIT_LOCAL}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null)).catch(() => null),
    fetch(`/api/star?scope=usb&limit=${TREE_STAR_LIMIT_USB}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null)).catch(() => null),
    fetch(`/api/top?limit=${TREE_TOP_FILE_LIMIT}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null)).catch(() => null),
  ])
    .then(([local, usb, top]) => {
      treeState.starLocal = local;
      treeState.starUsb = usb;
      treeState.topFiles = top && Array.isArray(top.files) ? top.files : [];
      treeState.loaded = true;
      treeState.fetchedAt = Date.now();
      treeState.driveSig = treeDriveSignature();
      treeRebuildModel();
      if (state.viewTree) scheduleTreeDraw();
    })
    .catch(() => {
      treeState.loaded = true;
      treeState.fetchedAt = Date.now();
      treeRebuildModel();
    })
    .finally(() => {
      treeState.loading = null;
    });
  return treeState.loading;
}

function treeOnStatusChange() {
  const sig = treeDriveSignature();
  if (sig === treeState.driveSig) return;
  treeState.driveSig = sig;
  treeState.loaded = false;
  if ((state.viewTree || searchState.phase !== 'idle') && treeState.nodes.size) {
    treeEnsureData(true);
  } else if (treeState.nodes.size) {
    treeRebuildModel();
  }
}

function searchNeedsTree() {
  return state.viewTree || searchState.phase !== 'idle';
}

/* ------------------------------ 搜索 ------------------------------ */

function scoreSearchItem(item, query) {
  const q = String(query || '').trim().toLowerCase();
  const name = String(item.name || '').toLowerCase();
  const full = slashPath(item.path || '').toLowerCase();
  const inName = name.indexOf(q);
  let score = 0;
  let label = '路径匹配';
  if (name === q) {
    score = 1200;
    label = '完全匹配';
  } else if (inName === 0) {
    score = 980 - Math.min(180, (name.length - q.length) * 5);
    label = '前缀匹配';
  } else if (inName > 0) {
    score = 820 - Math.min(200, inName * 7 + (name.length - q.length) * 2);
    label = '包含匹配';
  } else {
    const inPath = full.indexOf(q);
    if (inPath >= 0) {
      score = 520 - Math.min(180, inPath * 2 + (full.length - q.length));
      label = '路径匹配';
    } else {
      const tokens = q.split(/\s+/).filter(Boolean);
      if (tokens.length > 1) {
        const hits = tokens.filter((token) => name.includes(token) || full.includes(token)).length;
        if (hits) {
          score = 360 + hits * 80;
          label = '多词匹配';
        }
      }
    }
  }
  if (!score && !name.includes(q) && !full.includes(q)) return { score: 0, label: '' };
  if (item.isDir) score -= 12;
  const size = Number(item.size) || 0;
  if (size > 0) score += Math.min(25, Math.log2(size + 2) * 0.6);
  return { score, label };
}

function normalizeSearchResults(data, query) {
  const combined = [];
  for (const item of (data && data.dirs) || []) {
    if (!item || !item.path) continue;
    const scored = scoreSearchItem(item, query);
    if (!scored.score) continue;
    combined.push({
      name: item.name || slashPath(item.path).split('/').pop() || '',
      path: slashPath(item.path),
      isDir: true,
      isFile: false,
      size: Number(item.size) || 0,
      files: Number(item.files) || 0,
      dirs: Number(item.dirs) || 0,
      drive: item.drive || '',
      mtime: 0,
      score: scored.score,
      matchLabel: scored.label,
      revealed: false,
    });
  }
  for (const item of (data && data.files) || []) {
    if (!item || !item.path) continue;
    const scored = scoreSearchItem(item, query);
    if (!scored.score) continue;
    combined.push({
      name: item.name || slashPath(item.path).split('/').pop() || '',
      path: slashPath(item.path),
      isDir: false,
      isFile: true,
      size: Number(item.size) || 0,
      files: 0,
      dirs: 0,
      drive: item.drive || '',
      mtime: Number(item.mtime) || 0,
      score: scored.score,
      matchLabel: scored.label,
      revealed: false,
    });
  }
  const seen = new Set();
  const unique = [];
  for (const item of combined) {
    const key = pathKey(item.path);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  unique.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.name.length !== b.name.length) return a.name.length - b.name.length;
    return a.path.localeCompare(b.path);
  });
  return unique.slice(0, SEARCH_RESULT_LIMIT);
}

function updateSearchRankPanel() {
  const panel = $('#searchRankPanel');
  const list = $('#searchRankList');
  const note = $('#searchRankNote');
  if (!panel || !list) return;
  const phase = searchState.phase;
  const results = searchState.results;
  const show = phase === 'searching' || phase === 'done' ||
    (phase === 'focused' && results.length > 0 && searchState.rankVisible);
  panel.classList.toggle('hidden', !show);
  if (!show) return;
  if (note) {
    if (phase === 'searching') note.textContent = `搜索中 ${searchState.revealed}/${results.length || '…'}`;
    else if (phase === 'done') note.textContent = results.length ? `${results.length} 个匹配` : '没有找到匹配项';
    else note.textContent = `${results.length} 个匹配`;
  }
  if (!results.length) {
    const text = phase === 'searching' ? '正在搜索…' : '没有找到匹配的文件';
    list.innerHTML = `<div class="search-rank-empty">${esc(text)}</div>`;
    return;
  }
  const hoverKey = searchState.hoverPath ? pathKey(searchState.hoverPath) : '';
  list.innerHTML = results.map((item, index) => {
    const active = hoverKey && pathKey(item.path) === hoverKey;
    const color = driveColor(item.drive || '?');
    const meta = item.isDir
      ? `文件夹 · ${fmtNum(item.files || 0)} 个文件 · ${fmtBytes(item.size)}`
      : `文件 · ${fmtBytes(item.size)}`;
    return `<button type="button" class="search-rank-item${active ? ' hovered' : ''}" data-search-index="${index}" title="${esc(slashPath(item.path))}">
      <span class="sr-rank" style="color:${color}">${String(index + 1).padStart(2, '0')}</span>
      <span class="sr-body">
        <b>${esc(item.name)}</b>
        <small>${esc(slashPath(item.path))}</small>
        <em>${esc(item.matchLabel)} · ${esc(meta)}</em>
      </span>
    </button>`;
  }).join('');
}

function setSearchHoverPath(path) {
  const next = path ? slashPath(path) : null;
  if (pathKey(searchState.hoverPath || '') === pathKey(next || '')) return;
  searchState.hoverPath = next;
  const hoverKey = next ? pathKey(next) : '';
  for (const row of $$('#searchRankList .search-rank-item')) {
    const item = searchState.results[Number(row.dataset.searchIndex)];
    row.classList.toggle('hovered', !!(hoverKey && item && pathKey(item.path) === hoverKey));
  }
  redrawSearchVisuals();
}

function redrawSearchVisuals() {
  if (state.viewTree) scheduleTreeDraw();
}

function clearSearchVisuals() {
  searchState.litPaths = new Set();
  searchState.hoverPath = null;
  searchState.selectedPath = null;
  searchState.selectedItem = null;
  searchState.charge = null;
  clearTimeout(searchState.chargeTimer);
  clearTimeout(searchState.revealTimer);
  refreshNeuralSearchOverlay();
}

function resetSearchState(clearInput) {
  searchState.token += 1;
  clearTimeout(searchState.revealTimer);
  clearTimeout(searchState.chargeTimer);
  searchState.phase = 'idle';
  searchState.query = '';
  searchState.results = [];
  searchState.revealed = 0;
  searchState.rankVisible = false;
  clearSearchVisuals();
  if (clearInput) {
    const input = $('#search');
    if (input) input.value = '';
  }
  treeRebuildModel();
  updateSearchRankPanel();
  redrawSearchVisuals();
}

function searchFocusState() {
  if (searchState.phase === 'idle' || searchState.phase === 'done') {
    searchState.phase = 'focused';
    redrawSearchVisuals();
  }
}

function searchBlurState() {
  if (searchState.phase !== 'focused') return;
  searchState.phase = searchState.results.length ? 'done' : 'idle';
  updateSearchRankPanel();
  redrawSearchVisuals();
}

function searchInputChanged() {
  const input = $('#search');
  if (!input) return;
  const q = input.value.trim();
  if (!q) {
    resetSearchState(false);
    return;
  }
  searchState.token += 1;
  clearTimeout(searchState.revealTimer);
  clearTimeout(searchState.chargeTimer);
  if (searchState.results.length || searchState.phase === 'searching') {
    searchState.results = [];
    searchState.litPaths = new Set();
    searchState.hoverPath = null;
    searchState.selectedPath = null;
    searchState.selectedItem = null;
    searchState.charge = null;
    searchState.revealed = 0;
    searchState.rankVisible = false;
    refreshNeuralSearchOverlay();
    treeRebuildModel();
    updateSearchRankPanel();
  }
  searchState.phase = 'focused';
  searchState.query = q;
  redrawSearchVisuals();
}

function revealSearchStep(token, index) {
  if (token !== searchState.token || searchState.phase !== 'searching') return;
  if (index >= searchState.results.length) {
    searchState.phase = 'done';
    updateSearchRankPanel();
    redrawSearchVisuals();
    return;
  }
  const item = searchState.results[index];
  item.revealed = true;
  for (const prefix of pathPrefixes(item.path)) searchState.litPaths.add(prefix);
  searchState.revealed = index + 1;
  const note = $('#searchRankNote');
  if (note) note.textContent = `搜索中 ${searchState.revealed}/${searchState.results.length}`;
  for (const row of $$('#searchRankList .search-rank-item')) {
    if (Number(row.dataset.searchIndex) === index) row.classList.add('revealed');
  }
  redrawSearchVisuals();
  const delay = searchState.results.length > 24 ? 55 : 85;
  searchState.revealTimer = setTimeout(() => revealSearchStep(token, index + 1), delay);
}

async function startSearch() {
  const input = $('#search');
  if (!input) return;
  const q = input.value.trim();
  if (!q) {
    resetSearchState(true);
    return;
  }
  const token = ++searchState.token;
  clearTimeout(searchState.revealTimer);
  clearTimeout(searchState.chargeTimer);
  searchState.phase = 'searching';
  searchState.query = q;
  searchState.results = [];
  searchState.revealed = 0;
  searchState.rankVisible = true;
  searchState.litPaths = new Set();
  searchState.hoverPath = null;
  searchState.selectedPath = null;
  searchState.selectedItem = null;
  searchState.charge = null;
  refreshNeuralSearchOverlay();
  treeRebuildModel();
  updateSearchRankPanel();
  redrawSearchVisuals();
  if (state.viewTree && !treeState.loaded) treeEnsureData().catch(() => {});
  try {
    const res = await fetch('/api/search?q=' + encodeURIComponent(q), { cache: 'no-store' });
    const data = await res.json();
    if (token !== searchState.token) return;
    if (!res.ok) throw new Error(data.error || '搜索失败');
    searchState.results = normalizeSearchResults(data, q);
    searchState.phase = 'searching';
    searchState.revealed = 0;
    treeRebuildModel();
    refreshNeuralSearchOverlay();
    updateSearchRankPanel();
    redrawSearchVisuals();
    if (!searchState.results.length) {
      searchState.phase = 'done';
      updateSearchRankPanel();
      redrawSearchVisuals();
      return;
    }
    revealSearchStep(token, 0);
  } catch (err) {
    if (token !== searchState.token) return;
    searchState.phase = 'done';
    searchState.results = [];
    updateSearchRankPanel();
    redrawSearchVisuals();
    toast('搜索失败：' + err.message);
  }
}

function doSearch(q) {
  const input = $('#search');
  if (input) input.value = q || '';
  startSearch();
}

function hideSearch() {
  resetSearchState(true);
}

/* ------------------------------ 树状图绘制 ------------------------------ */

function treeNodeKey(node) {
  return node && node.isRoot ? TREE_ROOT_ID : pathKey(node && node.path);
}

function treeNodeItem(node) {
  return {
    name: node.name,
    path: node.path,
    drive: node.drive,
    isDir: !!node.isDir,
    isFile: !!node.isFile,
    isDrive: !!node.isDrive,
    size: node.size,
    files: node.files,
    dirs: node.dirs,
    mtime: node.mtime,
  };
}

function startPathCharge(rawPath, item) {
  const path = slashPath(rawPath);
  if (!path) return;
  const prefixes = pathPrefixes(path);
  if (!prefixes.length) return;
  const name = (item && item.name) || path.split('/').filter(Boolean).pop() || path;
  const target = {
    name,
    path,
    drive: (item && item.drive) || (/^[A-Za-z]:$/.test(prefixes[0].toUpperCase()) ? prefixes[0].toUpperCase() : ''),
    isDir: !!(item && item.isDir),
    isFile: !!(item && (item.isFile === true || item.isDir === false)),
    size: item && item.size != null ? item.size : null,
    files: item && item.files != null ? item.files : null,
    dirs: item && item.dirs != null ? item.dirs : null,
    mtime: item && item.mtime ? item.mtime : 0,
  };
  searchState.selectedPath = path;
  searchState.selectedItem = target;
  if (!treeState.nodes.has(TREE_ROOT_ID)) treeRebuildModel();
  treeAddPath(path, target, 'selected');
  treeRebuildChildren();
  const charge = {
    path,
    keys: [TREE_ROOT_ID].concat(prefixes),
    startedAt: performance.now(),
    duration: 950,
  };
  searchState.charge = charge;
  clearTimeout(searchState.chargeTimer);
  searchState.chargeTimer = setTimeout(() => {
    if (searchState.charge === charge) {
      searchState.charge = null;
      if (state.viewTree) scheduleTreeDraw();
    }
  }, 980);
  refreshNeuralSearchOverlay();
  if (state.viewTree) scheduleTreeDraw();
}

function setupTree() {
  treeState.wrap = $('#treeWrap');
  treeState.canvas = $('#treeCanvas');
  treeState.tip = $('#treeTip');
  if (!treeState.wrap || !treeState.canvas) return;
  treeState.ctx = treeState.canvas.getContext('2d');
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      resizeTree();
      if (state.viewTree) scheduleTreeDraw();
    }).observe(treeState.wrap);
  }
  const canvas = treeState.canvas;
  const hitAt = (event) => {
    if (!treePrepareLayout()) return null;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    let best = null;
    let bestDist = Infinity;
    for (const node of treeState.nodes.values()) {
      const d = Math.hypot(x - node.x, y - node.y);
      const radius = node.isRoot ? 14 : node.isDrive ? 11 : 9;
      if (d <= radius && d < bestDist) {
        best = node;
        bestDist = d;
      }
    }
    return best;
  };
  canvas.addEventListener('pointermove', (event) => {
    const node = hitAt(event);
    treeState.hover = node;
    if (node) showTreeTip(node, event.clientX, event.clientY);
    else hideTreeTip();
    scheduleTreeDraw();
  });
  canvas.addEventListener('mouseleave', () => {
    treeState.hover = null;
    hideTreeTip();
    scheduleTreeDraw();
  });
  canvas.addEventListener('click', (event) => {
    if (event.button !== 0) return;
    const node = hitAt(event);
    if (!node || node.isRoot) return;
    startPathCharge(node.path, treeNodeItem(node));
  });
  canvas.addEventListener('dblclick', (event) => {
    const node = hitAt(event);
    if (!node || !node.path) return;
    if (node.isDir || node.isDrive) loadDir(node.path);
    else revealPath(node.path);
  });
  canvas.addEventListener('contextmenu', (event) => {
    const node = hitAt(event);
    if (!node || !node.path) return;
    event.preventDefault();
    revealPath(node.path);
  });
}

function resizeTree() {
  if (!treeState.canvas || !treeState.wrap) return;
  const width = treeState.wrap.clientWidth || 900;
  const height = treeState.wrap.clientHeight || 460;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (treeState.width === width && treeState.height === height && treeState.dpr === dpr) return;
  treeState.width = width;
  treeState.height = height;
  treeState.dpr = dpr;
  treeState.canvas.width = Math.round(width * dpr);
  treeState.canvas.height = Math.round(height * dpr);
  treeState.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function scheduleTreeDraw() {
  if (!state.viewTree) return;
  if (treeState.raf) return;
  treeState.raf = requestAnimationFrame((ts) => {
    treeState.raf = 0;
    drawTree(ts);
    if (searchState.charge) scheduleTreeDraw();
  });
}

function treePrepareLayout() {
  const root = treeState.nodes.get(TREE_ROOT_ID);
  if (!root) return null;
  const W = treeState.width || treeState.wrap.clientWidth || 900;
  const H = treeState.height || treeState.wrap.clientHeight || 460;
  const marginX = Math.max(30, Math.min(60, W * 0.055));
  const top = 34;
  const bottom = 60;
  const drives = root.children.slice().sort((a, b) => {
    if (!!a.removable !== !!b.removable) return a.removable ? 1 : -1;
    return String(a.drive || a.name).localeCompare(String(b.drive || b.name));
  });
  root._depth = 0;
  root._leafCount = 0;
  const maxDepthRef = { value: 0 };
  const sortChildren = (node) => {
    node.children.sort((a, b) => (b.size || 0) - (a.size || 0) || String(a.name).localeCompare(String(b.name)));
    for (const child of node.children) sortChildren(child);
  };
  const calc = (node, depth) => {
    node._depth = depth;
    maxDepthRef.value = Math.max(maxDepthRef.value, depth);
    if (!node.children.length) {
      node._leafCount = 1;
      return;
    }
    let count = 0;
    for (const child of node.children) {
      calc(child, depth + 1);
      count += child._leafCount;
    }
    node._leafCount = count;
  };
  for (const drive of drives) {
    sortChildren(drive);
    calc(drive, 1);
    root._leafCount += drive._leafCount;
  }
  let cursor = 0;
  const assign = (node) => {
    if (!node.children.length) {
      node._leafStart = cursor;
      cursor += 1;
      return;
    }
    for (const child of node.children) assign(child);
    node._leafStart = node.children[0]._leafStart;
  };
  for (const drive of drives) assign(drive);
  const leafCount = Math.max(1, cursor);
  const usable = Math.max(1, W - marginX * 2);
  const slot = usable / leafCount;
  const maxDepth = Math.max(1, maxDepthRef.value);
  const levelGap = (H - top - bottom) / maxDepth;
  const assignPos = (node) => {
    node.x = marginX + (node._leafStart + node._leafCount / 2) * slot;
    node.y = H - bottom - node._depth * levelGap;
    for (const child of node.children) assignPos(child);
  };
  for (const drive of drives) assignPos(drive);
  root.x = W / 2;
  root.y = H - bottom;
  return { root, drives, leafCount, maxDepth, width: W, height: H };
}

function activeTreePathInfo() {
  const phase = searchState.phase;
  const focusDim = phase === 'focused';
  const hover = !!searchState.hoverPath;
  const searchDim = focusDim || hover || phase === 'searching' || phase === 'done';
  const pathSet = new Set();
  if (hover) {
    for (const prefix of pathPrefixes(searchState.hoverPath)) pathSet.add(prefix);
  } else if (phase === 'searching' || phase === 'done') {
    for (const key of searchState.litPaths) pathSet.add(key);
    if (searchState.selectedPath && !searchState.charge) {
      for (const prefix of pathPrefixes(searchState.selectedPath)) pathSet.add(prefix);
    }
  } else if (searchState.selectedPath && !searchState.charge) {
    for (const prefix of pathPrefixes(searchState.selectedPath)) pathSet.add(prefix);
  }
  return { focusDim, hover, searchDim, pathSet };
}

function drawTree(ts) {
  if (!state.viewTree) return;
  const ctx = treeState.ctx;
  const canvas = treeState.canvas;
  if (!ctx || !canvas) return;
  resizeTree();
  const W = treeState.width;
  const H = treeState.height;
  const now = ts || performance.now();
  ctx.clearRect(0, 0, W, H);
  ctx.save();
  ctx.strokeStyle = 'rgba(95,243,255,0.045)';
  ctx.lineWidth = 1;
  for (let x = 0; x < W; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, H);
    ctx.stroke();
  }
  for (let y = 0; y < H; y += 48) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(W, y + 0.5);
    ctx.stroke();
  }
  ctx.restore();
  const layout = treePrepareLayout();
  if (!layout) return;
  const { root, drives } = layout;
  const visual = activeTreePathInfo();
  const charge = searchState.charge;
  const chargeVisible = !!charge && !visual.hover && !visual.focusDim;
  let chargeProgress = 0;
  let chargeEdge = -1;
  if (chargeVisible) {
    const duration = Math.max(1, charge.duration || 950);
    chargeProgress = clampValue((now - charge.startedAt) / duration, 0, 1);
    const edges = Math.max(1, charge.keys.length - 1);
    chargeEdge = chargeProgress * edges;
  }
  const activeKeys = new Set(visual.pathSet);
  const chargeKeyIndex = new Map();
  if (charge) {
    for (let i = 0; i < charge.keys.length; i += 1) chargeKeyIndex.set(charge.keys[i], i);
  }
  const isLit = (node) => {
    if (visual.focusDim) return false;
    const key = treeNodeKey(node);
    if (visual.hover) return node.isRoot || activeKeys.has(key);
    if (charge) {
      if (chargeKeyIndex.has(key)) return chargeKeyIndex.get(key) <= chargeEdge + 0.001;
    }
    if (searchState.phase === 'searching' || searchState.phase === 'done') {
      if (node.isRoot) return activeKeys.size > 0 || !!charge;
      if (activeKeys.has(key)) return true;
      return false;
    }
    if (activeKeys.has(key)) return true;
    return node.isRoot || node.isDrive;
  };

  const edgeAlpha = (child, lit) => {
    if (visual.focusDim) return 0.14;
    if (visual.hover) return lit ? 0.56 : 0.12;
    if (visual.searchDim) return lit ? 0.45 : 0.12;
    return lit ? 0.35 : 0.17;
  };
  const edgeColor = (node, lit) => {
    if (!lit || visual.focusDim) return '#58626b';
    if (node.isRoot) return '#5ff3ff';
    return driveColor(node.drive || '?');
  };

  const edges = [];
  const walk = (node) => {
    for (const child of node.children) {
      edges.push([node, child]);
      walk(child);
    }
  };
  walk(root);

  ctx.save();
  ctx.lineWidth = 1;
  for (const [parent, child] of edges) {
    const childLit = isLit(child);
    let alpha = edgeAlpha(child, childLit);
    if (chargeVisible && chargeKeyIndex.has(treeNodeKey(child))) {
      const childIndex = chargeKeyIndex.get(treeNodeKey(child));
      const parentIndex = chargeKeyIndex.has(treeNodeKey(parent)) ? chargeKeyIndex.get(treeNodeKey(parent)) : -1;
      if (parentIndex >= 0 && childIndex > chargeEdge) {
        alpha = visual.searchDim && !visual.hover ? 0.12 : 0.17;
      }
    }
    ctx.strokeStyle = hexA(edgeColor(parent.isRoot ? parent : child, childLit), alpha);
    ctx.beginPath();
    const midY = (parent.y + child.y) / 2;
    ctx.moveTo(parent.x, parent.y);
    ctx.bezierCurveTo(parent.x, midY, child.x, midY, child.x, child.y);
    ctx.stroke();
  }
  ctx.restore();

  if (chargeVisible) {
    ctx.save();
    ctx.lineCap = 'round';
    const edgesCount = Math.max(1, charge.keys.length - 1);
    for (let i = 0; i < charge.keys.length - 1; i += 1) {
      const a = treeState.nodes.get(charge.keys[i]);
      const b = treeState.nodes.get(charge.keys[i + 1]);
      if (!a || !b) continue;
      const local = clampValue(chargeEdge - i, 0, 1);
      if (local <= 0) continue;
      const midY = (a.y + b.y) / 2;
      const tx = a.x + (b.x - a.x) * local;
      const ty = a.y + (b.y - a.y) * local;
      ctx.strokeStyle = hexA(driveColor(b.drive || a.drive || '?'), 0.9);
      ctx.lineWidth = 2.2;
      ctx.shadowColor = driveColor(b.drive || a.drive || '?');
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.bezierCurveTo(a.x, midY, tx, midY, tx, ty);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#f0fdff';
      ctx.beginPath();
      ctx.arc(tx, ty, local >= 1 ? 2.4 : 3.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  const nodeOrder = [];
  const collect = (node) => {
    nodeOrder.push(node);
    for (const child of node.children) collect(child);
  };
  collect(root);
  ctx.save();
  for (const node of nodeOrder) {
    const lit = isLit(node);
    const key = treeNodeKey(node);
    const depth = node._depth || 0;
    const color = node.isRoot ? '#5ff3ff' : driveColor(node.drive || '?');
    let alpha = 0.3;
    let fill = '#48525b';
    if (visual.focusDim) {
      alpha = 0.28;
      fill = '#4a555f';
    } else if (lit) {
      alpha = node.isRoot || node.isDrive ? 1 : clampValue(0.96 - depth * 0.065, 0.45, 0.96);
      fill = color;
    } else if (visual.searchDim) {
      alpha = 0.24;
      fill = '#48525b';
    } else {
      alpha = 0.39;
      fill = '#4d5862';
    }
    const radius = node.isRoot ? 9 : node.isDrive ? 7 : node.isFile ? 3.8 : 4.6;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(node.x, node.y, radius, 0, Math.PI * 2);
    ctx.fill();
    if (lit && !visual.focusDim) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.shadowColor = color;
      ctx.shadowBlur = node.isRoot || node.isDrive ? 18 : 9;
      ctx.stroke();
      ctx.shadowBlur = 0;
    }
    if (treeState.hover === node) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = '#f2fdff';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(node.x, node.y, radius + 4, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (key === TREE_ROOT_ID) {
      ctx.globalAlpha = 1;
      ctx.font = '600 12px "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = visual.focusDim ? '#6f7b85' : '#dffcff';
      ctx.fillText('根目录', node.x, Math.min(H - 8, node.y + 25));
    } else if (node.isDrive) {
      ctx.globalAlpha = 1;
      ctx.font = '600 11px "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = visual.focusDim ? '#6f7b85' : driveColor(node.drive || '?');
      const label = node.name.length > 22 ? node.name.slice(0, 21) + '…' : node.name;
      ctx.fillText(label, node.x, Math.max(14, node.y - 15));
    } else if (!visual.focusDim && searchState.selectedPath && treeNodeKey(node) === pathKey(searchState.selectedPath)) {
      ctx.globalAlpha = 1;
      ctx.font = '600 10px "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#e8fdff';
      const label = node.name.length > 28 ? node.name.slice(0, 27) + '…' : node.name;
      ctx.fillText(label, node.x, Math.max(14, node.y - 11));
    }
  }
  ctx.restore();
  if (!drives.length) {
    ctx.save();
    ctx.fillStyle = 'rgba(170,195,205,0.5)';
    ctx.font = '12px "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('等待磁盘信息…', W / 2, H / 2);
    ctx.restore();
  }
}

function showTreeTip(node, clientX, clientY) {
  const tip = treeState.tip;
  if (!tip) return;
  const item = treeNodeItem(node);
  const format = item.isDrive ? '硬盘' : item.isDir ? '文件夹' : '文件';
  const drive = item.drive ? `硬盘 ${item.drive}` : '';
  tip.innerHTML =
    `<div class="tt-name">${esc(item.name)}</div>` +
    `<div class="tt-meta">${esc(format)}${drive ? ' · ' + esc(drive) : ''}${item.size != null ? ' · ' + fmtBytes(item.size) : ''}</div>` +
    `<div class="tt-path">${esc(item.path ? slashPath(item.path) : '/')}</div>`;
  tip.classList.remove('hidden');
  const wrap = treeState.wrap.getBoundingClientRect();
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  let x = clientX - wrap.left + 14;
  let y = clientY - wrap.top + 14;
  if (x + tw > wrap.width - 8) x = clientX - wrap.left - tw - 14;
  if (y + th > wrap.height - 8) y = clientY - wrap.top - th - 14;
  tip.style.left = Math.max(6, x) + 'px';
  tip.style.top = Math.max(6, y) + 'px';
}

function hideTreeTip() {
  if (treeState.tip) treeState.tip.classList.add('hidden');
}


/* ------------------------------ 弹窗 ------------------------------ */

function openModal(title, sub, bodyHtml, kind) {
  $('#modalTitle').textContent = title;
  $('#modalSub').textContent = sub;
  $('#modalBody').innerHTML = bodyHtml;
  $('#modal').classList.remove('hidden');
  state.modalKind = kind || null;
}

function closeModal() {
  $('#modal').classList.add('hidden');
  state.modalKind = null;
  state.history.hoverIndex = -1;
}

/* ------------------------------ 文件类型统计 ------------------------------ */

async function openTypes() {
  try {
    const res = await fetch('/api/types?limit=200', { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '读取失败');
    const types = data.types || [];
    if (!types.length) {
      openModal('文件类型统计', '索引尚未建立完成', '<div class="sr-empty">暂时没有可统计的文件，请稍候…</div>', 'types');
      return;
    }
    const total = Math.max(1, data.totalBytes);
    const rows = types.map((t, i) => {
      const pct = (t.bytes / total) * 100;
      const color = PALETTE[i % PALETTE.length];
      const ext = t.ext === '(无扩展名)' ? '无扩展名' : '.' + t.ext;
      return `<div class="type-row">
        <span class="type-ext" title="${esc(ext)}">${esc(ext)}</span>
        <div class="type-bar"><i style="width:${Math.max(0.4, pct).toFixed(2)}%;background:${color}"></i></div>
        <span class="type-size">${fmtBytes(t.bytes)}</span>
        <span class="type-pct">${pct.toFixed(1)}%</span>
        <span class="type-files">${fmtNum(t.files)} 个</span>
      </div>`;
    }).join('');

    const body = `
      <div class="types-summary">
        <div class="ts"><b>${fmtBytes(data.totalBytes)}</b><span>已统计总大小</span></div>
        <div class="ts"><b>${fmtNum(data.totalFiles)}</b><span>文件数量</span></div>
        <div class="ts"><b>${fmtNum(data.typeCount)}</b><span>扩展名种类</span></div>
      </div>
      <div class="type-head"><span>扩展名</span><span></span><span>大小</span><span>占比</span><span>文件数</span></div>
      ${rows}
    `;
    const totalIndex = state.status ? state.status.totals.bytes : data.totalBytes;
    openModal(
      '文件类型统计',
      `按扩展名聚合 · 当前索引合计 ${fmtBytes(totalIndex)} · 共 ${fmtNum(data.totalFiles)} 个文件`,
      body,
      'types'
    );
  } catch (err) {
    toast('加载类型统计失败：' + err.message);
  }
}

/* ------------------------------ 历史趋势 ------------------------------ */

const HISTORY_RANGES = [
  [1, '1 小时'],
  [6, '6 小时'],
  [24, '24 小时'],
  [168, '7 天'],
];

function historyShell(hours) {
  const tabs = HISTORY_RANGES.map(
    ([h, label]) => `<button type="button" data-range="${h}" class="${h === hours ? 'active' : ''}">${label}</button>`
  ).join('');
  return `
    <div class="hist-toolbar">
      <div class="range-tabs" id="histRanges">${tabs}</div>
      <div class="hist-legend" id="histLegend"></div>
    </div>
    <div class="hist-summary" id="histSummary"></div>
    <div class="hist-wrap" id="histWrap">
      <canvas id="historyCanvas"></canvas>
      <div class="chart-tip hidden" id="histTip"></div>
    </div>
    <div class="hist-note" id="histNote">正在读取历史数据…</div>
  `;
}

async function openHistory(hours) {
  const h = hours || state.history.range || 24;
  state.history.range = h;
  state.history.points = [];
  state.history.hoverIndex = -1;
  state.history.hoverT = null;
  openModal('历史趋势', '总大小随时间变化 · 每分钟采样一次 · 保留最近 7 天', historyShell(h), 'history');
  const cv = $('#historyCanvas');
  if (cv) {
    cv.addEventListener('mousemove', onHistoryMove);
    cv.addEventListener('mouseleave', () => {
      state.history.hoverIndex = -1;
      hideHistTip();
      drawHistoryChart();
    });
  }
  await loadHistoryRange(h);
}

async function loadHistoryRange(hours) {
  state.history.range = hours;
  $$('#histRanges button').forEach((b) => b.classList.toggle('active', Number(b.dataset.range) === hours));
  const note = $('#histNote');
  if (note) note.textContent = '正在读取历史数据…';
  try {
    const res = await fetch('/api/history?hours=' + hours, { cache: 'no-store' });
    const data = await res.json();
    if (state.modalKind !== 'history') return;
    state.history.points = data.points || [];
    state.history.drives = data.drives || [];
    state.history.interval = data.intervalSeconds || 60;
    for (const d of state.history.drives) {
      if (state.history.series[d] === undefined) state.history.series[d] = true;
    }
    state.history.hoverIndex = -1;
    renderHistoryLegend();
    renderHistorySummary();
    updateHistoryNote(data);
    drawHistoryChart();
  } catch (err) {
    if (note) note.textContent = '读取历史数据失败：' + err.message;
  }
}

function historySeriesDefs() {
  const defs = [{ key: 'total', label: '总计', color: '#f0f6ff', get: (p) => p.bytes }];
  for (const d of state.history.drives) {
    defs.push({
      key: d,
      label: d,
      color: driveColor(d),
      get: (p) => (p.drives && p.drives[d] ? p.drives[d].bytes : 0),
    });
  }
  return defs;
}

function renderHistoryLegend() {
  const box = $('#histLegend');
  if (!box) return;
  const defs = historySeriesDefs();
  box.innerHTML = defs
    .map(
      (d) =>
        `<span class="chip ${state.history.series[d.key] !== false ? 'on' : ''}" data-series="${esc(d.key)}"><i class="sw" style="background:${d.color}"></i>${esc(d.label)}</span>`
    )
    .join('');
}

function toggleHistorySeries(key) {
  state.history.series[key] = state.history.series[key] === false;
  renderHistoryLegend();
  drawHistoryChart();
}

function renderHistorySummary() {
  const box = $('#histSummary');
  if (!box) return;
  const pts = state.history.points;
  const latest = pts.length ? pts[pts.length - 1] : null;
  const first = pts.length ? pts[0] : null;
  const current = state.status ? state.status.totals.bytes : latest ? latest.bytes : 0;
  const files = state.status ? state.status.totals.files : latest ? latest.files : 0;
  const delta = latest && first ? latest.bytes - first.bytes : 0;
  const deltaClass = delta >= 0 ? 'up' : 'down';
  const rangeLabel = HISTORY_RANGES.find(([h]) => h === state.history.range);
  box.innerHTML = `
    <div><b>${fmtBytes(current)}</b><span>当前已索引大小</span></div>
    <div class="delta ${deltaClass}"><b>${delta >= 0 ? '+' : '−'}${fmtBytes(Math.abs(delta))}</b><span>区间变化 · ${rangeLabel ? rangeLabel[1] : ''}</span></div>
    <div><b>${fmtNum(files)}</b><span>文件数量</span></div>
    <div><b>${fmtNum(pts.length)}</b><span>采样点</span></div>
  `;
}

function updateHistoryNote() {
  const note = $('#histNote');
  if (!note) return;
  const pts = state.history.points;
  if (!pts.length) {
    note.textContent = '暂无历史数据：服务运行约 1 分钟后会出现第一个采样点。';
    return;
  }
  note.textContent = `共 ${pts.length} 个采样点 · 每分钟采样一次 · 数据保留 7 天 · 全部保存在本机`;
}

function downsampleHistory(points, max) {
  if (points.length <= max) return points;
  const out = [];
  const step = (points.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(points[Math.round(i * step)]);
  return out;
}

function fmtAxisTime(t, hours) {
  const d = new Date(t);
  if (hours >= 48) return `${d.getMonth() + 1}/${d.getDate()}`;
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function drawHistoryChart() {
  const cv = $('#historyCanvas');
  if (!cv) return;
  const wrap = $('#histWrap');
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const pts = state.history.points;
  if (!pts || pts.length < 2) {
    ctx.fillStyle = '#64718c';
    ctx.font = '12px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('正在积累历史数据…（每分钟采样一次，约 1 分钟后出现曲线）', w / 2, h / 2);
    return;
  }

  const defs = historySeriesDefs();
  let active = defs.filter((d) => state.history.series[d.key] !== false);
  if (!active.length) active = [defs[0]];

  const sampled = downsampleHistory(pts, 420);
  let min = Infinity;
  let max = -Infinity;
  for (const p of sampled) {
    for (const d of active) {
      const v = d.get(p);
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!isFinite(min)) return;
  if (max === min) max = min + 1;
  const pad = (max - min) * 0.12;
  min = Math.max(0, min - pad);
  max += pad;

  const m = { l: 68, r: 18, t: 16, b: 30 };
  const plotW = Math.max(10, w - m.l - m.r);
  const plotH = Math.max(10, h - m.t - m.b);
  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  const span = t1 - t0 || 60000;
  const xOf = (t) => m.l + ((t - t0) / span) * plotW;
  const yOf = (v) => m.t + plotH - ((v - min) / (max - min)) * plotH;

  ctx.font = '10px "Segoe UI", "Microsoft YaHei", sans-serif';
  for (let i = 0; i <= 4; i++) {
    const y = m.t + plotH - (plotH * i) / 4;
    ctx.strokeStyle = 'rgba(148, 170, 210, 0.09)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(m.l, y);
    ctx.lineTo(w - m.r, y);
    ctx.stroke();
    ctx.fillStyle = '#64718c';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(fmtBytes(min + ((max - min) * i) / 4), m.l - 8, y);
  }
  for (let i = 0; i <= 4; i++) {
    const x = m.l + (plotW * i) / 4;
    const t = t0 + (span * i) / 4;
    ctx.fillStyle = '#64718c';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(fmtAxisTime(t, state.history.range), x, h - m.b + 10);
  }

  for (const d of active) {
    if (d.key === 'total') {
      ctx.beginPath();
      for (let i = 0; i < sampled.length; i++) {
        const p = sampled[i];
        const x = xOf(p.t);
        const y = yOf(d.get(p));
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.lineTo(xOf(sampled[sampled.length - 1].t), m.t + plotH);
      ctx.lineTo(xOf(sampled[0].t), m.t + plotH);
      ctx.closePath();
      const g = ctx.createLinearGradient(0, m.t, 0, m.t + plotH);
      g.addColorStop(0, 'rgba(79, 140, 255, 0.22)');
      g.addColorStop(1, 'rgba(79, 140, 255, 0.01)');
      ctx.fillStyle = g;
      ctx.fill();
    }
    ctx.beginPath();
    let started = false;
    let prevT = 0;
    for (const p of sampled) {
      if (started && p.t - prevT > state.history.interval * 1000 * 5) started = false;
      const x = xOf(p.t);
      const y = yOf(d.get(p));
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
      prevT = p.t;
    }
    ctx.strokeStyle = d.color;
    ctx.lineWidth = d.key === 'total' ? 2.2 : 1.3;
    ctx.globalAlpha = d.key === 'total' ? 1 : 0.8;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  const hi = state.history.hoverIndex;
  if (hi >= 0 && pts[hi]) {
    const p = pts[hi];
    const x = xOf(p.t);
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, m.t);
    ctx.lineTo(x, m.t + plotH);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const d of active) {
      const y = yOf(d.get(p));
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fillStyle = d.color;
      ctx.fill();
      ctx.strokeStyle = '#0a1019';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
}

function onHistoryMove(e) {
  const cv = $('#historyCanvas');
  if (!cv) return;
  const pts = state.history.points;
  if (pts.length < 2) return;
  const rect = cv.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const m = { l: 68, r: 18 };
  const plotW = rect.width - m.l - m.r;
  if (plotW <= 0) return;
  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  const t = t0 + ((x - m.l) / plotW) * (t1 - t0);
  let best = 0;
  let bd = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const dist = Math.abs(pts[i].t - t);
    if (dist < bd) {
      bd = dist;
      best = i;
    }
  }
  state.history.hoverIndex = best;
  state.history.hoverT = pts[best].t;
  drawHistoryChart();
  showHistTip(e, pts[best]);
}

function showHistTip(e, point) {
  const tip = $('#histTip');
  const wrap = $('#histWrap');
  if (!tip || !wrap) return;
  const defs = historySeriesDefs().filter((d) => state.history.series[d.key] !== false);
  const rows = defs
    .map(
      (d) =>
        `<div class="ct-row"><span>${d.key === 'total' ? '总计' : esc(d.label)}</span><b>${fmtBytes(d.get(point))}</b></div>`
    )
    .join('');
  tip.innerHTML = `
    <div class="ct-time">${fmtDateTime(point.t)}</div>
    ${rows}
    <div class="ct-row" style="color:var(--muted)"><span>文件数</span><b>${fmtNum(point.files)}</b></div>
  `;
  tip.classList.remove('hidden');
  const wrapRect = wrap.getBoundingClientRect();
  const x = e.clientX - wrapRect.left;
  const y = e.clientY - wrapRect.top;
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  let left = x + 14;
  let top = y + 14;
  if (left + tw > wrap.clientWidth - 6) left = x - tw - 14;
  if (top + th > wrap.clientHeight - 6) top = y - th - 14;
  tip.style.left = Math.max(4, left) + 'px';
  tip.style.top = Math.max(4, top) + 'px';
}

function hideHistTip() {
  $('#histTip').classList.add('hidden');
}

function onHistoryEvent(point) {
  if (state.modalKind !== 'history') return;
  const pts = state.history.points;
  if (!pts.length || point.t > pts[pts.length - 1].t) pts.push(point);
  const cutoff = Date.now() - state.history.range * 3600 * 1000;
  while (pts.length && pts[0].t < cutoff) pts.shift();
  state.history.hoverIndex = -1;
  hideHistTip();
  renderHistorySummary();
  updateHistoryNote();
  drawHistoryChart();
}

/* ------------------------------ 设置 / 开机自启 ------------------------------ */

async function openSettings() {
  let info = { enabled: false, supported: false, command: '', key: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\\FileScope', position: 'top-right' };
  try {
    const res = await fetch('/api/autostart', { cache: 'no-store' });
    info = await res.json();
  } catch {}
  state.autostart = info;
  let mem = null;
  try {
    const res = await fetch('/api/memory', { cache: 'no-store' });
    mem = await res.json();
  } catch {}
  const s = state.status || {};
  const position = info.position === 'top-left' ? 'top-left' : 'top-right';
  const textScale = getTextScalePercent();
  const body = `
    <div class="setting-row">
      <div>
        <h3>开机自启</h3>
        <p>登录 Windows 后自动以小窗模式启动 FileScope，并继续在后台更新索引。</p>
        ${info.supported ? '' : '<p style="color:var(--amber)">当前是源码运行模式，一键自启仅在打包后的 FileScope.exe 中可用。</p>'}
        <div class="setting-meta" id="autostartCommand">${esc(info.command || '未注册启动项')}</div>
      </div>
      <button class="switch ${info.enabled ? 'on' : ''}" id="autostartSwitch" role="switch"
        aria-checked="${info.enabled ? 'true' : 'false'}" ${info.supported ? '' : 'disabled'}><i></i></button>
    </div>
    <div class="setting-row">
      <div>
        <h3>开机小窗位置</h3>
        <p>选择开机自启动后小窗停靠的屏幕角落。修改后下次开机自启动生效。</p>
      </div>
      <div class="position-picker" role="group" aria-label="开机小窗位置">
        <button type="button" class="position-btn ${position === 'top-left' ? 'active' : ''}"
          data-autostart-position="top-left" aria-pressed="${position === 'top-left' ? 'true' : 'false'}">左上角</button>
        <button type="button" class="position-btn ${position === 'top-right' ? 'active' : ''}"
          data-autostart-position="top-right" aria-pressed="${position === 'top-right' ? 'true' : 'false'}">右上角</button>
      </div>
    </div>
    <div class="setting-row">
      <div>
        <h3>文字大小</h3>
        <p>除标题类文字外，界面文字会整体放大。拖动滑块立即生效，下次启动继续使用。</p>
        <div class="setting-meta"><span id="textSizeValue">${textScale}%</span> · 默认 110% · 标题类文字保持原样</div>
      </div>
      <input class="text-size-range" id="textSizeRange" type="range" min="90" max="120" step="5"
        value="${textScale}" aria-label="文字大小">
    </div>
    <div class="setting-row">
      <div>
        <h3>内存占用</h3>
        <p>目录索引常驻内存；列表缓存、变化记录、历史采样都有固定上限，空闲时不会随运行时间持续增长。关闭窗口到托盘后，内嵌界面仍会占用一部分内存。</p>
        <div class="setting-meta">${
          mem
            ? `RSS ${fmtBytes(mem.rss)} · Heap ${fmtBytes(mem.heapUsed)} / ${fmtBytes(mem.heapTotal)} · 目录节点 ${fmtNum(mem.nodes)} · 历史点 ${fmtNum(mem.historyPoints)} · 列表缓存 ${fmtNum(mem.listingCache)}`
            : '读取失败'
        }</div>
      </div>
    </div>
    <div class="setting-row">
      <div>
        <h3>数据与版本</h3>
        <p>历史趋势数据保存在本机，每分钟一个采样点，保留 7 天。文件路径、大小等索引数据只存在内存中。</p>
        <div class="setting-meta">版本 ${esc(s.version || '—')} · 数据目录 ${esc(s.dataDir || '—')}</div>
        <div class="setting-meta">启动项 ${esc(info.key || '')}</div>
      </div>
    </div>
    <div class="setting-row">
      <div>
        <h3>隐私</h3>
        <p>FileScope 只在本机运行，只监听 127.0.0.1；不会上传任何文件名或大小信息。</p>
      </div>
    </div>
  `;
  openModal('设置', 'FileScope · 本机运行，不联网', body, 'settings');
}

async function toggleAutostart() {
  const info = state.autostart;
  if (!info || !info.supported) return;
  const sw = $('#autostartSwitch');
  if (!sw || sw.disabled) return;
  const next = !info.enabled;
  sw.disabled = true;
  try {
    const res = await fetch('/api/autostart', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: next }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '操作失败');
    state.autostart = data;
    sw.classList.toggle('on', !!data.enabled);
    sw.setAttribute('aria-checked', data.enabled ? 'true' : 'false');
    const cmd = $('#autostartCommand');
    if (cmd) cmd.textContent = data.command || '未注册启动项';
    toast(data.enabled ? '已开启开机自启' : '已关闭开机自启');
  } catch (err) {
    toast(err.message);
  } finally {
    sw.disabled = false;
  }
}

function updateAutostartPositionUI(position) {
  for (const btn of $$('[data-autostart-position]')) {
    const active = btn.dataset.autostartPosition === position;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

async function setAutostartPosition(position) {
  const next = position === 'top-left' ? 'top-left' : 'top-right';
  if (!state.autostart || state.autostart.position === next) return;
  const buttons = $$('[data-autostart-position]');
  for (const btn of buttons) btn.disabled = true;
  try {
    const res = await fetch('/api/autostart', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ position: next }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '保存失败');
    state.autostart = data;
    updateAutostartPositionUI(data.position);
    toast(`开机小窗位置已设为${data.position === 'top-left' ? '左上角' : '右上角'}`);
  } catch (err) {
    toast(err.message);
  } finally {
    for (const btn of buttons) btn.disabled = false;
  }
}

function openPath(path) {
  if (!path) return;
  fetch('/api/open?path=' + encodeURIComponent(path))
    .then(async (r) => {
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || '打开失败');
    })
    .catch((err) => toast('无法打开：' + err.message));
}

function revealPath(path) {
  if (!path) return;
  const now = Date.now();
  if (state.lastRevealPath === path && now - (state.lastRevealAt || 0) < 900) return;
  state.lastRevealPath = path;
  state.lastRevealAt = now;
  toast('正在打开文件所在位置…');
  fetch('/api/reveal?path=' + encodeURIComponent(path))
    .then(async (r) => {
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || '无法定位');
      toast('已打开所在文件夹');
    })
    .catch((err) => toast('无法打开所在位置：' + err.message));
}

// 原生 WebView2 会把这个函数作为右键定位的兜底入口。
window.__fileScopeRevealAt = function (x, y) {
  try {
    const el = document.elementFromPoint(x, y);
    const row = el && el.closest && el.closest('tr[data-path]');
    if (row && row.dataset.path) {
      revealPath(row.dataset.path);
      return row.dataset.path;
    }

    const canvasWrap = $('#canvasWrap');
    if (canvasWrap && !canvasWrap.classList.contains('hidden')) {
      const canvas = $('#treemap');
      const rect = canvas.getBoundingClientRect();
      const cx = x - rect.left;
      const cy = y - rect.top;
      const hit = chart.rects.find((r) => cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h);
      if (hit && hit.item && hit.item.path) {
        revealPath(hit.item.path);
        return hit.item.path;
      }
    }

    const threeWrap = $('#threeWrap');
    if (threeWrap && !threeWrap.classList.contains('hidden') && three.ready) {
      const hit = pick3D({ clientX: x, clientY: y });
      const item = hit && hit.userData && hit.userData.item;
      if (item && item.path) {
        revealPath(item.path);
        return item.path;
      }
    }

    const neuralWrap = $('#neuralWrap');
    if (neuralWrap && !neuralWrap.classList.contains('hidden')) {
      const canvas = $('#neuralCanvas');
      const rect = canvas.getBoundingClientRect();
      const nx = (x - rect.left) * (neural.width / (rect.width || 1));
      const ny = (y - rect.top) * (neural.height / (rect.height || 1));
      let best = null;
      let bestDist = Infinity;
      for (const node of neuralDisplayNodes()) {
        const d = Math.hypot(nx - node.cx, ny - node.cy);
        if (d < (node.rScreen || node.r) + 10 && d < bestDist) {
          best = node;
          bestDist = d;
        }
      }
      if (best && best.item && best.item.path) {
        revealPath(best.item.path);
        return best.item.path;
      }
    }
  } catch {}
  return '';
};

function openFileDetail(item) {
  const color = driveColor(item.drive);
  const exact = fmtNum(item.size);
  let dirPath;
  if (item.path.startsWith('/')) {
    const idx = item.path.lastIndexOf('/');
    dirPath = idx <= 0 ? '/' : item.path.slice(0, idx);
  } else {
    dirPath = item.path.replace(/\\[^\\]+$/, '') || item.drive + '\\';
  }
  openModal(item.name, '文件详情', `
    <div class="detail-grid">
      <div class="detail-size" style="grid-column:1/-1">${fmtBytes(item.size)}<div class="detail-exact">${exact} 字节</div></div>
      <dt>所在磁盘</dt>
      <dd><span class="drive-badge" style="color:${color};background:${hexA(color, 0.12)};border-color:${hexA(color, 0.26)}"><i class="drive-dot" style="background:${color}"></i>${esc(item.drive || '—')}</span></dd>
      <dt>完整路径</dt>
      <dd style="font-size:11.5px;color:#b9c9e6">${esc(item.path)}</dd>
      <dt>修改时间</dt>
      <dd>${item.mtime ? fmtDateTime(item.mtime) : '—'}</dd>
      <dt>类型</dt>
      <dd>${item.isDir ? '文件夹' : '文件'}</dd>
    </div>
    <div class="detail-actions">
      ${item.isDir ? '' : `<button class="btn" data-action="open" data-path="${esc(item.path)}">打开文件</button>`}
      <button class="btn" data-action="reveal" data-path="${esc(item.path)}">在资源管理器中显示</button>
      <button class="btn ghost" data-action="opendir" data-path="${esc(dirPath)}">打开所在文件夹</button>
    </div>
  `);
}

async function openTopFiles() {
  try {
    const res = await fetch('/api/top?limit=300');
    const data = await res.json();
    const files = data.files || [];
    const rows = files.map((f, i) => {
      const color = driveColor(f.drive);
      return `
        <tr data-path="${esc(f.path)}" data-name="${esc(f.name)}" data-size="${f.size}" data-drive="${esc(f.drive)}" data-mtime="${f.mtime || 0}">
          <td class="top-rank">${i + 1}</td>
          <td><div class="top-name">${esc(f.name)}</div><div class="top-path">${esc(f.path)}</div></td>
          <td class="top-size">${fmtBytes(f.size)}<div class="size-exact">${fmtNum(f.size)} 字节</div></td>
          <td><span class="drive-badge" style="color:${color};background:${hexA(color, 0.12)};border-color:${hexA(color, 0.26)}"><i class="drive-dot" style="background:${color}"></i>${esc(f.drive)}</span></td>
          <td class="td-time">${fmtDateTime(f.mtime)}</td>
        </tr>`;
    }).join('');

    openModal(
      '全盘最大文件',
      `${files.length} 个文件 · 按大小排序 · 点击查看详情`,
      `<table class="top-table">
        <thead><tr><th>#</th><th>文件</th><th>大小</th><th>磁盘</th><th>修改时间</th></tr></thead>
        <tbody id="topBody">${rows}</tbody>
      </table>`
    );

    const topBody = $('#topBody');
    topBody.addEventListener('click', (e) => {
      const tr = e.target.closest('tr');
      if (!tr) return;
      openFileDetail({
        name: tr.dataset.name,
        path: tr.dataset.path,
        size: Number(tr.dataset.size),
        drive: tr.dataset.drive,
        mtime: Number(tr.dataset.mtime) || 0,
      });
    });
  } catch {
    toast('加载最大文件失败');
  }
}

/* ------------------------------ 系统监控面板 ------------------------------ */

let hintTarget = null;

function setupHints() {
  const tip = $('#hintTip');
  if (!tip) return;
  const hide = () => {
    hintTarget = null;
    tip.classList.add('hidden');
  };
  const place = (x, y) => {
    tip.classList.remove('hidden');
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let left = x + 16;
    let top = y + 18;
    if (left + tw > window.innerWidth - 10) left = x - tw - 16;
    if (top + th > window.innerHeight - 10) top = y - th - 14;
    tip.style.left = Math.max(8, left) + 'px';
    tip.style.top = Math.max(8, top) + 'px';
  };
  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-tip]');
    if (!el) return;
    const text = el.getAttribute('data-tip');
    if (!text) return;
    hintTarget = el;
    tip.textContent = text;
    place(e.clientX, e.clientY);
  });
  document.addEventListener('mousemove', (e) => {
    if (!hintTarget) return;
    if (!hintTarget.isConnected) return hide();
    place(e.clientX, e.clientY);
  });
  document.addEventListener('mouseout', (e) => {
    if (!hintTarget) return;
    const el = e.target.closest('[data-tip]');
    if (!el || el !== hintTarget) return;
    if (e.relatedTarget && el.contains(e.relatedTarget)) return;
    hide();
  });
  document.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
}

function bindTelemetry() {
  const procCard = $('#procCard');
  const memAlert = $('#memAlert');
  const jump = () => {
    const panel = $('#processPanel');
    if (panel) {
      panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
      panel.classList.add('proc-flash');
      setTimeout(() => panel.classList.remove('proc-flash'), 900);
    }
  };
  if (procCard) procCard.addEventListener('click', jump);
  if (memAlert) memAlert.addEventListener('click', jump);
}

function fmtSpeed(bps) {
  const n = Number(bps) || 0;
  if (n < 1024) return Math.round(n) + ' B/s';
  if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10 * 1024 ? 1 : 0) + ' KB/s';
  return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 2 : 1) + ' MB/s';
}

function renderNetwork(net) {
  if (!net) return;
  state.network = net;
  const down = $('#netDown');
  const up = $('#netUp');
  const note = $('#netNote');
  if (down) {
    down.textContent = fmtSpeed(net.down);
    down.dataset.tip =
      `下载速度：电脑刚刚从网络接收数据的速度，当前 ${fmtSpeed(net.down)}。\n` +
      `1 MB 等于 1024 KB，1 KB 等于 1024 B。`;
  }
  if (up) {
    up.textContent = fmtSpeed(net.up);
    up.dataset.tip =
      `上传速度：电脑刚刚向网络发送数据的速度，当前 ${fmtSpeed(net.up)}。\n` +
      `1 MB 等于 1024 KB，1 KB 等于 1024 B。`;
  }
  if (note) {
    note.textContent = net.error ? '不可用' : '实时吞吐';
    note.title = net.error || `累计 ↓ ${fmtBytes(net.totalDown)} · ↑ ${fmtBytes(net.totalUp)}`;
  }
  state.netHistory = Array.isArray(net.history) ? net.history : [];
  drawNetSpark(state.netHistory);
}

function drawNetSpark(history) {
  const cv = $('#netSpark');
  if (!cv) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = cv.clientWidth || 280;
  const h = 30;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(95,243,255,0.07)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i += 1) {
    const y = (h / 4) * i + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const pts = (history || []).slice(-60);
  if (pts.length < 2) return;
  let max = 1024;
  for (const p of pts) max = Math.max(max, p.down || 0, p.up || 0);
  const x = (i) => (i / (pts.length - 1)) * w;
  const y = (v) => h - 3 - (Math.min(v, max) / max) * (h - 6);

  ctx.beginPath();
  pts.forEach((p, i) => {
    const px = x(i);
    const py = y(p.down || 0);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.strokeStyle = 'rgba(95,243,255,0.95)';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(95,243,255,0.18)');
  grad.addColorStop(1, 'rgba(95,243,255,0)');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  pts.forEach((p, i) => {
    const px = x(i);
    const py = y(p.up || 0);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.strokeStyle = 'rgba(235,252,255,0.45)';
  ctx.lineWidth = 1;
  ctx.stroke();
}

async function refreshMemory() {
  if (document.body.classList.contains('mini-mode')) return;
  try {
    const res = await fetch('/api/memory', { cache: 'no-store' });
    if (!res.ok) return;
    const mem = await res.json();
    state.memory = mem;
    renderMemory(mem);
  } catch {}
}

function renderMemory(mem) {
  if (!mem) return;
  const jsHeap = performance.memory && performance.memory.usedJSHeapSize ? performance.memory.usedJSHeapSize : 0;
  const group = Number(mem.appProcesses) || 0;
  const appTotal = Math.max(group, (mem.rss || 0) + jsHeap);
  const appLimit = Number(mem.appLimit) || 0;
  const sys = mem.system || { total: 0, used: 0, free: 0 };
  const total = sys.total || 1;
  const used = sys.used || 0;
  const pct = total ? (used / total) * 100 : 0;

  const appEl = $('#appMem');
  if (appEl) {
    appEl.textContent = fmtBytes(appTotal);
    appEl.dataset.tip =
      `本软件内存：FileScope 现在一共用了多少内存，包含后台和界面。\n` +
      `当前 ${fmtBytes(appTotal)}；过去 7 天最高 ${appLimit ? fmtBytes(appLimit) : '记录中'}。\n` +
      `这个数值会保留 7 天，用来对比本软件的内存变化。`;
  }
  const appSub = $('#appMemSub');
  if (appSub) appSub.textContent = appLimit
    ? `7 天最高 ${fmtBytes(appLimit)} · 后台 ${fmtBytes(mem.rss)}`
    : `后台 ${fmtBytes(mem.rss)} · 界面 ${fmtBytes(jsHeap)}`;
  const appBar = $('#appMemBar');
  if (appBar) {
    appBar.style.width = appLimit
      ? Math.min(100, (appTotal / appLimit) * 100) + '%'
      : Math.min(100, (appTotal / total) * 100) + '%';
  }
  const limitEl = $('#appMemLimit');
  if (limitEl) {
    limitEl.textContent = appLimit ? `7 天最高 ${fmtBytes(appLimit)}` : '7 天最高 —';
    limitEl.title = appLimit
      ? `过去 7 天记录到的本软件最高内存：${fmtBytes(appLimit)}。`
      : '';
  }
  const appCard = $('#appMemCard');
  if (appCard) appCard.classList.remove('over-limit');

  const sysEl = $('#sysMem');
  if (sysEl) {
    sysEl.textContent = fmtBytes(used);
    sysEl.dataset.tip =
      `系统运行内存：电脑现在运行中的程序一共用了多少内存，总共多少，还剩多少。\n` +
      `当前已用 ${fmtBytes(used)}，总共 ${fmtBytes(total)}，还可以用 ${fmtBytes(sys.free)}。`;
  }
  const sysSub = $('#sysMemSub');
  if (sysSub) sysSub.textContent = `${fmtBytes(used)} / ${fmtBytes(total)} · 可用 ${fmtBytes(sys.free)}`;
  const sysBar = $('#sysMemBar');
  if (sysBar) sysBar.style.width = Math.min(100, pct) + '%';
  const ramPct = $('#ramPct');
  if (ramPct) {
    ramPct.textContent = pct.toFixed(1) + '%';
    ramPct.dataset.tip = `电脑运行内存已经用了 ${pct.toFixed(1)}%。`;
  }
}

function renderProcesses(p) {
  if (!p) return;
  state.processes = p;
  if (p.at && p.at === state.lastProcAt) return;
  if (p.at) state.lastProcAt = p.at;
  if (hintTarget && hintTarget.closest && hintTarget.closest('#procList')) return;
  const list = Array.isArray(p.list) ? p.list : [];
  const threshold = Number(p.threshold) || 0;
  const total = Number(p.total) || list.length;
  const top = list[0] || null;
  const alert = p.alert || null;

  const countEl = $('#procCount');
  if (countEl) {
    countEl.textContent = total ? `${total} 个` : '—';
    countEl.dataset.tip = `现在检测到 ${total} 个正在运行的程序。`;
  }
  const topEl = $('#procTop');
  if (topEl) {
    topEl.textContent = top ? top.name : '—';
    topEl.dataset.tip = top
      ? `${top.name} 是现在占用内存最多的程序，大约 ${fmtBytes(top.ws)}。\n点击这里可以查看完整的程序列表。`
      : '暂时没有程序数据。';
  }
  const topSub = $('#procTopSub');
  if (topSub) {
    topSub.textContent = top ? `${fmtBytes(top.ws)} · 处理器 ${Number(top.cpu || 0).toFixed(1)}%` : '最高内存程序';
    topSub.dataset.tip = top ? '这是它现在占用的内存，以及最近使用处理器的情况。数字超过 100% 说明它同时用了不止一个核心。' : '';
  }
  const mini = $('#procAlertMini');
  if (mini) {
    mini.textContent = alert ? `⚠ ${alert.name} 超过提醒线` : '当前占用最高';
    mini.dataset.tip = threshold
      ? `提醒线是 ${fmtBytes(threshold)}。哪个程序超过它，就会变成红色提醒。`
      : '正在读取内存提醒线。';
  }
  const procCard = $('#procCard');
  if (procCard) {
    procCard.classList.toggle('alert-card', !!alert);
    procCard.dataset.tip = threshold
      ? `这里显示现在占用内存最多的程序。\n当某个程序超过 ${fmtBytes(threshold)} 时，会整行变红提醒。`
      : '这里显示现在占用内存最多的程序。';
  }

  const note = $('#procPanelNote');
  if (note) note.textContent = threshold ? `按内存排序 · 2 秒刷新 · 提醒线 ${fmtBytes(threshold)}` : '按内存排序 · 2 秒刷新';
  const foot = $('#procFoot');
  if (foot) foot.textContent = threshold
    ? `哪个程序的内存超过 ${fmtBytes(threshold)}，就会整行变红提醒；网络这一列是连接数量，不是网速。`
    : '哪个程序的内存超过提醒线，就会整行变红。';

  const rows = list.slice(0, 12).map((proc) => {
    const isAlert = threshold && proc.ws >= threshold;
    const isLeader = top && proc.pid === top.pid;
    const width = threshold ? Math.min(100, (proc.ws / threshold) * 100) : 0;
    const name = String(proc.name || '?');
    const memTip =
      `内存：${name} 现在用了 ${fmtBytes(proc.ws)} 内存。\n` +
      `这是它现在实际占着的内存，不是硬盘空间。`;
    const cpuTip = `处理器：这个程序最近有多忙，当前 ${Number(proc.cpu || 0).toFixed(1)}%。数字越大，说明它越占处理器；超过 100% 表示同时用了多个核心。`;
    const netTip =
      `网络连接：这个程序现在连接了几个网络地址，当前 ${Number(proc.conn || 0)} 个。\n` +
      `这里只显示连接数量，不显示网速。`;
    return (
      `<div class="proc-row${isLeader ? ' leader' : ''}${isAlert ? ' alert' : ''}">` +
      `<div class="proc-name" data-tip="软件：${esc(name)}，编号 ${proc.pid}。${isLeader ? '\n它是现在占用内存最多的程序。' : ''}">` +
      `<b title="${esc(name)}">${esc(name)}</b>${isLeader ? '<span class="leader-tag">最高</span>' : ''}<small>编号 ${proc.pid}</small></div>` +
      `<div class="proc-mem" data-tip="${esc(memTip)}"><span>${fmtBytes(proc.ws)}</span><i style="width:${width}%"></i></div>` +
      `<div class="proc-cpu" data-tip="${esc(cpuTip)}">${Number(proc.cpu || 0).toFixed(1)}%</div>` +
      `<div class="proc-net" data-tip="${esc(netTip)}">${Number(proc.conn || 0)}</div>` +
      `</div>`
    );
  }).join('');
  const box = $('#procList');
  if (box) box.innerHTML = rows || '<div class="proc-empty">暂无进程数据</div>';

  const alertBox = $('#memAlert');
  const alertText = $('#memAlertText');
  const alertPid = alert ? alert.pid : null;
  if (alertPid && alertPid !== state.lastAlertPid) {
    SoundFX.alert();
    state.lastAlertPid = alertPid;
  } else if (!alertPid) {
    state.lastAlertPid = null;
  }
  if (alert && alertBox && alertText) {
    alertText.textContent = `${alert.name} 现在用了 ${fmtBytes(alert.ws)} 内存，超过提醒线 ${fmtBytes(threshold)}`;
    alertBox.classList.remove('hidden');
  } else if (alertBox) {
    alertBox.classList.add('hidden');
  }
}



const SoundFX = {
  ctx: null,
  master: null,
  enabled: localStorage.getItem('fs_sound') !== 'off',
  lastHover: 0,
  lastHoverEl: null,

  init() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      this.ctx = new Ctx();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.55;
      this.master.connect(this.ctx.destination);
    } catch {}
    this.bind();
    this.updateButton();
    document.addEventListener('pointerdown', () => this.resume(), { once: true });
  },

  resume() {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  },

  updateButton() {
    const btn = $('#soundToggle');
    if (!btn) return;
    btn.classList.toggle('muted', !this.enabled);
    btn.title = this.enabled ? '音效：开（点击关闭）' : '音效：关（点击开启）';
    const wave = $('#soundWave');
    if (wave) wave.style.opacity = this.enabled ? '1' : '0.15';
  },

  toggle() {
    this.enabled = !this.enabled;
    localStorage.setItem('fs_sound', this.enabled ? 'on' : 'off');
    this.updateButton();
    if (this.enabled) {
      this.resume();
      this.click();
    }
  },

  tone(freq, to, dur, type, gain, delay) {
    if (!this.enabled || !this.ctx) return;
    const t = this.ctx.currentTime + (delay || 0);
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(Math.max(20, freq), t);
    if (to) o.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.03);
  },

  noise(dur, gain, delay) {
    if (!this.enabled || !this.ctx) return;
    const t = this.ctx.currentTime + (delay || 0);
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 900;
    filter.Q.value = 0.8;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    src.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    src.start(t);
  },

  boot() {
    if (!this.enabled) return;
    this.resume();
    this.tone(46, 42, 1.9, 'sine', 0.032, 0.02);
    this.tone(170, 760, 1.15, 'sawtooth', 0.010, 0.10);
    this.noise(0.22, 0.012, 0.55);
    this.tone(1180, 320, 0.07, 'triangle', 0.012, 1.15);
    this.tone(860, 210, 0.09, 'triangle', 0.010, 1.85);
    this.tone(1320, 520, 0.05, 'sine', 0.008, 2.4);
  },

  click() {
    this.tone(760, 340, 0.055, 'triangle', 0.013, 0);
  },

  alert() {
    if (!this.enabled) return;
    this.resume();
    this.tone(240, 176, 0.18, 'sawtooth', 0.018, 0);
    this.tone(170, 120, 0.26, 'triangle', 0.014, 0.21);
  },

  hover() {
    const now = performance.now();
    if (now - this.lastHover < 70) return;
    this.lastHover = now;
    this.tone(1550, 1180, 0.025, 'sine', 0.0045, 0);
  },

  bind() {
    const btn = $('#soundToggle');
    if (btn) {
      btn.addEventListener('click', () => this.toggle());
    }
    document.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.btn,.icon-btn,.drive-card,.file-table tbody tr,.view-toggle button,.three-actions button,.breadcrumb button,.sr-item,.sound-btn')) {
        this.resume();
        this.click();
      }
    }, true);
    document.addEventListener('mouseover', (e) => {
      const el = e.target.closest('.btn,.icon-btn,.drive-card,.view-toggle button,.three-actions button');
      if (!el || el === this.lastHoverEl) return;
      this.lastHoverEl = el;
      this.hover();
    }, true);
  },
};

async function fetchSystemInfo() {
  try {
    const res = await fetch('/api/system', { cache: 'no-store' });
    if (!res.ok) throw new Error('system info failed');
    const data = await res.json();
    if (data.platform) state.platform = data.platform;
    if (data.osName) state.osName = data.osName;
    return data.osName || '';
  } catch {
    const ua = navigator.userAgent || '';
    state.platform = /Windows/i.test(ua) ? 'win32' : /Linux/i.test(ua) ? 'linux' : state.platform;
    const name = /Windows/i.test(ua) ? 'Windows' : /Linux/i.test(ua) ? 'Linux' : '当前系统';
    state.osName = name;
    return name;
  }
}

function runBoot() {
  const el = $('#bootScreen');
  if (!el) return;
  const params = new URLSearchParams(location.search);
  if (params.get('boot') === '0' || params.get('mini') === '1') {
    el.remove();
    return;
  }
  const scene1 = $('#bootScene1');
  const scene2 = $('#bootScene2');
  const osEl = $('#bootOs');
  const log = $('#bootLog');
  let finished = false;
  let timers = [];
  const stopParticles = startBootParticles();
  SoundFX.boot();

  const systemPromise = fetchSystemInfo().then((name) => {
    if (osEl && name) osEl.textContent = name;
    if (log && name) log.textContent = `[00.02] 检测到 ${name}`;
    return name;
  });

  const lines = [
    '[00.04] 正在读取系统信息',
    '[00.08] 正在读取磁盘',
    '[00.14] 正在整理文件',
    '[00.20] 实时监控已开启',
  ];
  let i = 0;
  const logTimer = setInterval(() => {
    if (i < lines.length && log) log.textContent = lines[i++];
  }, 280);
  timers.push(logTimer);

  const done = () => {
    if (finished) return;
    finished = true;
    timers.forEach((t) => clearInterval(t));
    if (stopParticles) stopParticles();
    el.classList.add('done');
    setTimeout(() => el.remove(), 600);
  };

  timers.push(setTimeout(() => {
    if (finished) return;
    if (scene1) {
      scene1.classList.add('leaving');
      scene1.classList.remove('active');
    }
  }, 1000));

  timers.push(setTimeout(() => {
    if (finished) return;
    if (scene1) scene1.style.display = 'none';
    if (scene2) scene2.classList.add('active');
    if (log) log.textContent = '[00.20] 系统已就绪';
  }, 1400));

  timers.push(setTimeout(() => {
    if (!finished) done();
  }, 2000));

  el.addEventListener('click', done, { once: true });
  systemPromise.catch(() => {});
}

/* ------------------------------ 3D 视图 ------------------------------ */

let threeLoaderPromise = null;
function loadThree() {
  if (window.THREE) return Promise.resolve(window.THREE);
  if (threeLoaderPromise) return threeLoaderPromise;
  threeLoaderPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/vendor/three.min.js';
    script.async = true;
    script.onload = () => resolve(window.THREE);
    script.onerror = () => {
      threeLoaderPromise = null;
      reject(new Error('3D 引擎加载失败'));
    };
    document.head.appendChild(script);
  });
  return threeLoaderPromise;
}

const three = {
  ready: false,
  visible: false,
  renderer: null,
  scene: null,
  camera: null,
  root: null,
  host: null,
  raycaster: null,
  pointer: null,
  meshes: [],
  labels: [],
  hover: null,
  theta: 0.72,
  phi: 1.02,
  radius: 18,
  auto: true,
  dragging: false,
  moved: false,
  lastX: 0,
  lastY: 0,
  raf: 0,
  sig: '',
  timer: 0,
  lastBuild: 0,
  lastPath: null,
};

function setup3D() {
  const wrap = $('#threeWrap');
  if (!wrap) return;
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => resize3D()).observe(wrap);
  }
  window.addEventListener('resize', resize3D);
}

function ensure3D() {
  if (three.ready) return true;
  if (!window.THREE) {
    toast('3D 引擎未加载');
    return false;
  }
  const host = $('#threeCanvas');
  if (!host) return false;
  try {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(host.clientWidth || 900, host.clientHeight || 400, false);
    renderer.setClearColor(0x020304, 0);
    if (THREE.sRGBEncoding) renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x020304, 0.022);

    const camera = new THREE.PerspectiveCamera(45, (host.clientWidth || 900) / (host.clientHeight || 400), 0.1, 120);

    const root = new THREE.Group();
    scene.add(root);

    const grid = new THREE.GridHelper(18, 36, 0x1b4048, 0x0a161a);
    grid.position.y = 0.001;
    grid.material.transparent = true;
    grid.material.opacity = 0.42;
    scene.add(grid);

    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 18),
      new THREE.MeshBasicMaterial({ color: 0x030506, transparent: true, opacity: 0.55 })
    );
    plane.rotation.x = -Math.PI / 2;
    plane.position.y = -0.005;
    scene.add(plane);

    const starsGeo = new THREE.BufferGeometry();
    const count = 240;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      const r = 12 + Math.random() * 18;
      const a = Math.random() * Math.PI * 2;
      positions[i * 3] = Math.cos(a) * r;
      positions[i * 3 + 1] = 2 + Math.random() * 12;
      positions[i * 3 + 2] = Math.sin(a) * r;
    }
    starsGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const stars = new THREE.Points(
      starsGeo,
      new THREE.PointsMaterial({ color: 0xbfefff, size: 0.035, transparent: true, opacity: 0.55, depthWrite: false })
    );
    scene.add(stars);

    scene.add(new THREE.AmbientLight(0x9fcbd4, 0.58));
    const key = new THREE.DirectionalLight(0xffffff, 1.0);
    key.position.set(6, 12, 8);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x5ff3ff, 0.7);
    rim.position.set(-9, 5, -7);
    scene.add(rim);
    const point = new THREE.PointLight(0x5ff3ff, 12, 30);
    point.position.set(-6, 5, 6);
    scene.add(point);

    three.renderer = renderer;
    three.scene = scene;
    three.camera = camera;
    three.root = root;
    three.host = host;
    three.raycaster = new THREE.Raycaster();
    three.pointer = new THREE.Vector2();
    three.ready = true;

    bind3DEvents(renderer.domElement);
    resize3D();
    return true;
  } catch (err) {
    toast('3D 初始化失败：' + err.message);
    return false;
  }
}

function resize3D() {
  if (!three.ready) return;
  const host = three.host;
  if (!host) return;
  const w = host.clientWidth || 900;
  const h = host.clientHeight || 400;
  three.renderer.setSize(w, h, false);
  three.camera.aspect = w / h;
  three.camera.updateProjectionMatrix();
}

function dispose3DRoot() {
  if (!three.root) return;
  while (three.root.children.length) {
    const obj = three.root.children.pop();
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      if (obj.material.map) obj.material.map.dispose();
      obj.material.dispose();
    }
  }
  const labelsBox = $('#threeLabels');
  if (labelsBox) labelsBox.innerHTML = '';
  three.meshes = [];
  three.labels = [];
  three.hover = null;
}

function build3D(force) {
  if (!three.ready || !state.view3d) return;
  const items = chart.items || [];
  const sig = state.path + '|' + items.map((i) => `${i.path || i.name}:${i.value || i.size}`).join('|');
  if (!force && sig === three.sig) return;

  const now = Date.now();
  const wait = 1400 - (now - three.lastBuild);
  if (!force && wait > 0) {
    clearTimeout(three.timer);
    three.timer = setTimeout(() => build3D(false), wait);
    return;
  }

  three.sig = sig;
  three.lastBuild = now;
  dispose3DRoot();

  if (!items.length) return;

  const rects = layoutTreemap(items, 0, 0, 10, 10);
  const max = Math.max(...items.map((i) => i.value || i.size || 0), 1);
  const labels = [];

  for (const r of rects) {
    const item = r.item;
    if (!item || item.isOther) continue;
    const w = Math.max(0.055, r.w * 0.94);
    const d = Math.max(0.055, r.h * 0.94);
    const ratio = Math.max(0.001, (item.value || item.size || 0) / max);
    const h = 0.10 + Math.pow(ratio, 0.55) * 4.2;
    const color = driveColor(item.drive || '?');
    const base = new THREE.Color(0x070b0e).lerp(new THREE.Color(color), 0.13);
    const emissive = new THREE.Color(color).multiplyScalar(0.14);
    const geo = new THREE.BoxGeometry(w, h, d);
    const mat = new THREE.MeshStandardMaterial({
      color: base,
      emissive,
      emissiveIntensity: 1.0,
      metalness: 0.58,
      roughness: 0.34,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(r.x + r.w / 2 - 5, h / 2, r.y + r.h / 2 - 5);
    mesh.userData = {
      item,
      baseColor: base.clone(),
      baseEmissive: emissive.clone(),
      baseIntensity: 1.0,
      edge: null,
    };

    const edgeGeo = new THREE.EdgesGeometry(geo);
    const edgeMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.42 });
    const edge = new THREE.LineSegments(edgeGeo, edgeMat);
    edge.position.copy(mesh.position);
    mesh.userData.edge = edge;

    three.root.add(mesh);
    three.root.add(edge);
    three.meshes.push(mesh);
    labels.push({ item, x: mesh.position.x, y: h + 0.30, z: mesh.position.z, value: item.value || item.size });
  }

  labels.sort((a, b) => b.value - a.value);
  const labelLimit = state.listing && state.listing.overview ? 8 : 8;
  for (const l of labels.slice(0, labelLimit)) make3DLabel(l);

  three.hover = null;
  update3DLabels();
}

function make3DLabel(info) {
  const item = info.item;
  const box = $('#threeLabels');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'three-label';
  const color = driveColor(item.drive || '?');
  el.style.borderColor = hexA(color, 0.32);
  let name = item.name || '';
  if (name.length > 24) name = name.slice(0, 22) + '…';
  const meta = item.isDrive ? '磁盘' : item.drive || '';
  el.innerHTML = `<b>${esc(name)}</b><span style="color:${color}">${fmtBytes(item.size)}${meta ? ' · ' + esc(meta) : ''}</span>`;
  box.appendChild(el);
  three.labels.push({
    el,
    anchor: new THREE.Vector3(info.x, info.y + 0.28, info.z),
    value: info.value || item.size || 0,
  });
}

function update3DLabels() {
  if (!three.ready || !three.visible) return;
  const host = three.host;
  if (!host) return;
  const W = host.clientWidth;
  const H = host.clientHeight;
  if (!W || !H) return;
  const placed = [];
  const sorted = three.labels.slice().sort((a, b) => b.value - a.value);
  const padding = 4;

  for (const label of sorted) {
    const el = label.el;
    el.style.visibility = 'hidden';
    const v = label.anchor.clone().project(three.camera);
    if (v.z > 1 || v.z < -1) continue;
    const ax = (v.x * 0.5 + 0.5) * W;
    const ay = (-v.y * 0.5 + 0.5) * H;
    if (ax < -40 || ax > W + 40 || ay < -40 || ay > H + 40) continue;

    const w = el.offsetWidth || 90;
    const h = el.offsetHeight || 22;
    const candidates = [
      [ax, ay - 8],
      [ax, ay + h + 16],
      [ax + w / 2 + 12, ay + 2],
      [ax - w / 2 - 12, ay + 2],
      [ax, ay - h - 14],
    ];

    let chosen = null;
    for (const [cx, cy] of candidates) {
      const rect = { x: cx - w / 2, y: cy - h, w, h };
      if (rect.x < padding || rect.y < padding || rect.x + w > W - padding || rect.y + h > H - padding) continue;
      const hit = placed.some(
        (p) =>
          rect.x < p.x + p.w + 3 &&
          rect.x + rect.w + 3 > p.x &&
          rect.y < p.y + p.h + 2 &&
          rect.y + rect.h + 2 > p.y
      );
      if (hit) continue;
      chosen = { cx, cy, rect };
      break;
    }

    if (!chosen) continue;
    placed.push(chosen.rect);
    el.style.left = chosen.cx + 'px';
    el.style.top = chosen.cy + 'px';
    el.style.visibility = 'visible';
  }
}

function bind3DEvents(canvas) {
  canvas.addEventListener('pointerdown', (e) => {
    three.dragging = true;
    three.moved = false;
    three.lastX = e.clientX;
    three.lastY = e.clientY;
    canvas.classList.add('dragging');
    if (canvas.setPointerCapture) canvas.setPointerCapture(e.pointerId);
    hide3DTip();
    e.preventDefault();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!three.ready) return;
    if (three.dragging) {
      const dx = e.clientX - three.lastX;
      const dy = e.clientY - three.lastY;
      three.lastX = e.clientX;
      three.lastY = e.clientY;
      if (Math.abs(dx) + Math.abs(dy) > 1) three.moved = true;
      three.theta -= dx * 0.006;
      three.phi = Math.max(0.36, Math.min(1.38, three.phi - dy * 0.006));
      hide3DTip();
      return;
    }
    const hit = pick3D(e);
    set3DHover(hit, e);
  });

  canvas.addEventListener('pointerup', (e) => {
    three.dragging = false;
    canvas.classList.remove('dragging');
    if (canvas.releasePointerCapture) {
      try { canvas.releasePointerCapture(e.pointerId); } catch {}
    }
    setTimeout(() => { three.moved = false; }, 0);
  });

  canvas.addEventListener('pointerleave', () => {
    three.dragging = false;
    canvas.classList.remove('dragging');
    set3DHover(null);
    hide3DTip();
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 0.92 : 1.08;
    three.radius = Math.max(7, Math.min(27, three.radius * factor));
  }, { passive: false });

  canvas.addEventListener('click', () => {
    if (three.moved) {
      three.moved = false;
      return;
    }
    if (!three.hover) return;
    const item = three.hover.userData.item;
    if (!item || item.isOther) return;
    if (item.isDir || item.isDrive) loadDir(item.path);
    else openFileDetail(item);
  });

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const hit = pick3D(e);
    if (hit) set3DHover(hit, e);
    const item = (hit && hit.userData.item) || (three.hover && three.hover.userData.item);
    if (item && !item.isOther && item.path) revealPath(item.path);
  });

  canvas.addEventListener('dblclick', () => {
    if (!three.hover) return;
    const item = three.hover.userData.item;
    if (item && !item.isDir && !item.isDrive && !item.isOther) {
      openPath(item.path);
    }
  });
}

function pick3D(e) {
  if (!three.ready) return null;
  const rect = three.host.getBoundingClientRect();
  three.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  three.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  three.raycaster.setFromCamera(three.pointer, three.camera);
  const hits = three.raycaster.intersectObjects(three.meshes, false);
  return hits.length ? hits[0].object : null;
}

function set3DHover(mesh, e) {
  if (three.hover === mesh) {
    if (mesh && e) show3DTip(e, mesh.userData.item);
    return;
  }
  if (three.hover) {
    const prev = three.hover;
    prev.material.color.copy(prev.userData.baseColor);
    prev.material.emissive.copy(prev.userData.baseEmissive);
    prev.material.emissiveIntensity = prev.userData.baseIntensity;
    if (prev.userData.edge) prev.userData.edge.material.opacity = 0.42;
  }
  three.hover = mesh;
  if (mesh) {
    mesh.material.emissive.set('#5ff3ff');
    mesh.material.emissiveIntensity = 0.9;
    if (mesh.userData.edge) mesh.userData.edge.material.opacity = 1;
    if (e) show3DTip(e, mesh.userData.item);
  } else {
    hide3DTip();
  }
}

function show3DTip(e, item) {
  const tip = $('#threeTip');
  if (!tip || !item) return;
  tip.innerHTML =
    `<div class="t-name">${esc(item.name)}</div>` +
    `<div class="t-size">${fmtBytes(item.size)}</div>` +
    `<div class="t-row">${fmtNum(item.size)} 字节 · ${esc(item.drive || '')}</div>` +
    `<div class="t-row">${esc(item.path || '')}</div>`;
  tip.classList.remove('hidden');
  const wrap = $('#threeWrap').getBoundingClientRect();
  let x = e.clientX - wrap.left + 16;
  let y = e.clientY - wrap.top + 16;
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  if (x + tw > wrap.width - 8) x = e.clientX - wrap.left - tw - 16;
  if (y + th > wrap.height - 8) y = e.clientY - wrap.top - th - 16;
  tip.style.left = Math.max(6, x) + 'px';
  tip.style.top = Math.max(6, y) + 'px';
}

function hide3DTip() {
  const tip = $('#threeTip');
  if (tip) tip.classList.add('hidden');
}

function animate3D() {
  if (!three.visible || !three.ready) {
    three.raf = 0;
    return;
  }
  three.raf = requestAnimationFrame(animate3D);
  if (three.auto && !three.dragging && !three.hover) three.theta += 0.0017;
  const r = three.radius;
  const p = three.phi;
  three.camera.position.set(
    r * Math.sin(p) * Math.sin(three.theta),
    r * Math.cos(p) + 1.2,
    r * Math.sin(p) * Math.cos(three.theta)
  );
  three.camera.lookAt(0, 1.0, 0);
  update3DLabels();
  three.renderer.render(three.scene, three.camera);
}

function start3D() {
  if (document.hidden || document.body.classList.contains('mini-mode')) return;
  if (three.raf) return;
  three.visible = true;
  three.raf = requestAnimationFrame(animate3D);
}

function stop3D() {
  three.visible = false;
  if (three.raf) cancelAnimationFrame(three.raf);
  three.raf = 0;
  hide3DTip();
}

function schedule3D() {
  if (!state.view3d || !three.ready) return;
  clearTimeout(three.timer);
  const wait = Math.max(80, 1400 - (Date.now() - three.lastBuild));
  three.timer = setTimeout(() => build3D(false), wait);
}

async function setViewMode(mode) {
  const use3d = mode === '3d';
  const useNeural = mode === 'neural';
  const useTree = mode === 'tree';
  const request = ++state.viewRequest;
  if (use3d && !window.THREE) {
    try {
      await loadThree();
    } catch {
      toast('3D 引擎加载失败，已保留 2D');
      return;
    }
  }
  if (request !== state.viewRequest) return;
  if (use3d && !ensure3D()) {
    return;
  }
  state.view3d = use3d;
  state.viewNeural = useNeural;
  state.viewTree = useTree;
  localStorage.setItem('fs_view_mode', useNeural ? 'neural' : useTree ? 'tree' : use3d ? '3d' : '2d');
  localStorage.setItem('fs_view3d', use3d ? '1' : '0');
  const card = document.querySelector('.viz-card');
  if (card) {
    card.classList.toggle('mode-3d', use3d);
    card.classList.toggle('mode-neural', useNeural);
    card.classList.toggle('mode-tree', useTree);
  }
  $('#canvasWrap').classList.toggle('hidden', use3d || useNeural || useTree);
  $('#threeWrap').classList.toggle('hidden', !use3d);
  $('#neuralWrap').classList.toggle('hidden', !useNeural);
  $('#treeWrap').classList.toggle('hidden', !useTree);
  $('#view2d').classList.toggle('active', !use3d && !useNeural && !useTree);
  $('#view3d').classList.toggle('active', use3d);
  $('#viewNeural').classList.toggle('active', useNeural);
  $('#viewTree').classList.toggle('active', useTree);
  if (state.listing) updateHeadings();

  if (!use3d) stop3D();
  if (!useNeural) stopNeural();

  if (use3d) {
    build3D(true);
    start3D();
    resize3D();
  } else if (useNeural) {
    buildNeural(true);
    startNeural();
    resizeNeural();
  } else if (useTree) {
    resizeTree();
    treeEnsureData();
    scheduleTreeDraw();
  } else {
    drawChart();
  }
}

function reset3DView() {
  three.theta = 0.72;
  three.phi = 1.02;
  three.radius = 18;
  three.auto = true;
  const btn = $('#threeAuto');
  if (btn) btn.classList.add('active');
  hide3DTip();
}

/* ------------------------------ 新图：神经网络视图 ------------------------------ */

const NEURAL_SHAPES = [
  { key: 'circle', symbol: '●' },
  { key: 'triangle', symbol: '▲' },
  { key: 'square', symbol: '■' },
  { key: 'diamond', symbol: '◆' },
  { key: 'hexagon', symbol: '⬢' },
  { key: 'star', symbol: '★' },
  { key: 'cross', symbol: '✚' },
  { key: 'ring', symbol: '◯' },
  { key: 'pentagon', symbol: '⬟' },
  { key: 'crescent', symbol: '☾' },
];

const NEURAL_EXT_CATEGORY = {
  jpg: '图片', jpeg: '图片', png: '图片', gif: '图片', bmp: '图片', webp: '图片', svg: '图片', ico: '图片',
  mp4: '视频', mkv: '视频', avi: '视频', mov: '视频', wmv: '视频', flv: '视频', webm: '视频',
  mp3: '音频', wav: '音频', flac: '音频', aac: '音频', ogg: '音频',
  pdf: '文档', doc: '文档', docx: '文档', xls: '文档', xlsx: '文档', ppt: '文档', pptx: '文档', txt: '文本', md: '文本',
  zip: '压缩包', rar: '压缩包', '7z': '压缩包', gz: '压缩包', xz: '压缩包', tar: '压缩包',
  exe: '程序', msi: '程序', com: '程序', bat: '脚本', cmd: '脚本', ps1: '脚本', vbs: '脚本',
  js: '代码', ts: '代码', py: '代码', c: '代码', cpp: '代码', h: '代码', hpp: '代码', cs: '代码', java: '代码', go: '代码', rs: '代码', json: '代码', html: '代码', css: '代码',
  dll: '系统', sys: '系统', so: '系统', lib: '系统', bin: '系统', dat: '数据', db: '数据', iso: '镜像', vmdk: '镜像',
};

function neuralExt(name) {
  const i = String(name || '').lastIndexOf('.');
  return i > 0 ? String(name).slice(i + 1).toLowerCase() : '无扩展名';
}

function neuralCategory(ext) {
  return NEURAL_EXT_CATEGORY[ext] || '其他';
}

const neural = {
  canvas: null,
  ctx: null,
  wrap: null,
  width: 0,
  height: 0,
  dpr: 1,
  nodes: [],
  searchNodes: [],
  allNodes: [],
  stars: [],
  raf: 0,
  visible: false,
  hover: null,
  parentName: '',
  lastSig: '',
  lastPath: null,
  lastScope: null,
  timer: 0,
  lastBuild: 0,
  lastFrame: 0,
  time: 0,
  overviewData: null,
  starLoading: '',
  starFetchedAt: 0,
  yaw: -0.65,
  pitch: 0.28,
  zoom: 1,
  auto: true,
  dragging: false,
  moved: false,
  lastX: 0,
  lastY: 0,
  suppressClick: false,
};

function setupNeural() {
  neural.wrap = $('#neuralWrap');
  neural.canvas = $('#neuralCanvas');
  if (!neural.wrap || !neural.canvas) return;
  neural.ctx = neural.canvas.getContext('2d');
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => resizeNeural()).observe(neural.wrap);
  }
  const canvas = neural.canvas;

  const hoverAt = (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * (neural.width / (rect.width || 1));
    const y = (e.clientY - rect.top) * (neural.height / (rect.height || 1));
    let best = null;
    let bestDist = Infinity;
    for (const node of neuralDisplayNodes()) {
      const d = Math.hypot(x - node.cx, y - node.cy);
      if (d < (node.rScreen || node.r) + 10 && d < bestDist) {
        best = node;
        bestDist = d;
      }
    }
    neural.hover = best;
    if (best) showNeuralTip(best, e.clientX, e.clientY);
    else hideNeuralTip();
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    neural.dragging = true;
    neural.moved = false;
    neural.lastX = e.clientX;
    neural.lastY = e.clientY;
    neural.suppressClick = false;
    canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
    hideNeuralTip();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (neural.dragging) {
      const dx = e.clientX - neural.lastX;
      const dy = e.clientY - neural.lastY;
      if (Math.abs(dx) + Math.abs(dy) > 2) neural.moved = true;
      neural.lastX = e.clientX;
      neural.lastY = e.clientY;
      neural.yaw += dx * 0.007;
      neural.pitch = Math.max(-1.15, Math.min(1.15, neural.pitch + dy * 0.007));
      return;
    }
    hoverAt(e);
  });

  const endDrag = () => {
    if (!neural.dragging) return;
    neural.dragging = false;
    neural.suppressClick = neural.moved;
    canvas.style.cursor = 'crosshair';
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('mouseleave', () => {
    if (!neural.dragging) {
      neural.hover = null;
      hideNeuralTip();
    }
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      neural.zoom = Math.max(0.55, Math.min(2.5, neural.zoom * (e.deltaY < 0 ? 1.12 : 0.89)));
    },
    { passive: false }
  );

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * (neural.width / (rect.width || 1));
    const y = (e.clientY - rect.top) * (neural.height / (rect.height || 1));
    let best = null;
    let bestDist = Infinity;
    for (const node of neuralDisplayNodes()) {
      const d = Math.hypot(x - node.cx, y - node.cy);
      if (d < (node.rScreen || node.r) + 10 && d < bestDist) {
        best = node;
        bestDist = d;
      }
    }
    const item = (best && best.item) || (neural.hover && neural.hover.item);
    if (item && !item.isOther && item.path) revealPath(item.path);
  });

  canvas.addEventListener('click', () => {
    if (neural.suppressClick) {
      neural.suppressClick = false;
      return;
    }
    if (!neural.hover) return;
    const item = neural.hover.item;
    if (!item || item.isOther) return;
    if (item.isDir || item.isDrive) loadDir(item.path);
    else startPathCharge(item.path, item);
  });
  canvas.addEventListener('dblclick', () => {
    if (!neural.hover) return;
    const item = neural.hover.item;
    if (item && item.path && !item.isOther) revealPath(item.path);
  });

  const auto = $('#starAuto');
  if (auto) {
    auto.addEventListener('click', () => {
      neural.auto = !neural.auto;
      auto.classList.toggle('active', neural.auto);
    });
  }
  const reset = $('#starReset');
  if (reset) reset.addEventListener('click', resetNeuralView);
  const zoomIn = $('#starZoomIn');
  if (zoomIn) zoomIn.addEventListener('click', () => { neural.zoom = Math.min(2.5, neural.zoom * 1.18); });
  const zoomOut = $('#starZoomOut');
  if (zoomOut) zoomOut.addEventListener('click', () => { neural.zoom = Math.max(0.55, neural.zoom / 1.18); });
}

function resetNeuralView() {
  neural.yaw = -0.65;
  neural.pitch = 0.28;
  neural.zoom = 1;
  neural.auto = true;
  const auto = $('#starAuto');
  if (auto) auto.classList.add('active');
}

function resizeNeural() {
  if (!neural.canvas || !neural.wrap) return;
  const w = neural.wrap.clientWidth || 900;
  const h = neural.wrap.clientHeight || 380;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  neural.width = w;
  neural.height = h;
  neural.dpr = dpr;
  neural.canvas.width = Math.round(w * dpr);
  neural.canvas.height = Math.round(h * dpr);
  neural.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function scheduleNeural() {
  if (!state.viewNeural) return;
  clearTimeout(neural.timer);
  const wait = Math.max(80, 1100 - (Date.now() - neural.lastBuild));
  neural.timer = setTimeout(() => buildNeural(false), wait);
}

function ensureStarOverview(scope) {
  if (neural.starLoading === scope) return;
  if (neural.overviewData && neural.overviewData.scope === scope && Date.now() - neural.overviewData.fetchedAt < 12000) return;
  neural.starLoading = scope;
  fetch(`/api/star?scope=${encodeURIComponent(scope)}&limit=1800`, { cache: 'no-store' })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      neural.starLoading = '';
      if (!data) return;
      data.fetchedAt = Date.now();
      neural.overviewData = data;
      if (state.viewNeural && state.listing && state.listing.overview && state.scope === scope) {
        neural.lastSig = '';
        buildNeural(true);
      }
    })
    .catch(() => {
      neural.starLoading = '';
    });
}

function buildOverviewStar(data) {
  const items = data.nodes || [];
  const maxVal = Math.max(...items.map((n) => n.size || 0), 1);
  const depthColors = ['#5ff3ff', '#8bffc0', '#c9a7ff', '#e8b86a'];
  const depthGlow = [1, 0.78, 0.56, 0.38];
  const n = Math.max(1, items.length);
  neural.parentName = data.scope === 'usb' ? '外部 U 盘总览' : '全盘总览';
  neural.nodes = items.map((item, i) => {
    const depth = Math.min(3, Number(item.depth) || 0);
    const yy = n > 1 ? 1 - (2 * i) / (n - 1) : 0;
    const ring = Math.sqrt(Math.max(0, 1 - yy * yy));
    const theta = i * 2.3999632297;
    const shell = 0.32 + depth * 0.19 + 0.06 * Math.sqrt((item.size || 0) / (maxVal || 1));
    return {
      item: {
        name: item.name,
        path: item.path,
        size: item.size,
        files: item.files,
        dirs: item.dirs,
        drive: item.drive,
        depth,
        isDir: true,
        isDrive: depth === 0,
        isOther: !!item.isOther,
      },
      isOverview: true,
      depth,
      shape: 7,
      color: depthColors[depth],
      vx: Math.cos(theta) * ring * shell,
      vy: yy * shell,
      vz: Math.sin(theta) * ring * shell,
      r: 2.4 + Math.sqrt((item.size || 0) / maxVal) * 7.2 + (depth === 0 ? 4.5 : 0),
      glow: depthGlow[depth],
      dustCount: depth <= 1 ? Math.min(16, Math.max(3, Math.ceil(Math.log2((item.files || 0) + 2) * 2.4))) : 0,
      phase: (i * 0.37) % 1,
      cx: 0,
      cy: 0,
      cz: 0,
      scale: 1,
    };
  });
  neural.stars = Array.from({ length: 95 }, () => {
    const z = Math.random() * 2 - 1;
    const a = Math.random() * Math.PI * 2;
    const rr = Math.sqrt(Math.max(0, 1 - z * z));
    return { x: Math.cos(a) * rr, y: z, z: Math.sin(a) * rr, r: 0.4 + Math.random() * 1.1, p: Math.random() * Math.PI * 2 };
  });
  const totals = data.totals || {};
  const legend = [
    { label: `${data.scope === 'usb' ? 'U 盘根目录' : '磁盘根目录'}`, symbol: '◉', color: '#5ff3ff', size: 0, note: `${fmtNum(items.filter((i) => i.depth === 0).length)} 个` },
    { label: '二级目录', symbol: '◯', color: '#8bffc0', size: 0, note: `${fmtNum(items.filter((i) => i.depth === 1).length)} 个` },
    { label: '文件星尘（全部文件）', symbol: '✦', color: '#bdefff', size: 0, note: `${fmtNum(totals.files || 0)} 个` },
  ];
  renderNeuralLegend(legend);
  const parentEl = $('#neuralParent');
  if (parentEl) parentEl.textContent = neural.parentName;
  neural.lastSig = `overview:${data.scope}:${data.generatedAt}:${items.length}`;
  neural.lastBuild = Date.now();
  refreshNeuralSearchOverlay();
  if (neural.visible) startNeural();
}

function buildNeural(force) {
  if (!state.viewNeural || !neural.ctx || !state.listing) return;
  const L = state.listing;
  if (L.overview) {
    if (neural.overviewData && neural.overviewData.scope === state.scope) {
      const sig = `overview:${state.scope}:${neural.overviewData.generatedAt}:${(neural.overviewData.nodes || []).length}`;
      if (sig !== neural.lastSig || !neural.nodes.length) buildOverviewStar(neural.overviewData);
      else if (neural.visible) startNeural();
    } else {
      const parentEl = $('#neuralParent');
      if (parentEl) parentEl.textContent = state.scope === 'usb' ? '外部 U 盘总览' : '全盘总览';
      startNeural();
    }
    ensureStarOverview(state.scope);
    return;
  }
  const all = (L.children || []).filter((c) => c.size > 0).sort((a, b) => b.size - a.size);
  const cap = 620;
  const items = all.slice(0, cap);
  if (all.length > cap) {
    const rest = all.slice(cap);
    items.push({
      name: `其他 ${rest.length} 项`,
      size: rest.reduce((s, c) => s + (c.size || 0), 0),
      files: rest.reduce((s, c) => s + (c.files || 0), 0),
      isOther: true,
      path: null,
      drive: '',
    });
  }
  const sig = `${state.path}|${state.scope}|${items.map((i) => `${i.path || i.name}:${i.size}`).join('|')}`;
  if (!force && sig === neural.lastSig) return;
  neural.lastSig = sig;
  neural.lastBuild = Date.now();

  const formats = new Map();
  for (const it of items) {
    if (it.isOther || it.isDir || it.isDrive) continue;
    const ext = neuralExt(it.name);
    const v = formats.get(ext) || { ext, bytes: 0, files: 0 };
    v.bytes += it.size || 0;
    v.files += 1;
    formats.set(ext, v);
  }
  const formatList = [...formats.values()].sort((a, b) => b.bytes - a.bytes);
  const extShape = new Map();
  const extColor = new Map();
  const shapeSlots = [0, 1, 2, 3, 4, 5, 6, 8];
  formatList.slice(0, shapeSlots.length).forEach((f, i) => {
    extShape.set(f.ext, shapeSlots[i]);
    extColor.set(f.ext, PALETTE[(i + 2) % PALETTE.length]);
  });
  let otherUsed = false;
  const legend = [];
  const folderBytes = items.filter((i) => i.isDir || i.isDrive).reduce((s, i) => s + (i.size || 0), 0);
  legend.push({ label: '文件夹', symbol: NEURAL_SHAPES[7].symbol, color: '#9beeff', size: folderBytes });
  formatList.slice(0, shapeSlots.length).forEach((f, i) => {
    legend.push({
      label: `.${f.ext} · ${neuralCategory(f.ext)}`,
      symbol: NEURAL_SHAPES[shapeSlots[i]].symbol,
      color: PALETTE[(i + 2) % PALETTE.length],
      size: f.bytes,
    });
  });
  if (formatList.length > shapeSlots.length) {
    otherUsed = true;
    legend.push({
      label: '其他格式',
      symbol: NEURAL_SHAPES[9].symbol,
      color: '#ff9fcf',
      size: formatList.slice(shapeSlots.length).reduce((s, f) => s + f.bytes, 0),
    });
  }

  const maxVal = Math.max(...items.map((i) => i.size || 0), 1);
  const parentName = L.overview ? (state.scope === 'usb' ? '外部 U 盘总览' : '本地磁盘总览') : L.name || L.path;
  neural.parentName = parentName;
  neural.nodes = items.map((item, i) => {
    const isDir = !!(item.isDir || item.isDrive);
    const ext = isDir ? '' : neuralExt(item.name);
    const mapped = extShape.has(ext);
    const shape = isDir ? 7 : mapped ? extShape.get(ext) : 9;
    const color = isDir ? '#9beeff' : mapped ? extColor.get(ext) : '#ff9fcf';
    const n = Math.max(1, items.length);
    const yy = n > 1 ? 1 - (2 * i) / (n - 1) : 0;
    const ring = Math.sqrt(Math.max(0, 1 - yy * yy));
    const theta = i * 2.3999632297;
    const shell = 0.7 + 0.27 * Math.sqrt((item.size || 0) / (maxVal || 1)) + (isDir ? 0.03 : 0);
    return {
      item,
      shape,
      color,
      vx: Math.cos(theta) * ring * shell,
      vy: yy * shell,
      vz: Math.sin(theta) * ring * shell,
      r: 2.2 + Math.sqrt((item.size || 0) / maxVal) * 8.8 + (isDir ? 1.6 : 0),
      phase: (i * 0.37) % 1,
      showLabel: false,
      cx: 0,
      cy: 0,
      cz: 0,
      scale: 1,
    };
  });
  otherUsed = otherUsed || false;

  neural.stars = Array.from({ length: 95 }, () => {
    const z = Math.random() * 2 - 1;
    const a = Math.random() * Math.PI * 2;
    const rr = Math.sqrt(Math.max(0, 1 - z * z));
    return {
      x: Math.cos(a) * rr,
      y: z,
      z: Math.sin(a) * rr,
      r: 0.4 + Math.random() * 1.2,
      p: Math.random() * Math.PI * 2,
    };
  });
  const parentEl = $('#neuralParent');
  if (parentEl) parentEl.textContent = parentName;
  renderNeuralLegend(legend);
  refreshNeuralSearchOverlay();
  if (neural.visible) startNeural();
}

function starSearchHash(value) {
  let h = 2166136261;
  const text = String(value || '');
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function starSearchPosition(parent, key, depth) {
  const h = starSearchHash(key);
  const angle = ((h % 3600) / 3600) * Math.PI * 2;
  const lift = (((Math.floor(h / 3600) % 2001) / 2000) - 0.5) * 1.1;
  if (!parent) {
    const radius = 0.5 + Math.min(0.25, depth * 0.025);
    return { vx: Math.cos(angle) * radius, vy: lift * 0.45, vz: Math.sin(angle) * radius };
  }
  const distance = 0.085 + Math.min(0.08, depth * 0.012);
  let vx = parent.vx + Math.cos(angle) * distance;
  let vy = parent.vy + lift * distance;
  let vz = parent.vz + Math.sin(angle * 1.7) * distance;
  const length = Math.hypot(vx, vy, vz);
  if (length > 1.16) {
    const k = 1.16 / length;
    vx *= k; vy *= k; vz *= k;
  }
  return { vx, vy, vz };
}

function refreshNeuralSearchOverlay() {
  const base = Array.isArray(neural.nodes) ? neural.nodes : [];
  const baseMap = new Map();
  for (const node of base) {
    if (node && node.item && node.item.path) baseMap.set(pathKey(node.item.path), node);
  }
  const overlay = [];
  const overlayMap = new Map();
  const targets = [];
  if (searchState.selectedItem && searchState.selectedItem.path) targets.push(searchState.selectedItem);
  for (const item of searchState.results || []) {
    if (item && item.path) targets.push(item);
  }
  const seenTargets = new Set();
  for (const target of targets) {
    const targetKey = pathKey(target.path);
    if (!targetKey || seenTargets.has(targetKey)) continue;
    seenTargets.add(targetKey);
    const parts = pathLabelParts(target.path);
    let parent = null;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      const key = pathKey(part.path);
      let node = baseMap.get(key) || overlayMap.get(key) || null;
      const isLast = i === parts.length - 1;
      const isFile = isLast && target.isDir === false;
      if (!node) {
        const isDrive = i === 0 && /^[A-Za-z]:$/.test(part.name);
        const drive = isDrive ? part.name.toUpperCase() : (target.drive || '');
        const pos = starSearchPosition(parent, key, i);
        node = {
          item: {
            name: part.name,
            path: part.path,
            size: isLast ? target.size : null,
            files: isLast ? target.files : null,
            dirs: isLast ? target.dirs : null,
            drive,
            depth: i,
            isDir: !isFile,
            isDrive,
            isFile,
          },
          depth: i,
          shape: isFile ? 2 : 7,
          color: driveColor(drive || '?'),
          vx: pos.vx,
          vy: pos.vy,
          vz: pos.vz,
          r: isFile ? 2.1 : 2.8,
          glow: 1,
          dustCount: 0,
          phase: (starSearchHash(key) % 1000) / 1000,
          cx: 0,
          cy: 0,
          cz: 0,
          scale: 1,
          searchOverlay: true,
        };
        overlay.push(node);
        overlayMap.set(key, node);
      }
      parent = node;
    }
  }
  neural.searchNodes = overlay;
  neural.allNodes = base.concat(overlay);
  neural.hover = null;
  hideNeuralTip();
}

function neuralDisplayNodes() {
  return neural.allNodes && neural.allNodes.length ? neural.allNodes : neural.nodes;
}

function starSearchVisualState() {
  const phase = searchState.phase;
  const focusDim = phase === 'focused';
  const hover = !!searchState.hoverPath;
  const searchDim = focusDim || hover || phase === 'searching' || phase === 'done';
  const activeKeys = new Set();
  if (focusDim) return { focusDim, hover, searchDim, activeKeys };
  if (hover) {
    for (const key of pathPrefixes(searchState.hoverPath)) activeKeys.add(key);
    return { focusDim, hover, searchDim, activeKeys };
  }
  if (phase === 'searching' || phase === 'done') {
    for (const key of searchState.litPaths) activeKeys.add(key);
  }
  if (searchState.selectedPath && !searchState.charge) {
    for (const key of pathPrefixes(searchState.selectedPath)) activeKeys.add(key);
  }
  if (searchState.charge) {
    const duration = Math.max(1, searchState.charge.duration || 950);
    const progress = clampValue((performance.now() - searchState.charge.startedAt) / duration, 0, 1);
    const keys = searchState.charge.keys || [];
    const edges = Math.max(1, keys.length - 1);
    const reached = progress * edges;
    for (let i = 1; i < keys.length; i += 1) {
      if (i <= reached + 0.001) activeKeys.add(keys[i]);
    }
  }
  return { focusDim, hover, searchDim, activeKeys };
}

function renderNeuralLegend(entries) {
  const el = $('#neuralLegend');
  if (!el) return;
  if (!entries.length) {
    el.innerHTML = '<div class="neural-legend-head">粒子图例</div><div class="nl-item">暂无文件</div>';
    return;
  }
  el.innerHTML =
    '<div class="neural-legend-head">粒子图例</div>' +
    entries.slice(0, 10).map((e) =>
      `<div class="nl-item"><span class="nl-shape" style="color:${e.color}">${e.symbol}</span><span class="nl-name">${esc(e.label)}</span><span class="nl-size">${esc(e.note || fmtBytes(e.size))}</span></div>`
    ).join('');
}

function startNeural() {
  if (document.hidden || document.body.classList.contains('mini-mode')) return;
  resizeNeural();
  if (!neural.visible) {
    neural.visible = true;
    neural.raf = requestAnimationFrame(animateNeural);
  }
}

function stopNeural() {
  neural.visible = false;
  if (neural.raf) cancelAnimationFrame(neural.raf);
  neural.raf = 0;
  neural.hover = null;
  hideNeuralTip();
}

function animateNeural(ts) {
  if (!neural.visible) {
    neural.raf = 0;
    return;
  }
  neural.raf = requestAnimationFrame(animateNeural);
  neural.time = ts || performance.now();
  if (neural.time - neural.lastFrame < 32) return;
  neural.lastFrame = neural.time;
  return drawStar3D();
  const ctx = neural.ctx;
  const W = neural.width;
  const H = neural.height;
  const cx = W / 2;
  const cy = H / 2;
  const maxR = Math.min(W, H) * 0.42;
  const inner = Math.min(64, maxR * 0.2);

  ctx.clearRect(0, 0, W, H);

  ctx.save();
  ctx.strokeStyle = 'rgba(95,243,255,0.045)';
  ctx.lineWidth = 1;
  for (let i = 1; i <= 4; i += 1) {
    ctx.beginPath();
    ctx.arc(cx, cy, (maxR / 4) * i, 0, Math.PI * 2);
    ctx.stroke();
  }
  for (let i = 0; i < 12; i += 1) {
    const a = (i / 12) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    ctx.lineTo(cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR);
    ctx.stroke();
  }
  ctx.restore();

  for (const s of neural.stars) {
    const tw = 0.2 + 0.8 * Math.abs(Math.sin(neural.time * 0.001 + s.p));
    ctx.fillStyle = `rgba(190,240,250,${0.08 + tw * 0.16})`;
    ctx.beginPath();
    ctx.arc(s.x * W, s.y * H, s.r, 0, Math.PI * 2);
    ctx.fill();
  }

  drawNeuralGeometry(ctx, W, H, neural.time);

  const pulse = 0.5 + 0.5 * Math.sin(neural.time * 0.0018);
  ctx.save();
  ctx.strokeStyle = 'rgba(95,243,255,0.34)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 3; i += 1) {
    ctx.beginPath();
    ctx.arc(cx, cy, 18 + i * 9 + pulse * 5, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(95,243,255,0.9)';
  ctx.shadowColor = '#5ff3ff';
  ctx.shadowBlur = 18;
  ctx.beginPath();
  ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const name = neural.parentName || '';
  ctx.save();
  ctx.font = '600 10px "Cascadia Mono", Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(225,250,255,0.82)';
  ctx.fillText(name.length > 24 ? name.slice(0, 22) + '…' : name, cx, cy + 34);
  ctx.restore();

  for (const node of allNodes) {
    const angle = node.angle + neural.time * 0.000018;
    const radius = inner + (maxR - inner) * node.normalized;
    const breathe = 1 + Math.sin(neural.time * 0.0007 + node.phase * Math.PI * 2) * 0.018;
    const x = cx + Math.cos(angle) * radius * breathe;
    const y = cy + Math.sin(angle) * radius * breathe;
    node.cx = x;
    node.cy = y;
  }

  if (neural.nodes.length > 1 && neural.nodes[0].cx) {
    const step = Math.max(1, Math.floor(neural.nodes.length / 72));
    ctx.save();
    ctx.lineWidth = 0.55;
    for (let i = 0; i < neural.nodes.length; i += step) {
      const a = neural.nodes[i];
      const b = neural.nodes[(i + step * 2) % neural.nodes.length];
      if (!a.cx || !b.cx) continue;
      ctx.strokeStyle = i % 3 === 0 ? 'rgba(139,255,192,0.045)' : 'rgba(95,243,255,0.035)';
      ctx.beginPath();
      ctx.moveTo(a.cx, a.cy);
      ctx.lineTo(b.cx, b.cy);
      ctx.stroke();
    }
    ctx.restore();
  }

  for (const node of neural.nodes) {
    const x = node.cx;
    const y = node.cy;
    const angle = node.angle + neural.time * 0.000018;

    ctx.save();
    ctx.strokeStyle = hexA(node.color, node === neural.hover ? 0.55 : 0.13);
    ctx.lineWidth = node === neural.hover ? 1.4 : 0.8;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(x, y);
    ctx.stroke();
    const t = (neural.time * 0.00022 + node.phase) % 1;
    ctx.fillStyle = hexA(node.color, 0.45);
    ctx.beginPath();
    ctx.arc(cx + (x - cx) * t, cy + (y - cy) * t, 1.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (node.item.isDir || node.item.isDrive) {
      const files = node.item.files || 0;
      const satellites = Math.min(9, Math.max(2, Math.ceil(Math.log10(files + 2) * 3)));
      ctx.save();
      for (let s = 0; s < satellites; s += 1) {
        const sa = angle + (s / satellites) * Math.PI * 2;
        ctx.strokeStyle = hexA(node.color, 0.2);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(sa) * (node.r + 9), y + Math.sin(sa) * (node.r + 9));
        ctx.stroke();
        ctx.fillStyle = hexA(node.color, 0.5);
        ctx.beginPath();
        ctx.arc(x + Math.cos(sa) * (node.r + 9), y + Math.sin(sa) * (node.r + 9), 0.9, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    const hr = node === neural.hover ? node.r * 1.45 : node.r;
    drawNeuralShape(ctx, node.shape, x, y, hr, angle + neural.time * 0.00025, node.color);
  }
}

function drawStar3D() {
  const ctx = neural.ctx;
  if (!ctx) return;
  const W = neural.width;
  const H = neural.height;
  const cx = W / 2;
  const cy = H / 2;
  const maxR = Math.min(W, H) * 0.43;
  const zoom = neural.zoom;
  const yaw = neural.yaw;
  const pitch = neural.pitch;
  if (neural.auto && !neural.dragging) neural.yaw += 0.00125;

  const cyaw = Math.cos(yaw);
  const syaw = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const project = (x, y, z) => {
    const x1 = x * cyaw - z * syaw;
    const z1 = x * syaw + z * cyaw;
    const y1 = y * cp - z1 * sp;
    const z2 = y * sp + z1 * cp;
    const s = 1 - z2 * 0.28;
    return { x: cx + x1 * maxR * s * zoom, y: cy + y1 * maxR * s * zoom, z: z2, s };
  };
  const allNodes = neuralDisplayNodes();
  const searchVisual = starSearchVisualState();
  const backgroundDim = searchVisual.searchDim ? 0.34 : 1;

  ctx.clearRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(cx, cy, 8, cx, cy, maxR * 1.4);
  glow.addColorStop(0, 'rgba(95,243,255,0.07)');
  glow.addColorStop(0.45, 'rgba(95,243,255,0.025)');
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  for (const s of neural.stars) {
    const p = project(s.x * 1.2, s.y * 1.2, s.z * 1.2);
    const tw = 0.15 + 0.6 * Math.abs(Math.sin(neural.time * 0.001 + s.p));
    ctx.fillStyle = `rgba(190,240,250,${(0.05 + tw * 0.18) * (1 - p.z * 0.22) * backgroundDim})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, s.r * (0.65 + p.s * 0.6), 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.save();
  ctx.globalAlpha = backgroundDim;
  ctx.setLineDash([2, 8]);
  ctx.lineWidth = 0.8;
  const rings = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let k = 0; k < rings.length; k += 1) {
    ctx.strokeStyle = k === 0 ? 'rgba(95,243,255,0.16)' : k === 1 ? 'rgba(201,167,255,0.13)' : 'rgba(139,255,192,0.12)';
    ctx.beginPath();
    for (let i = 0; i <= 72; i += 1) {
      const a = (i / 72) * Math.PI * 2;
      let x;
      let y;
      let z;
      if (k === 0) {
        x = Math.cos(a);
        y = Math.sin(a);
        z = 0;
      } else if (k === 1) {
        x = 0;
        y = Math.cos(a);
        z = Math.sin(a);
      } else {
        x = Math.cos(a);
        y = 0;
        z = Math.sin(a);
      }
      const p = project(x, y, z);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(95,243,255,0.09)';
  for (const lat of [-0.62, 0, 0.62]) {
    const rr = Math.sqrt(1 - lat * lat);
    ctx.beginPath();
    for (let i = 0; i <= 56; i += 1) {
      const a = (i / 56) * Math.PI * 2;
      const p = project(Math.cos(a) * rr, lat, Math.sin(a) * rr);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  }
  for (let m = 0; m < 4; m += 1) {
    const phi = (m / 4) * Math.PI;
    ctx.beginPath();
    for (let i = 0; i <= 48; i += 1) {
      const a = (i / 48) * Math.PI * 2;
      const p = project(Math.cos(a) * Math.cos(phi), Math.sin(a), Math.cos(a) * Math.sin(phi));
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);
  const axes = [
    { v: [1.16, 0, 0], color: 'rgba(95,243,255,0.4)' },
    { v: [0, 1.16, 0], color: 'rgba(201,167,255,0.32)' },
    { v: [0, 0, 1.16], color: 'rgba(139,255,192,0.32)' },
  ];
  for (const axis of axes) {
    const p = project(axis.v[0], axis.v[1], axis.v[2]);
    ctx.strokeStyle = axis.color;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ctx.fillStyle = axis.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 1.6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  for (const node of allNodes) {
    const wobble = 1 + Math.sin(neural.time * 0.0008 + node.phase * Math.PI * 2) * 0.012;
    const p = project(node.vx * wobble, node.vy * wobble, node.vz * wobble);
    node.cx = p.x;
    node.cy = p.y;
    node.cz = p.z;
    node.scale = p.s;
    node.rScreen = Math.max(1.6, node.r * (0.5 + p.s * 0.55) * (0.85 + zoom * 0.15));
  }

  const ordered = allNodes.slice().sort((a, b) => b.cz - a.cz);

  if (allNodes.length > 1) {
    const step = Math.max(1, Math.floor(allNodes.length / 76));
    ctx.save();
    ctx.lineWidth = 0.55;
    for (let i = 0; i < allNodes.length; i += step) {
      const a = allNodes[i];
      const b = allNodes[(i + step * 2) % allNodes.length];
      const alpha = (0.018 + (1 - (a.cz + 1) / 2) * 0.045) * (searchVisual.searchDim ? 0.35 : 1);
      ctx.strokeStyle = searchVisual.searchDim
        ? `rgba(92,106,116,${alpha})`
        : i % 3 === 0 ? `rgba(139,255,192,${alpha})` : `rgba(95,243,255,${alpha * 0.8})`;
      ctx.beginPath();
      ctx.moveTo(a.cx, a.cy);
      ctx.lineTo(b.cx, b.cy);
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.save();
  ctx.strokeStyle = 'rgba(95,243,255,0.32)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 3; i += 1) {
    ctx.beginPath();
    ctx.arc(cx, cy, 17 + i * 8 + Math.sin(neural.time * 0.0018) * 4, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(95,243,255,0.92)';
  ctx.shadowColor = '#5ff3ff';
  ctx.shadowBlur = 20;
  ctx.beginPath();
  ctx.arc(cx, cy, 4.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.font = '600 10px "Cascadia Mono", Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(225,250,255,0.85)';
  const name = neural.parentName || '';
  ctx.fillText(name.length > 24 ? name.slice(0, 22) + '…' : name, cx, cy + 34);
  ctx.restore();

  for (const node of ordered) {
    const x = node.cx;
    const y = node.cy;
    const depthAlpha = 0.24 + (1 - (node.cz + 1) / 2) * 0.76;
    const isHover = node === neural.hover;
    const nodeKey = node.item && node.item.path ? pathKey(node.item.path) : '';
    const inActive = !!nodeKey && searchVisual.activeKeys.has(nodeKey);
    const dimNode = searchVisual.focusDim || (searchVisual.searchDim && !inActive);
    const nodeColor = dimNode ? '#56616b' : node.color;
    const lineAlpha = dimNode ? 0.07 : inActive ? 0.6 : isHover ? 0.6 : 0.16;
    const nodeAlpha = dimNode ? 0.15 : inActive ? 1 : depthAlpha;
    ctx.save();
    ctx.globalAlpha = depthAlpha * (node.glow || 1);
    ctx.globalAlpha = (dimNode ? 0.28 : 1) * (node.glow || 1);
    ctx.strokeStyle = hexA(nodeColor, isHover || inActive ? 0.65 : lineAlpha);
    ctx.lineWidth = isHover || inActive ? 1.4 : 0.7;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(x, y);
    ctx.stroke();
    if (!dimNode) {
      const t = (neural.time * 0.0002 + node.phase) % 1;
      ctx.fillStyle = hexA(nodeColor, inActive ? 0.7 : 0.4);
      ctx.beginPath();
      ctx.arc(cx + (x - cx) * t, cy + (y - cy) * t, 1.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    if (!dimNode && (node.item.isDir || node.item.isDrive)) {
      const files = node.item.files || 0;
      const satellites = Math.min(9, Math.max(2, Math.ceil(Math.log10(files + 2) * 3)));
      ctx.save();
      ctx.globalAlpha = depthAlpha * 0.8 * (node.glow || 1);
      for (let s = 0; s < satellites; s += 1) {
        const sa = (s / satellites) * Math.PI * 2 + neural.time * 0.00012;
        ctx.strokeStyle = hexA(nodeColor, 0.2);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(sa) * (node.rScreen + 9), y + Math.sin(sa) * (node.rScreen + 9));
        ctx.stroke();
        ctx.fillStyle = hexA(nodeColor, 0.5);
        ctx.beginPath();
        ctx.arc(x + Math.cos(sa) * (node.rScreen + 9), y + Math.sin(sa) * (node.rScreen + 9), 0.9, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    if (!dimNode && node.dustCount) {
      ctx.save();
      ctx.globalAlpha = depthAlpha * 0.6;
      ctx.fillStyle = '#bdefff';
      for (let s = 0; s < node.dustCount; s += 1) {
        const sa = s * 2.399963 + node.phase * 6.28;
        const sr = node.rScreen + 7 + ((s * 7) % 13);
        const px = x + Math.cos(sa + neural.time * 0.00008) * sr;
        const py = y + Math.sin(sa + neural.time * 0.00008) * sr;
        ctx.beginPath();
        ctx.arc(px, py, 0.65, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    const hr = isHover ? node.rScreen * 1.35 : node.rScreen;
    ctx.save();
    ctx.globalAlpha = (isHover || inActive ? 1 : nodeAlpha) * (node.glow || 1);
    drawNeuralShape(ctx, node.shape, x, y, hr, neural.time * 0.0002 + node.phase * Math.PI, nodeColor);
    ctx.restore();
  }

  ctx.save();
  ctx.globalAlpha = searchVisual.searchDim ? 0.28 : 1;
  drawNeuralGeometry(ctx, W, H, neural.time);
  ctx.restore();
}

function drawNeuralGeometry(ctx, W, H, t) {
  const items = [
    { x: W * 0.11, y: H * 0.28, s: 42, n: 3, color: 'rgba(95,243,255,0.11)', speed: 0.00012 },
    { x: W * 0.9, y: H * 0.7, s: 34, n: 6, color: 'rgba(201,167,255,0.10)', speed: -0.00009 },
    { x: W * 0.16, y: H * 0.82, s: 26, n: 4, color: 'rgba(139,255,192,0.09)', speed: 0.00016 },
  ];
  ctx.save();
  ctx.setLineDash([2, 7]);
  ctx.lineWidth = 0.8;
  for (const it of items) {
    ctx.save();
    ctx.translate(it.x, it.y);
    ctx.rotate(t * it.speed);
    ctx.strokeStyle = it.color;
    ctx.beginPath();
    for (let i = 0; i < it.n; i += 1) {
      const a = (i / it.n) * Math.PI * 2 - Math.PI / 2;
      const px = Math.cos(a) * it.s;
      const py = Math.sin(a) * it.s;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, it.s * 1.35, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawNeuralShape(ctx, shape, x, y, r, rot, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.beginPath();
  if (shape === 0) {
    ctx.arc(0, 0, r, 0, Math.PI * 2);
  } else if (shape === 1) {
    ctx.moveTo(0, -r);
    ctx.lineTo(r * 0.86, r * 0.5);
    ctx.lineTo(-r * 0.86, r * 0.5);
    ctx.closePath();
  } else if (shape === 2) {
    ctx.rect(-r * 0.8, -r * 0.8, r * 1.6, r * 1.6);
  } else if (shape === 3) {
    ctx.moveTo(0, -r);
    ctx.lineTo(r, 0);
    ctx.lineTo(0, r);
    ctx.lineTo(-r, 0);
    ctx.closePath();
  } else if (shape === 4 || shape === 8) {
    const n = shape === 4 ? 6 : 5;
    for (let i = 0; i < n; i += 1) {
      const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  } else if (shape === 5) {
    const n = 5;
    for (let i = 0; i < n * 2; i += 1) {
      const rr = i % 2 === 0 ? r : r * 0.44;
      const a = -Math.PI / 2 + (i / (n * 2)) * Math.PI * 2;
      const px = Math.cos(a) * rr;
      const py = Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  } else if (shape === 6) {
    ctx.moveTo(-r, 0);
    ctx.lineTo(r, 0);
    ctx.moveTo(0, -r);
    ctx.lineTo(0, r);
  } else if (shape === 7) {
    ctx.arc(0, 0, r * 0.95, 0, Math.PI * 2);
  } else {
    ctx.arc(0, 0, r, Math.PI * 0.2, Math.PI * 1.8);
    ctx.arc(r * 0.34, 0, r * 0.82, Math.PI * 1.72, Math.PI * 0.28, true);
    ctx.closePath();
  }
  ctx.fillStyle = hexA(color, 0.17);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.35;
  ctx.shadowColor = color;
  ctx.shadowBlur = 10;
  ctx.stroke();
  if (shape === 7) {
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.34, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }
  ctx.restore();
}

function showNeuralTip(node, clientX, clientY) {
  const tip = $('#neuralTip');
  if (!tip) return;
  const item = node.item;
  const format = item.isDir || item.isDrive ? '文件夹' : `.${neuralExt(item.name)}`;
  const driveText = item.drive ? ` · 硬盘 ${item.drive}` : '';
  tip.innerHTML =
    `<div class="nt-name">${esc(item.name)}</div>` +
    `<div class="nt-meta">${esc(format)} · ${fmtBytes(item.size)}${esc(driveText)}</div>` +
    `<div class="nt-path">${esc(item.path ? slashPath(item.path) : '')}</div>`;
  tip.classList.remove('hidden');
  const wrap = neural.wrap.getBoundingClientRect();
  let x = clientX - wrap.left + 14;
  let y = clientY - wrap.top + 14;
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  if (x + tw > wrap.width - 8) x = clientX - wrap.left - tw - 14;
  if (y + th > wrap.height - 8) y = clientY - wrap.top - th - 14;
  tip.style.left = Math.max(6, x) + 'px';
  tip.style.top = Math.max(6, y) + 'px';
}

function hideNeuralTip() {
  const tip = $('#neuralTip');
  if (tip) tip.classList.add('hidden');
}

/* ------------------------------ 空白处运动的几何图形 ------------------------------ */

const ambient = { canvas: null, ctx: null, shapes: [], w: 0, h: 0, raf: 0, last: 0, reduced: false };

function startAmbient() {
  if (!ambient.canvas || !ambient.ctx || ambient.reduced || ambient.raf || document.hidden) return;
  ambient.raf = requestAnimationFrame(animateAmbient);
}

function stopAmbient() {
  if (ambient.raf) cancelAnimationFrame(ambient.raf);
  ambient.raf = 0;
}

function setupAmbient() {
  ambient.canvas = $('#ambientCanvas');
  if (!ambient.canvas) return;
  ambient.ctx = ambient.canvas.getContext('2d');
  ambient.reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  resizeAmbient();
  window.addEventListener('resize', resizeAmbient);
  for (let i = 0; i < 9; i += 1) {
    ambient.shapes.push({
      x: Math.random(),
      y: Math.random(),
      s: 22 + Math.random() * 58,
      rot: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 0.00035,
      vx: (Math.random() - 0.5) * 0.000018,
      vy: (Math.random() - 0.5) * 0.000018,
      type: i % 5,
      color: PALETTE[i % PALETTE.length],
    });
  }
  if (!ambient.reduced) startAmbient();
  else drawAmbient(performance.now());
}

function resizeAmbient() {
  if (!ambient.canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  ambient.w = window.innerWidth;
  ambient.h = window.innerHeight;
  ambient.canvas.width = Math.round(ambient.w * dpr);
  ambient.canvas.height = Math.round(ambient.h * dpr);
  ambient.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function drawAmbient(ts) {
  if (!ambient.ctx || !ambient.w) return;
  const ctx = ambient.ctx;
  ctx.clearRect(0, 0, ambient.w, ambient.h);
  for (const s of ambient.shapes) {
    s.x += s.vx;
    s.y += s.vy;
    s.rot += s.spin;
    if (s.x < -0.08) s.x = 1.08;
    if (s.x > 1.08) s.x = -0.08;
    if (s.y < -0.08) s.y = 1.08;
    if (s.y > 1.08) s.y = -0.08;
    const x = s.x * ambient.w;
    const y = s.y * ambient.h;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(s.rot);
    ctx.strokeStyle = hexA(s.color, 0.16);
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (s.type === 0) {
      ctx.moveTo(0, -s.s);
      ctx.lineTo(s.s * 0.86, s.s * 0.5);
      ctx.lineTo(-s.s * 0.86, s.s * 0.5);
      ctx.closePath();
    } else if (s.type === 1) {
      ctx.rect(-s.s * 0.7, -s.s * 0.7, s.s * 1.4, s.s * 1.4);
    } else if (s.type === 2) {
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * Math.PI * 2;
        const px = Math.cos(a) * s.s;
        const py = Math.sin(a) * s.s;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    } else if (s.type === 3) {
      ctx.arc(0, 0, s.s * 0.8, 0, Math.PI * 2);
    } else {
      ctx.moveTo(-s.s, 0);
      ctx.lineTo(s.s, 0);
      ctx.moveTo(0, -s.s);
      ctx.lineTo(0, s.s);
    }
    ctx.stroke();
    ctx.strokeStyle = hexA(s.color, 0.08);
    ctx.beginPath();
    ctx.arc(0, 0, s.s * 1.3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

function animateAmbient(ts) {
  if (!ambient.ctx) return;
  ambient.raf = requestAnimationFrame(animateAmbient);
  if (document.hidden) return;
  if (ts - ambient.last < 33) return;
  ambient.last = ts;
  drawAmbient(ts);
}

/* ------------------------------ 开场粒子 ------------------------------ */

function startBootParticles() {
  const canvas = $('#bootParticles');
  if (!canvas) return null;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let w = window.innerWidth;
  let h = window.innerHeight;
  const resize = () => {
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  const particles = Array.from({ length: 100 }, () => {
    const a = Math.random() * Math.PI * 2;
    const r = 40 + Math.random() * Math.min(w, h) * 0.46;
    return { a, r, speed: 0.0004 + Math.random() * 0.0012, size: 0.5 + Math.random() * 1.7, p: Math.random() * 10 };
  });
  let raf = 0;
  const start = performance.now();
  const draw = (ts) => {
    raf = requestAnimationFrame(draw);
    const t = ts - start;
    ctx.clearRect(0, 0, w, h);
    const cx = w / 2;
    const cy = h / 2;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.055)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 5; i += 1) {
      ctx.beginPath();
      ctx.arc(cx, cy, (Math.min(w, h) * 0.07) * i + (t * 0.02) % 20, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
    for (const p of particles) {
      const a = p.a + t * p.speed;
      const r = p.r + Math.sin(t * 0.002 + p.p) * 12;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r * 0.62;
      ctx.fillStyle = `rgba(255,255,255,${0.25 + 0.45 * Math.abs(Math.sin(t * 0.003 + p.p))})`;
      ctx.beginPath();
      ctx.arc(x, y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    if (t > 700) {
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.beginPath();
      ctx.moveTo(cx - 120, cy);
      ctx.lineTo(cx + 120, cy);
      ctx.stroke();
    }
  };
  raf = requestAnimationFrame(draw);
  return () => cancelAnimationFrame(raf);
}

/* ------------------------------ 启动 ------------------------------ */

function setupAiNotice() {
  const badge = $('#aiBadge');
  const modal = $('#aiModal');
  if (!badge || !modal) return;
  const close = () => modal.classList.add('hidden');
  badge.addEventListener('click', () => modal.classList.remove('hidden'));
  modal.addEventListener('click', (e) => {
    if (e.target.closest('[data-ai-close]') || e.target === modal) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) close();
  });
}

init();
