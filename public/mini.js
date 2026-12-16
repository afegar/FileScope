'use strict';

const PALETTE = [
  '#9beeff', '#8bffc0', '#ffd37a', '#c9a7ff', '#ff9fcf',
  '#8fb8ff', '#b6ffdd', '#ffb08a', '#a8f0ff', '#d7c4ff',
];
const driveColors = new Map();
const state = {
  token: 0,
  loading: true,
  drives: [],
  lastOpenPath: '',
  lastOpenAt: 0,
};

function $(id) {
  return document.getElementById(id);
}

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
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

function setCounts(local, usb) {
  const localEl = $('miniLocalCount');
  const usbEl = $('miniUsbCount');
  if (localEl) localEl.textContent = local.length ? `${local.length} 个本地磁盘` : '未检测到';
  if (usbEl) usbEl.textContent = usb.length ? `${usb.length} 个外部 U 盘` : '未连接';
}

function driveHtml(d) {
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
  const attrs = root
    ? ` data-drive-path="${esc(root)}" role="button" tabindex="0" title="在资源管理器中打开 ${esc(d.letter || '')} 盘" aria-label="在资源管理器中打开 ${esc(d.letter || '')} 盘"`
    : '';
  return `<div class="mini-drive${root ? ' mini-drive-open' : ''}"${attrs}>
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
}

function render(data) {
  const drives = Array.isArray(data && data.drives) ? data.drives : [];
  state.drives = drives;
  state.loading = false;
  const byLetter = (a, b) => String(a.letter || '').localeCompare(String(b.letter || ''), 'en', { numeric: true });
  const local = drives.filter((d) => !d.removable).sort(byLetter);
  const usb = drives.filter((d) => d.removable).sort(byLetter);
  setCounts(local, usb);
  const localList = $('miniLocalList');
  const usbList = $('miniUsbList');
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

function renderWaiting(text) {
  const waiting = `<div class="mini-empty">${esc(text)}</div>`;
  const localList = $('miniLocalList');
  const usbList = $('miniUsbList');
  if (localList) localList.innerHTML = waiting;
  if (usbList) usbList.innerHTML = waiting;
}

async function load() {
  const token = ++state.token;
  try {
    const res = await fetch('/api/mini', { cache: 'no-store' });
    const data = await res.json();
    if (token !== state.token) return;
    if (!res.ok) throw new Error(data.error || '读取失败');
    render(data);
  } catch {
    if (token !== state.token) return;
    setCounts([], []);
    renderWaiting('正在读取磁盘信息…');
    setTimeout(load, 1500);
  }
}

function openDriveCard(card) {
  if (!card) return;
  const path = card.dataset.drivePath;
  if (!path) return;
  const now = Date.now();
  if (state.lastOpenPath === path && now - state.lastOpenAt < 900) return;
  state.lastOpenPath = path;
  state.lastOpenAt = now;
  fetch('/api/open?path=' + encodeURIComponent(path), { cache: 'no-store' }).catch(() => {});
}

function restore() {
  try {
    if (window.chrome && window.chrome.webview && window.chrome.webview.postMessage) {
      window.chrome.webview.postMessage('restore');
      return;
    }
  } catch {}
  window.location.href = '/';
}

document.addEventListener('click', (event) => {
  const restoreButton = event.target && event.target.closest && event.target.closest('#miniRestore');
  if (restoreButton) {
    restore();
    return;
  }
  const card = event.target && event.target.closest && event.target.closest('.mini-drive[data-drive-path]');
  if (card) openDriveCard(card);
});

document.addEventListener('keydown', (event) => {
  if (event.ctrlKey && (event.key === 'm' || event.key === 'M')) {
    event.preventDefault();
    restore();
    return;
  }
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const card = event.target && event.target.closest && event.target.closest('.mini-drive[data-drive-path]');
  if (!card) return;
  event.preventDefault();
  openDriveCard(card);
});

document.addEventListener('contextmenu', (event) => event.preventDefault());

try {
  const savedScale = Number(localStorage.getItem('fs_text_scale'));
  if (Number.isFinite(savedScale) && savedScale >= 90 && savedScale <= 120) {
    document.documentElement.style.setProperty('--text-scale', String(savedScale / 100));
  }
} catch {}

load();
