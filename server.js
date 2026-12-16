'use strict';

/**
 * FileScope — 全盘文件大小实时可视化
 *
 * 纯 Node.js（无第三方依赖）：
 *  - 递归索引所有本地磁盘，按目录聚合文件大小
 *  - 通过 fs.watch 递归监听文件变化，实时增量更新
 *  - 通过 SSE 把扫描进度 / 文件变动推送到浏览器
 *  - 仅监听 127.0.0.1，不对外网开放
 */

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { spawn, spawnSync, execFile } = require('child_process');

const HOST = '127.0.0.1';
const IS_WIN = process.platform === 'win32';
const PORT = Number(process.env.FILE_SCOPE_PORT || 4780);
const PUBLIC_DIR = path.join(__dirname, 'public');
// 并行遍历思路参考 diskus / dua；并发不超过 CPU 的 3 倍，低配机器更稳。
const CPU_COUNT = Math.max(1, (os.cpus() || []).length);
const CONCURRENCY = Math.max(6, Math.min(64, Number(process.env.FILE_SCOPE_CONCURRENCY || Math.max(16, CPU_COUNT * 3))));
const STAT_CHUNK = Math.max(8, Math.min(32, Math.ceil(CONCURRENCY / 2)));
const TOP_FILES_MAX = 1200;
const LIST_LIMIT = 1500;
const APP_VERSION = '1.8.0';

const STATE_DIR = process.env.FILE_SCOPE_STATE_DIR || path.join(__dirname, 'data');
const DATA_DIR = process.env.FILE_SCOPE_DATA_DIR || STATE_DIR;
const LAUNCHER_EXE = process.env.FILE_SCOPE_EXE || '';
const NATIVE_SAMPLER = path.join(__dirname, 'FileScopeSampler.exe');
const APP_MEMORY_FILE = path.join(DATA_DIR, 'app-memory-history.json');
const APP_MEMORY_WINDOW_MS = 7 * 24 * 3600 * 1000;
const APP_MEMORY_SAMPLE_MS = 60 * 1000;
let appMemoryPoints = [];
let appMemoryLastAt = 0;
let appMemorySaveTimer = null;

function loadAppMemoryHistory() {
  try {
    const raw = JSON.parse(fs.readFileSync(APP_MEMORY_FILE, 'utf8'));
    const points = Array.isArray(raw) ? raw : raw && raw.points;
    if (!Array.isArray(points)) return;
    const cutoff = Date.now() - APP_MEMORY_WINDOW_MS;
    appMemoryPoints = points
      .filter((p) => p && Number(p.t) >= cutoff && Number(p.used) > 0)
      .map((p) => ({ t: Number(p.t), used: Number(p.used) }))
      .sort((a, b) => a.t - b.t)
      .slice(-10080);
    const last = appMemoryPoints[appMemoryPoints.length - 1];
    appMemoryLastAt = last ? last.t : 0;
  } catch {}
}

function scheduleAppMemorySave() {
  if (appMemorySaveTimer) return;
  appMemorySaveTimer = setTimeout(() => {
    appMemorySaveTimer = null;
    try {
      const tmp = APP_MEMORY_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, points: appMemoryPoints }), 'utf8');
      fs.renameSync(tmp, APP_MEMORY_FILE);
    } catch {}
  }, 5000);
  if (appMemorySaveTimer.unref) appMemorySaveTimer.unref();
}

function recordAppMemory(used) {
  if (!used || !isFinite(used)) return;
  const now = Date.now();
  const cutoff = now - APP_MEMORY_WINDOW_MS;
  let changed = false;
  if (appMemoryPoints.length && appMemoryPoints[0].t < cutoff) {
    appMemoryPoints = appMemoryPoints.filter((p) => p.t >= cutoff);
    changed = true;
  }
  const last = appMemoryPoints[appMemoryPoints.length - 1];
  if (last && now - last.t < APP_MEMORY_SAMPLE_MS) {
    if (used > last.used) {
      last.used = used;
      changed = true;
    }
  } else {
    appMemoryPoints.push({ t: now, used });
    appMemoryLastAt = now;
    changed = true;
  }
  if (appMemoryPoints.length > 10080) appMemoryPoints = appMemoryPoints.slice(-10080);
  if (changed) scheduleAppMemorySave();
}

function appMemoryPeak7d() {
  let peak = 0;
  for (const p of appMemoryPoints) {
    if (p.used > peak) peak = p.used;
  }
  return peak;
}

try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
} catch {}
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
} catch {}

const STARTED_AT = Date.now();
const nodes = new Map(); // lower(path) -> DirNode
const drives = [];
const extStats = new Map(); // ext -> {bytes, files}
const AGE_BUCKET_DEFS = [
  { id: '7d', label: '7 天内', max: 7 * 86400000 },
  { id: '30d', label: '7–30 天', max: 30 * 86400000 },
  { id: '180d', label: '1–6 个月', max: 180 * 86400000 },
  { id: '365d', label: '6–12 个月', max: 365 * 86400000 },
  { id: '730d', label: '1–2 年', max: 730 * 86400000 },
  { id: 'older', label: '2 年以上', max: Infinity },
];
const SIZE_BUCKET_DEFS = [
  { id: 'zero', label: '0 B', max: 1 },
  { id: 'kb', label: '< 1 KB', max: 1024 },
  { id: 'mb', label: '< 1 MB', max: 1024 * 1024 },
  { id: '100mb', label: '< 100 MB', max: 100 * 1024 * 1024 },
  { id: '1gb', label: '< 1 GB', max: 1024 * 1024 * 1024 },
  { id: 'huge', label: '≥ 1 GB', max: Infinity },
];
const ageStats = new Map();
const sizeStats = new Map();
const junkStats = { files: 0, bytes: 0, kinds: new Map(), top: [] };
const recentChanges = []; // 最近的实时变化
const errors = [];
const sseClients = new Set();
const listingCache = new Map();
const pendingWatch = new Map(); // lower(path) -> {path, time}
const dirtyDirs = new Map(); // lower(path) -> path，待重算的目录
const rescanLast = new Map();
const activeScans = new Set(); // 正在扫描的子树根路径（小写）
const watchers = [];
let topDirsCache = { at: 0, data: null };
let emptyDirsCache = { at: 0, data: null };

const HISTORY_FILE = path.join(DATA_DIR, 'history.jsonl');
const HISTORY_RETENTION_MS = 7 * 24 * 3600 * 1000;
const HISTORY_INTERVAL_MS = Math.max(15000, Number(process.env.FILE_SCOPE_HISTORY_INTERVAL || 60000));
const history = [];
let lastHistoryAt = 0;

let phase = 'starting';
let flushTimer = null;
let flushing = false;

/* ------------------------------ 系统监控 ------------------------------ */

const NET_HISTORY_MAX = 90;
let netPrev = null;
let netBusy = false;
let netFallbackBusy = false;
let netFallbackNext = 0;
let netHistory = [];
let netSnapshot = {
  at: 0,
  down: 0,
  up: 0,
  totalDown: 0,
  totalUp: 0,
  error: null,
};

let procChild = null;
let procRestartTimer = null;
let procStopping = false;
let uiMode = 'mini';
let networkTimer = null;
let processSamplerAllowed = false;
let nativeSamplerFailed = false;
let procPrev = new Map();
let procSnapshot = {
  at: 0,
  list: [],
  total: 0,
  used: 0,
  threshold: 0,
  alert: null,
  disks: [],
  error: null,
};

const PROC_ALERT_RATIO = 0.12;
const PROC_ALERT_MIN = 1024 * 1024 * 1024;
const PROC_TOP = 24;
const SYSTEM_PROCESS_NAMES = new Set([
  'system',
  'system idle process',
  'registry',
  'memory compression',
  'secure system',
  'smss',
  'csrss',
  'wininit',
  'services',
  'lsass',
]);

const SUSPICIOUS_EXT = new Set([
  'scr', 'bat', 'cmd', 'com', 'pif', 'vbs', 'vbe',
  'wsf', 'wsh', 'ps1', 'hta', 'cpl', 'reg',
]);
const EXECUTABLE_EXT = new Set(['exe', 'msi', 'jar']);
const DOUBLE_EXT_RE = /\.(jpe?g|png|gif|bmp|webp|pdf|docx?|xlsx?|pptx?|txt|rtf|mp4|mov|mp3|wav|zip|rar|7z)\.(exe|scr|bat|cmd|com|pif|vbs|vbe|js|jse|wsf|wsh|ps1|hta|cpl|msi|jar|lnk|reg)$/i;

const lower = (p) => (IS_WIN ? String(p).toLowerCase() : String(p));
const safePath = (p) =>
  process.platform === 'win32' && p.length >= 248 && !p.startsWith('\\\\?\\')
    ? '\\\\?\\' + p
    : p;

const POSIX_SKIP = new Set([
  '/proc', '/sys', '/dev', '/run', '/snap',
  '/var/lib/docker', '/var/lib/containers', '/lost+found',
]);
function shouldSkipPosix(p) {
  if (process.platform === 'win32') return false;
  const value = String(p);
  for (const skip of POSIX_SKIP) {
    if (value === skip || value.startsWith(skip + '/')) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 数据结构
// ---------------------------------------------------------------------------

class DirNode {
  constructor(name, fullPath, _drive, parent) {
    this.name = name;
    this.path = fullPath;
    this.parent = parent || null;
    this.ownSize = 0; // 直接子文件大小
    this.ownFiles = 0; // 直接子文件数量
    this.totalSize = 0; // 整个子树大小
    this.totalFiles = 0;
    this.totalDirs = 0; // 子孙目录数量（不含自身）
    // 参考 WinDirStat 的惰性分配：只有出现子目录时才创建 Map。
    this.children = null; // 只有存在子目录时才创建 Map，叶目录节省内存
    this.ext = null; // Map<ext, {bytes, files}>，仅直接子文件
    this.state = 'pending';
  }
}

const EMPTY_CHILDREN = new Map();
function ensureChildren(node) {
  if (!node.children) node.children = new Map();
  return node.children;
}
function childValues(node) {
  return node.children ? node.children.values() : EMPTY_CHILDREN.values();
}

class TopHeap {
  constructor(max) {
    this.max = max;
    this.a = [];
  }
  offer(item) {
    if (!item || !(item.size > 0)) return;
    if (this.a.length < this.max) {
      this.a.push(item);
      this._up(this.a.length - 1);
    } else if (item.size > this.a[0].size) {
      this.a[0] = item;
      this._down(0);
    }
  }
  _up(i) {
    const a = this.a;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].size <= a[i].size) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  _down(i) {
    const a = this.a;
    const n = a.length;
    for (;;) {
      let s = i;
      const l = i * 2 + 1;
      const r = l + 1;
      if (l < n && a[l].size < a[s].size) s = l;
      if (r < n && a[r].size < a[s].size) s = r;
      if (s === i) break;
      [a[s], a[i]] = [a[i], a[s]];
      i = s;
    }
  }
  list() {
    const seen = new Map();
    for (const item of this.a) {
      const k = item.path.toLowerCase();
      const prev = seen.get(k);
      if (!prev || prev.size < item.size) seen.set(k, item);
    }
    return [...seen.values()].sort((x, y) => y.size - x.size);
  }
}

const topHeap = new TopHeap(TOP_FILES_MAX);

class RecentHeap {
  constructor(max) {
    this.max = max;
    this.a = [];
  }
  offer(item) {
    if (!item || !item.mtime) return;
    if (this.a.length < this.max) {
      this.a.push(item);
      this._up(this.a.length - 1);
    } else if (item.mtime > this.a[0].mtime) {
      this.a[0] = item;
      this._down(0);
    }
  }
  _up(i) {
    const a = this.a;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].mtime <= a[i].mtime) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  _down(i) {
    const a = this.a;
    const n = a.length;
    for (;;) {
      let s = i;
      const l = i * 2 + 1;
      const r = l + 1;
      if (l < n && a[l].mtime < a[s].mtime) s = l;
      if (r < n && a[r].mtime < a[s].mtime) s = r;
      if (s === i) break;
      [a[s], a[i]] = [a[i], a[s]];
      i = s;
    }
  }
  list() {
    const seen = new Set();
    const out = [];
    for (const item of this.a) {
      const key = lower(item.path);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out.sort((a, b) => b.mtime - a.mtime);
  }
}
const recentHeap = new RecentHeap(300);
const driveByLetter = new Map();

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------

function addTotals(node, bytes, files, dirs) {
  let n = node;
  while (n) {
    n.totalSize += bytes;
    n.totalFiles += files;
    n.totalDirs += dirs;
    n = n.parent;
  }
}

const EXT_CACHE = new Map();
function extOf(name) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return '(无扩展名)';
  const ext = name.slice(dot + 1).toLowerCase();
  if (!ext || ext.length > 12 || /[\\/]/.test(ext)) return '(无扩展名)';
  let cached = EXT_CACHE.get(ext);
  if (!cached) {
    cached = ext;
    if (EXT_CACHE.size < 2048) EXT_CACHE.set(ext, cached);
  }
  return cached;
}

function bumpExtMap(map, ext, bytes, files) {
  const cur = map.get(ext) || { bytes: 0, files: 0 };
  cur.bytes += bytes;
  cur.files += files;
  if (cur.bytes <= 0 && cur.files <= 0) map.delete(ext);
  else map.set(ext, cur);
}

function trackFileExt(node, name, size) {
  if (!node.ext) node.ext = new Map();
  const ext = extOf(name);
  bumpExtMap(node.ext, ext, size, 1);
  bumpExtMap(extStats, ext, size, 1);
}

function bumpBucket(map, key, size) {
  const cur = map.get(key) || { files: 0, bytes: 0 };
  cur.files += 1;
  cur.bytes += size;
  map.set(key, cur);
}

function trackFileInsights(fullPath, name, size, mtimeMs) {
  const age = mtimeMs > 0 ? Date.now() - mtimeMs : Infinity;
  let ageKey = 'older';
  for (const b of AGE_BUCKET_DEFS) {
    if (age < b.max) { ageKey = b.id; break; }
  }
  bumpBucket(ageStats, ageKey, size);

  let sizeKey = 'huge';
  for (const b of SIZE_BUCKET_DEFS) {
    if (size < b.max) { sizeKey = b.id; break; }
  }
  bumpBucket(sizeStats, sizeKey, size);

  const p = String(fullPath).toLowerCase();
  if (p.includes('\\windows\\winsxs\\') || p.includes('\\windows\\servicing\\')) return;
  let kind = null;
  if (/\\temp\\|\\tmp\\/.test(p)) kind = 'temp';
  else if (/\\cache\\|\\caches\\/.test(p)) kind = 'cache';
  else if (/\\.log$|\\logs\\/.test(p)) kind = 'log';
  else if (/\\.(bak|old|tmp|dmp)$|~\\$/.test(p)) kind = 'backup';
  if (!kind) return;
  junkStats.files += 1;
  junkStats.bytes += size;
  junkStats.kinds.set(kind, (junkStats.kinds.get(kind) || 0) + size);
  if (junkStats.top.length < 20) {
    junkStats.top.push({ name, path: fullPath, size, kind });
  }
}

function applyExtDiff(oldMap, newMap) {
  const keys = new Set();
  if (oldMap) for (const k of oldMap.keys()) keys.add(k);
  if (newMap) for (const k of newMap.keys()) keys.add(k);
  for (const ext of keys) {
    const a = (oldMap && oldMap.get(ext)) || { bytes: 0, files: 0 };
    const b = (newMap && newMap.get(ext)) || { bytes: 0, files: 0 };
    const db = b.bytes - a.bytes;
    const df = b.files - a.files;
    if (db || df) bumpExtMap(extStats, ext, db, df);
  }
}

function subtractSubtreeExts(node) {
  const stack = [node];
  while (stack.length) {
    const n = stack.pop();
    if (n.ext) {
      for (const [ext, v] of n.ext) bumpExtMap(extStats, ext, -v.bytes, -v.files);
    }
    for (const c of childValues(n)) stack.push(c);
  }
}

function offerTop(fullPath, name, size, drive, mtimeMs) {
  topHeap.offer({
    path: fullPath,
    name,
    size,
    drive,
    mtime: mtimeMs || 0,
  });
}

function offerRecent(fullPath, name, size, drive, mtimeMs) {
  if (!mtimeMs) return;
  recentHeap.offer({
    path: fullPath,
    name,
    size,
    drive,
    mtime: mtimeMs,
  });
}

function pushError(p, err) {
  const code = (err && (err.code || err.message)) || 'ERROR';
  if (errors.length < 40) errors.push({ path: p, code: String(code) });
}

function driveOf(p) {
  if (IS_WIN) return String(p).slice(0, 2).toUpperCase();
  const value = String(p);
  const matched = drives
    .filter((d) => value === d.root || value.startsWith(d.root === '/' ? '/' : d.root + '/'))
    .sort((a, b) => b.root.length - a.root.length)[0];
  return matched ? matched.letter : path.parse(value).root;
}

function normalizePath(raw) {
  if (!raw) return '';
  if (!IS_WIN) {
    let p = path.posix.normalize(String(raw).replace(/\\/g, '/'));
    if (!p.startsWith('/')) throw httpError(400, '无效路径');
    if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
    if (!drives.some((d) => p === d.root || p.startsWith(d.root === '/' ? '/' : d.root + '/'))) {
      throw httpError(404, '该目录不在监控范围内');
    }
    return p;
  }
  let p = String(raw);
  if (!/^[a-zA-Z]:\\/.test(p)) throw httpError(400, '无效路径');
  p = p.replace(/\//g, '\\');
  p = path.win32.normalize(p);
  if (p.length > 3 && p.endsWith('\\')) p = p.slice(0, -1);
  p = p[0].toUpperCase() + p.slice(1);
  if (!driveByLetter.has(driveOf(p))) throw httpError(404, '该磁盘不在监控范围内');
  return p;
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function listEntries(p) {
  return fsp.readdir(safePath(p), { withFileTypes: true });
}

async function statMany(dirPath, names, concurrency = 32) {
  const out = new Array(names.length);
  let idx = 0;
  const workers = Math.min(concurrency, names.length || 1);
  async function worker() {
    while (idx < names.length) {
      const i = idx++;
      try {
        out[i] = await fsp.lstat(safePath(path.join(dirPath, names[i])));
      } catch {
        out[i] = null;
      }
    }
  }
  await Promise.all(Array.from({ length: workers }, worker));
  return out;
}

// ---------------------------------------------------------------------------
// 磁盘发现
// ---------------------------------------------------------------------------

function refreshCapacity(d) {
  try {
    const s = fs.statfsSync(safePath(d.root));
    if (s && s.bsize) {
      d.total = s.bsize * s.blocks;
      d.free = s.bsize * s.bavail;
    }
  } catch {
    /* 容量拿不到时显示 — */
  }
}

const DRIVE_META_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$usbLetters = @{}
try {
  foreach ($disk in (Get-CimInstance Win32_DiskDrive | Where-Object { $_.InterfaceType -eq 'USB' -or $_.MediaType -like '*Removable*' })) {
    foreach ($part in (Get-CimAssociatedInstance -InputObject $disk -Association Win32_DiskDriveToDiskPartition -ErrorAction SilentlyContinue)) {
      foreach ($logical in (Get-CimAssociatedInstance -InputObject $part -Association Win32_LogicalDiskToPartition -ErrorAction SilentlyContinue)) {
        if ($logical.DeviceID) { $usbLetters[[string]$logical.DeviceID] = $true }
      }
    }
  }
} catch {}
$out = @()
foreach ($ld in (Get-CimInstance Win32_LogicalDisk)) {
  if ($ld.DriveType -ne 2 -and $ld.DriveType -ne 3) { continue }
  $letter = [string]$ld.DeviceID
  $bus = ''
  try {
    $part = Get-Partition -DriveLetter ([char]$letter[0]) -ErrorAction Stop
    $pd = Get-PhysicalDisk -DeviceNumber $part.DiskNumber -ErrorAction SilentlyContinue
    if ($pd) { $bus = [string]$pd.BusType }
  } catch {}
  if (-not $bus -and $usbLetters.ContainsKey($letter)) { $bus = 'USB' }
  $out += [pscustomobject]@{
    letter = $letter
    driveType = [int]$ld.DriveType
    bus = $bus
    volume = [string]$ld.VolumeName
    size = [long]$ld.Size
    free = [long]$ld.FreeSpace
  }
}
$out | ConvertTo-Json -Compress
`;

function applyDriveMetaRows(map, rawRows) {
  let rows = rawRows;
  if (!Array.isArray(rows)) rows = rows ? [rows] : [];
  for (const row of rows) {
    const letter = String(row.letter || '').toUpperCase();
    if (!/^[A-Z]:$/.test(letter)) continue;
    const bus = String(row.bus || '');
    map.set(letter, {
      letter,
      driveType: Number(row.driveType) || 0,
      bus,
      removable: bus.toLowerCase() === 'usb' || Number(row.driveType) === 2,
      volumeName: String(row.volume || ''),
      size: Number(row.size) || 0,
      free: Number(row.free) || 0,
    });
  }
  return map;
}

function queryDriveMeta() {
  const map = new Map();
  if (process.platform !== 'win32') return map;
  if (fs.existsSync(NATIVE_SAMPLER)) {
    try {
      const r = spawnSync(NATIVE_SAMPLER, ['--drives'], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
      if (r.status === 0 && r.stdout) {
        return applyDriveMetaRows(map, JSON.parse(r.stdout.trim() || '[]'));
      }
    } catch {}
  }
  try {
    const encoded = Buffer.from(DRIVE_META_SCRIPT, 'utf16le').toString('base64');
    const r = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { encoding: 'utf8', windowsHide: true, timeout: 12000 }
    );
    if (r.status !== 0 || !r.stdout) return map;
    return applyDriveMetaRows(map, JSON.parse(r.stdout.trim() || '[]'));
  } catch {}
  return map;
}

function createDrive(letter, meta) {
  const posix = !IS_WIN;
  const root = posix ? String(letter) : letter + ':\\';
  const id = posix ? root : letter + ':';
  const node = new DirNode(posix ? (root === '/' ? '/' : path.basename(root)) : id, root, id, null);
  nodes.set(lower(root), node);
  const m = meta || {};
  const drive = {
    letter: id,
    root,
    node,
    removable: !!m.removable,
    busType: m.bus || '',
    volumeName: m.volumeName || '',
    total: m.size || null,
    free: m.free != null ? m.free : null,
    files: 0,
    bytes: 0,
    dirs: 0,
    errors: 0,
    state: 'queued',
    watchState: 'off',
    watchError: null,
    currentDir: '',
    startedAt: 0,
    finishedAt: 0,
    scanMs: 0,
    watcher: null,
    typeStats: new Map(),
    suspicious: [],
    suspiciousCount: 0,
    executableCount: 0,
    executables: [],
    allFiles: [],
  };
  refreshCapacity(drive);
  if (!drive.total && m.size) drive.total = m.size;
  if (drive.free == null && m.free != null) drive.free = m.free;
  return drive;
}

function discoverDrives() {
  if (!IS_WIN) {
    const configured = (process.env.FILE_SCOPE_DRIVES || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const roots = configured.length ? configured : ['/'];
    for (const root of roots) {
      try {
        if (!path.isAbsolute(root) || !fs.statSync(root).isDirectory()) continue;
      } catch {
        continue;
      }
      if (drives.some((d) => d.root === root)) continue;
      const drive = createDrive(root, {
        removable: false,
        volumeName: root === '/' ? 'Linux 根目录' : path.basename(root) || root,
      });
      drives.push(drive);
      driveByLetter.set(drive.letter, drive);
    }
    return;
  }
  const want = (process.env.FILE_SCOPE_DRIVES || '')
    .split(',')
    .map((s) => s.trim().toUpperCase().replace(/:$/, ''))
    .filter(Boolean);
  const meta = queryDriveMeta();

  for (let c = 65; c <= 90; c++) {
    const letter = String.fromCharCode(c);
    if (want.length && !want.includes(letter)) continue;
    const root = letter + ':\\';
    let ok = false;
    try {
      ok = fs.statSync(safePath(root)).isDirectory();
    } catch {
      ok = false;
    }
    if (!ok) continue;

    const m = meta.get(letter + ':');
    if (m && m.driveType !== 2 && m.driveType !== 3) continue;
    const drive = createDrive(letter, m || {});
    drives.push(drive);
    driveByLetter.set(drive.letter, drive);
  }
}

function driveStillHere(drive) {
  try {
    return fs.statSync(safePath(drive.root)).isDirectory();
  } catch {
    return false;
  }
}

async function addRemovableDrive(letter, meta) {
  if (driveByLetter.has(letter + ':')) return;
  const drive = createDrive(letter, { ...meta, removable: true });
  drives.push(drive);
  driveByLetter.set(drive.letter, drive);
  broadcast('status', statusPayload());
  try {
    await scanDrive(drive);
  } catch (err) {
    drive.state = 'error';
    pushError(drive.root, err);
  }
  broadcast('status', statusPayload());
}

function removeDrive(drive) {
  try {
    if (drive.watcher) drive.watcher.close();
  } catch {}
  const idx = drives.indexOf(drive);
  if (idx >= 0) drives.splice(idx, 1);
  driveByLetter.delete(drive.letter);
  broadcast('status', statusPayload());
}

function checkDriveChanges() {
  if (!IS_WIN) return;
  const known = new Set(drives.map((d) => d.letter));
  const candidates = [];
  for (let c = 65; c <= 90; c++) {
    const letter = String.fromCharCode(c);
    const key = letter + ':';
    if (known.has(key)) continue;
    let ok = false;
    try {
      ok = fs.statSync(safePath(letter + ':\\')).isDirectory();
    } catch {
      ok = false;
    }
    if (ok) candidates.push(letter);
  }

  if (candidates.length) {
    const meta = queryDriveMeta();
    for (const letter of candidates) {
      const m = meta.get(letter + ':');
      if (m && m.driveType !== 2 && m.driveType !== 3) continue;
      // 新出现的盘符直接进入 U 盘面板。部分 USB 硬盘会被系统报告成
      // DriveType 3，且 Get-PhysicalDisk 取不到 BusType，不能再依赖 bus。
      addRemovableDrive(letter, { ...(m || {}), removable: true }).catch(() => {});
    }
  }

  for (const drive of [...drives]) {
    if (!drive.removable) continue;
    if (!driveStillHere(drive)) removeDrive(drive);
  }
}

// ---------------------------------------------------------------------------
// 扫描
// ---------------------------------------------------------------------------

function bumpDriveType(drive, name, size) {
  if (!drive.removable) return;
  const ext = path.extname(name).toLowerCase().slice(1) || '无扩展名';
  const v = drive.typeStats.get(ext) || { bytes: 0, files: 0 };
  v.bytes += size;
  v.files += 1;
  drive.typeStats.set(ext, v);
}

function suspiciousReason(name) {
  const lower = String(name || '').toLowerCase();
  if (lower === 'autorun.inf') return { reason: '自动运行配置文件', level: 'high' };
  if (DOUBLE_EXT_RE.test(lower)) return { reason: '伪装成普通文件的可执行文件', level: 'high' };
  const ext = path.extname(lower).slice(1);
  if (SUSPICIOUS_EXT.has(ext)) return { reason: `脚本或高风险文件（.${ext}）`, level: 'high' };
  if (ext === 'lnk') return { reason: '快捷方式（.lnk）', level: 'medium' };
  if (ext === 'js' || ext === 'jse') return { reason: `脚本文件（.${ext}）`, level: 'medium' };
  if (EXECUTABLE_EXT.has(ext)) return { reason: `可执行程序（.${ext}）`, level: 'medium' };
  return null;
}

function onFileSeen(node, fullPath, name, size, mtimeMs, drive) {
  drive.files += 1;
  drive.bytes += size;
  offerTop(fullPath, name, size, drive.letter, mtimeMs);
  offerRecent(fullPath, name, size, drive.letter, mtimeMs);
  trackFileExt(node, name, size);
  trackFileInsights(fullPath, name, size, mtimeMs);
  if (drive.removable) {
    if (drive.allFiles.length < 250000) {
      drive.allFiles.push({ name, path: fullPath, size, mtime: mtimeMs || 0 });
    }
    bumpDriveType(drive, name, size);
    const hit = suspiciousReason(name);
    if (hit && !/\\System Volume Information\\|\\\$RECYCLE\.BIN\\/i.test(fullPath)) {
      if (hit.level === 'high') {
        drive.suspiciousCount += 1;
        if (drive.suspicious.length < 120) {
          drive.suspicious.push({ name, path: fullPath, size, reason: hit.reason });
        }
      } else {
        drive.executableCount += 1;
        if (drive.executables.length < 120) {
          drive.executables.push({ name, path: fullPath, size, reason: hit.reason });
        }
      }
    }
  }
}

async function scanOneDir(node, drive, queue) {
  node.state = 'scanning';
  drive.currentDir = node.path;

  let entries;
  try {
    entries = await listEntries(node.path);
  } catch (err) {
    node.state = 'error';
    drive.errors += 1;
    pushError(node.path, err);
    return;
  }

  const fileNames = [];
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue; // 跳过 junction / 符号链接，避免环
    if (ent.isDirectory()) {
      const full = path.join(node.path, ent.name);
      if (shouldSkipPosix(full)) continue;
      const key = lower(full);
      let child = nodes.get(key);
      if (!child) {
        child = new DirNode(ent.name, full, drive.letter, node);
        nodes.set(key, child);
        ensureChildren(node).set(lower(ent.name), child);
        drive.dirs += 1;
        addTotals(node, 0, 0, 1);
        queue.push(child);
      }
    } else if (ent.isFile()) {
      fileNames.push(ent.name);
    } else {
      fileNames.push(ent.name);
    }
  }

  const CHUNK = STAT_CHUNK;
  for (let i = 0; i < fileNames.length; i += CHUNK) {
    const chunk = fileNames.slice(i, i + CHUNK);
    const stats = await Promise.all(
      chunk.map((name) =>
        fsp.lstat(safePath(path.join(node.path, name))).catch(() => null)
      )
    );
    let addSize = 0;
    let addFiles = 0;
    for (let j = 0; j < chunk.length; j++) {
      const st = stats[j];
      if (!st) {
        drive.errors += 1;
        continue;
      }
      const full = path.join(node.path, chunk[j]);
      if (st.isDirectory()) {
        // 扫描过程中类型变化，补建目录节点
        if (shouldSkipPosix(full)) continue;
        const key = lower(full);
        if (!nodes.has(key)) {
          const child = new DirNode(chunk[j], full, drive.letter, node);
          nodes.set(key, child);
          ensureChildren(node).set(lower(chunk[j]), child);
          drive.dirs += 1;
          addTotals(node, 0, 0, 1);
          queue.push(child);
        }
        continue;
      }
      if (!st.isFile()) continue;
      addSize += st.size;
      addFiles += 1;
      onFileSeen(node, full, chunk[j], st.size, st.mtimeMs, drive);
    }
    if (addSize || addFiles) {
      node.ownSize += addSize;
      node.ownFiles += addFiles;
      addTotals(node, addSize, addFiles, 0);
    }
    drive.currentDir = node.path;
  }
  node.state = 'done';
}

function underActiveScan(p) {
  const lp = lower(p);
  for (const root of activeScans) {
    if (lp === root) return true;
    if (IS_WIN ? lp.startsWith(root + '\\') : lp.startsWith(root === '/' ? '/' : root + '/')) return true;
  }
  return false;
}

async function scanTree(root, drive) {
  const scanKey = lower(root.path);
  if (activeScans.has(scanKey)) return;
  activeScans.add(scanKey);
  const queue = [root];
  let idx = 0;
  let active = 0;
  try {
    await new Promise((resolve) => {
      let settled = false;
      const pump = () => {
        if (settled) return;
        while (active < CONCURRENCY && idx < queue.length) {
          const node = queue[idx++];
          active += 1;
          scanOneDir(node, drive, queue)
            .catch((err) => {
              drive.errors += 1;
              pushError(node.path, err);
            })
            .finally(() => {
              active -= 1;
              pump();
            });
        }
        if (active === 0 && idx >= queue.length) {
          settled = true;
          resolve();
        }
      };
      pump();
    });
  } finally {
    activeScans.delete(scanKey);
  }
}

async function scanDrive(drive) {
  if (drive.removable) {
    drive.typeStats = new Map();
    drive.suspicious = [];
    drive.suspiciousCount = 0;
    drive.executableCount = 0;
    drive.executables = [];
    drive.allFiles = [];
  }
  drive.state = 'scanning';
  drive.startedAt = Date.now();
  broadcast('drive', drivePayload(drive));
  await scanTree(drive.node, drive);
  drive.state = 'watch';
  drive.finishedAt = Date.now();
  drive.scanMs = drive.finishedAt - drive.startedAt;
  startWatcher(drive);
  broadcast('drive', drivePayload(drive));
  broadcastInvalidate([drive.root]);
}

// ---------------------------------------------------------------------------
// 实时监听
// ---------------------------------------------------------------------------

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushWatch().catch(() => {});
  }, 700);
}

function startWatcher(drive) {
  if (drive.watcher) return;
  try {
    const watcher = fs.watch(drive.root, { recursive: true, persistent: true }, (evt, filename) => {
      if (!filename) return;
      const full = path.join(drive.root, filename.toString());
      pendingWatch.set(lower(full), { path: full, time: Date.now() });
      // 极端事件风暴时丢最旧的，避免内存膨胀
      if (pendingWatch.size > 8000) {
        pendingWatch.delete(pendingWatch.keys().next().value);
      }
      scheduleFlush();
    });
    watcher.on('error', (err) => {
      drive.watchState = 'error';
      drive.watchError = (err && err.code) || 'WATCH_ERROR';
      broadcast('drive', drivePayload(drive));
    });
    drive.watcher = watcher;
    drive.watchState = 'on';
    watchers.push(watcher);
  } catch (err) {
    drive.watchState = 'error';
    drive.watchError = (err && err.code) || 'WATCH_FAILED';
  }
}

function addFeed(items) {
  if (!items.length) return;
  for (const it of items) {
    recentChanges.unshift(it);
  }
  if (recentChanges.length > 80) recentChanges.length = 80;
  broadcast('changes', items.slice(0, 60));
}

async function rescanDir(node, drive) {
  let entries;
  try {
    entries = await listEntries(node.path);
  } catch {
    return { deltaSize: 0, deltaFiles: 0 };
  }

  const seen = new Set();
  const fileNames = [];
  const newDirs = [];

  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    const full = path.join(node.path, ent.name);
    const key = lower(full);
    seen.add(lower(ent.name));
    if (ent.isDirectory()) {
      if (!nodes.has(key)) {
        const child = new DirNode(ent.name, full, drive.letter, node);
        nodes.set(key, child);
        ensureChildren(node).set(lower(ent.name), child);
        drive.dirs += 1;
        addTotals(node, 0, 0, 1);
        newDirs.push(child);
      }
    } else if (ent.isFile()) {
      fileNames.push(ent.name);
    }
  }

  let ownSize = 0;
  let ownFiles = 0;
  const newExt = new Map();
  const CHUNK = STAT_CHUNK;
  for (let i = 0; i < fileNames.length; i += CHUNK) {
    const chunk = fileNames.slice(i, i + CHUNK);
    const stats = await Promise.all(
      chunk.map((name) =>
        fsp.lstat(safePath(path.join(node.path, name))).catch(() => null)
      )
    );
    for (let j = 0; j < chunk.length; j++) {
      const st = stats[j];
      if (!st || !st.isFile()) continue;
      ownSize += st.size;
      ownFiles += 1;
      const full = path.join(node.path, chunk[j]);
      offerTop(full, chunk[j], st.size, drive.letter, st.mtimeMs);
      offerRecent(full, chunk[j], st.size, drive.letter, st.mtimeMs);
      trackFileInsights(full, chunk[j], st.size, st.mtimeMs);
      bumpExtMap(newExt, extOf(chunk[j]), st.size, 1);
    }
  }

  // 删除已经不存在的子目录
  for (const [key, child] of (node.children ? [...node.children] : [])) {
    if (!seen.has(key)) {
      const s = child.totalSize;
      const f = child.totalFiles;
      const dc = 1 + child.totalDirs;
      subtractSubtreeExts(child);
      removeSubtree(child);
      if (node.children) node.children.delete(key);
      addTotals(node, -s, -f, -dc);
      drive.files -= f;
      drive.bytes -= s;
      drive.dirs -= dc;
    }
  }

  const deltaSize = ownSize - node.ownSize;
  const deltaFiles = ownFiles - node.ownFiles;
  if (deltaSize || deltaFiles) {
    node.ownSize = ownSize;
    node.ownFiles = ownFiles;
    addTotals(node, deltaSize, deltaFiles, 0);
    drive.bytes += deltaSize;
    drive.files += deltaFiles;
  }

  const oldExt = node.ext;
  const nextExt = newExt.size ? newExt : null;
  applyExtDiff(oldExt, nextExt);
  node.ext = nextExt;

  for (const child of newDirs) {
    scanTree(child, drive)
      .then(() => broadcastInvalidate([child.path]))
      .catch(() => {});
  }
  return { deltaSize, deltaFiles };
}

function removeSubtree(node) {
  const stack = [node];
  while (stack.length) {
    const n = stack.pop();
    nodes.delete(lower(n.path));
    for (const c of childValues(n)) stack.push(c);
  }
}

async function flushWatch() {
  if (flushing) return;
  flushing = true;
  try {
    const items = [...pendingWatch.values()];
    pendingWatch.clear();
    if (!items.length) return;

    const feed = [];
    const newDirs = [];

    const limited = items.slice(0, 400);
    for (const it of items.slice(400)) pendingWatch.set(lower(it.path), it);
    for (const it of limited) {
      let st = null;
      try {
        st = await fsp.lstat(safePath(it.path));
      } catch {
        st = null;
      }
      const parent = path.dirname(it.path);
      const drive = driveByLetter.get(driveOf(it.path));
      if (!drive) continue;

      if (st && st.isDirectory()) {
        const parentNode = nodes.get(lower(parent));
        if (parentNode) {
          const key = lower(it.path);
          let child = nodes.get(key);
          let created = false;
          if (!child) {
            child = new DirNode(path.basename(it.path), it.path, drive.letter, parentNode);
            nodes.set(key, child);
            ensureChildren(parentNode).set(path.basename(it.path).toLowerCase(), child);
            drive.dirs += 1;
            addTotals(parentNode, 0, 0, 1);
            created = true;
          }
          if (created) newDirs.push(child);
        } else {
          dirtyDirs.set(lower(parent), parent);
        }
        feed.push({
          kind: 'dir',
          path: it.path,
          name: path.basename(it.path),
          size: null,
          drive: driveOf(it.path),
          time: Date.now(),
        });
      } else if (st) {
        feed.push({
          kind: 'update',
          path: it.path,
          name: path.basename(it.path),
          size: st.size,
          drive: driveOf(it.path),
          time: Date.now(),
        });
        dirtyDirs.set(lower(parent), parent);
      } else {
        feed.push({
          kind: 'delete',
          path: it.path,
          name: path.basename(it.path),
          size: null,
          drive: driveOf(it.path),
          time: Date.now(),
        });
        dirtyDirs.set(lower(parent), parent);
      }
    }

    for (const child of newDirs) {
      scanTree(child, driveByLetter.get(driveOf(child.path)))
        .then(() => broadcastInvalidate([child.path]))
        .catch(() => {});
    }

    const invalidated = [];
    let processed = 0;
    if (rescanLast.size > 6000) rescanLast.clear();
    for (const [key, dirPath] of dirtyDirs) {
      if (processed >= 50) break;
      if (underActiveScan(dirPath)) continue;
      const last = rescanLast.get(key) || 0;
      if (Date.now() - last < 1500) continue;
      processed += 1;
      rescanLast.set(key, Date.now());
      dirtyDirs.delete(key);
      const node = nodes.get(key);
      const drive = driveByLetter.get(driveOf(dirPath));
      if (!node || !drive) continue;
      const delta = await rescanDir(node, drive);
      if (delta && (delta.deltaSize || delta.deltaFiles)) {
        invalidated.push(node.path);
        listingCache.delete(key);
      }
    }
    if (invalidated.length) broadcastInvalidate(invalidated);
    if (feed.length) addFeed(feed);
  } finally {
    flushing = false;
    if (pendingWatch.size || dirtyDirs.size) scheduleFlush();
  }
}

// ---------------------------------------------------------------------------
// 目录列表 / 搜索
// ---------------------------------------------------------------------------

function buildStarData(scope, limit = 2400) {
  const scoped = drives.filter((d) => (scope === 'usb' ? d.removable : !d.removable));
  const nodes = [];
  const maxDepth = 3;
  const perDrive = Math.max(120, Math.floor(limit / Math.max(1, scoped.length)));
  for (const drive of scoped) {
    let count = 0;
    const visit = (node, parentId, depth) => {
      if (!node || count >= perDrive) return;
      if (!node.totalSize && depth > 0) return;
      const id = node.path;
      nodes.push({
        id,
        parent: parentId,
        name: node.name || drive.letter,
        path: node.path,
        drive: drive.letter,
        depth,
        isDir: true,
        size: node.totalSize || 0,
        files: node.totalFiles || 0,
        dirs: node.totalDirs || 0,
      });
      count += 1;
      if (depth >= maxDepth) return;
      const children = node.children
        ? [...node.children.values()]
            .filter((c) => c.totalSize > 0)
            .sort((a, b) => b.totalSize - a.totalSize)
        : [];
      const maxKids = depth === 0 ? 64 : depth === 1 ? 36 : 20;
      for (const child of children.slice(0, maxKids)) {
        visit(child, id, depth + 1);
        if (count >= perDrive) break;
      }
      if (children.length > maxKids && count < perDrive) {
        const omitted = children.slice(maxKids);
        nodes.push({
          id: id + '#other-' + depth,
          parent: id,
          name: `其他 ${omitted.length} 项`,
          path: null,
          drive: drive.letter,
          depth: depth + 1,
          isDir: true,
          isOther: true,
          size: omitted.reduce((s, c) => s + (c.totalSize || 0), 0),
          files: omitted.reduce((s, c) => s + (c.totalFiles || 0), 0),
          dirs: omitted.length,
        });
        count += 1;
      }
    };
    if (drive.node) visit(drive.node, null, 0);
  }
  return {
    scope,
    generatedAt: Date.now(),
    nodes,
    truncated: nodes.length >= limit,
    totals: {
      files: scoped.reduce((s, d) => s + (d.files || 0), 0),
      dirs: scoped.reduce((s, d) => s + (d.dirs || 0), 0),
      bytes: scoped.reduce((s, d) => s + (d.bytes || 0), 0),
    },
  };
}

function systemInfo() {
  let osName = '未知系统';
  if (IS_WIN) {
    const build = Number(String(os.release()).split('.')[2] || 0);
    osName = build >= 22000 ? 'Windows 11' : 'Windows 10';
  } else if (process.platform === 'linux') {
    try {
      const text = fs.readFileSync('/etc/os-release', 'utf8');
      const m = text.match(/^PRETTY_NAME="?([^"\n]+)"?/m);
      osName = m ? m[1] : 'Linux';
    } catch {
      osName = 'Linux';
    }
  } else if (process.platform === 'darwin') {
    osName = 'macOS';
  }
  return {
    platform: process.platform,
    osName,
    release: os.release(),
    arch: os.arch(),
    hostname: os.hostname(),
    version: APP_VERSION,
  };
}

async function buildListing(rawPath, opts = {}) {
  if (!rawPath) {
    const scope = opts.scope === 'usb' ? 'usb' : 'local';
    const scoped = drives.filter((d) => (scope === 'usb' ? d.removable : !d.removable));
    const children = scoped.map((d) => ({
      name: d.letter,
      path: d.root,
      isDir: true,
      isDrive: true,
      size: d.node ? d.node.totalSize : 0,
      files: d.node ? d.node.totalFiles : 0,
      dirs: d.node ? d.node.totalDirs : 0,
      drive: d.letter,
      mtime: 0,
      state: d.state,
      capacity: d.total,
      free: d.free,
      removable: !!d.removable,
      volumeName: d.volumeName || '',
    }));
    return {
      overview: true,
      overviewScope: scope,
      path: '',
      name: scope === 'usb' ? '外部 U 盘总览' : '磁盘总览',
      size: children.reduce((s, c) => s + (c.size || 0), 0),
      files: children.reduce((s, c) => s + (c.files || 0), 0),
      dirs: children.reduce((s, c) => s + (c.dirs || 0), 0),
      drive: '',
      children,
      totalChildren: children.length,
      truncated: false,
      scanning: scoped.some((d) => d.state === 'scanning'),
    };
  }

  const p = normalizePath(rawPath);
  const key = lower(p);
  const cached = listingCache.get(key);
  if (!opts.nocache && cached && Date.now() - cached.t < 2200) return cached.data;

  const node = nodes.get(key);
  let entries;
  try {
    entries = await listEntries(p);
  } catch (err) {
    throw httpError(404, '无法读取该目录：' + ((err && err.code) || '错误'));
  }

  const dirNames = [];
  const fileNames = [];
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    if (ent.isDirectory()) dirNames.push(ent.name);
    else fileNames.push(ent.name);
  }

  const drive = driveByLetter.get(driveOf(p));
  const dirStats = await statMany(p, dirNames, 16);
  const fileStats = await statMany(p, fileNames, 32);

  const children = [];
  for (let i = 0; i < dirNames.length; i++) {
    const full = path.join(p, dirNames[i]);
    const child = nodes.get(lower(full));
    const st = dirStats[i];
    children.push({
      name: dirNames[i],
      path: full,
      isDir: true,
      size: child ? child.totalSize : null,
      files: child ? child.totalFiles : null,
      dirs: child ? child.totalDirs : null,
      drive: driveOf(p),
      mtime: st ? st.mtimeMs : 0,
      state: child ? child.state : 'unscanned',
    });
  }
  for (let i = 0; i < fileNames.length; i++) {
    const st = fileStats[i];
    if (!st) continue;
    children.push({
      name: fileNames[i],
      path: path.join(p, fileNames[i]),
      isDir: false,
      size: st.size,
      files: null,
      dirs: null,
      drive: driveOf(p),
      mtime: st.mtimeMs,
      state: 'file',
    });
  }

  children.sort((a, b) => (b.size || 0) - (a.size || 0));
  const totalChildren = children.length;
  const limited = children.slice(0, LIST_LIMIT);

  const data = {
    overview: false,
    path: p,
    name: node ? node.name : path.basename(p) || p,
    size: node ? node.totalSize : children.reduce((s, c) => s + (c.size || 0), 0),
    files: node ? node.totalFiles : children.reduce((s, c) => s + (c.files || 0), 0),
    dirs: node ? node.totalDirs : 0,
    drive: driveOf(p),
    capacity: drive ? drive.total : null,
    free: drive ? drive.free : null,
    scanning: !!(node && node.state === 'scanning') || !!(drive && drive.state === 'scanning'),
    children: limited,
    totalChildren,
    truncated: totalChildren > LIST_LIMIT,
  };
  listingCache.set(key, { t: Date.now(), data });
  if (listingCache.size > 24) listingCache.delete(listingCache.keys().next().value);
  return data;
}

function searchNodes(q) {
  const needle = String(q || '').trim().toLowerCase();
  if (!needle) return { dirs: [], files: [] };
  const dirs = [];
  for (const node of nodes.values()) {
    if (node.parent && node.name.toLowerCase().includes(needle)) {
      dirs.push({
        name: node.name,
        path: node.path,
        size: node.totalSize,
        files: node.totalFiles,
        drive: driveOf(node.path),
      });
      if (dirs.length > 4000) break;
    }
  }
  dirs.sort((a, b) => b.size - a.size);
  const files = topHeap
    .list()
    .filter((f) => f.name.toLowerCase().includes(needle))
    .slice(0, 80);
  return { dirs: dirs.slice(0, 30), files };
}

// ---------------------------------------------------------------------------
// 状态与推送
// ---------------------------------------------------------------------------

function drivePayload(d) {
  let readBps = 0;
  let writeBps = 0;
  if (d.removable) {
    const io = (procSnapshot.disks || []).find((x) => x.name === d.letter);
    if (io) {
      readBps = io.read || 0;
      writeBps = io.write || 0;
    }
  }
  const types = d.removable
    ? [...d.typeStats.entries()]
        .map(([ext, v]) => ({ ext, bytes: v.bytes, files: v.files }))
        .filter((t) => t.bytes > 0 || t.files > 0)
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, 10)
    : [];
  return {
    letter: d.letter,
    root: d.root,
    state: d.state,
    watchState: d.watchState,
    watchError: d.watchError,
    total: d.total,
    free: d.free,
    files: d.files,
    bytes: d.bytes,
    dirs: d.dirs,
    errors: d.errors,
    currentDir: d.currentDir,
    startedAt: d.startedAt,
    finishedAt: d.finishedAt,
    scanMs: d.scanMs,
    removable: !!d.removable,
    volumeName: d.volumeName || '',
    busType: d.busType || '',
    readBps,
    writeBps,
    types,
    suspicious: d.removable ? d.suspicious.slice(0, 20) : [],
    suspiciousCount: d.suspiciousCount || 0,
    executableCount: d.executableCount || 0,
    executables: d.removable ? (d.executables || []).slice(0, 5) : [],
  };
}

function statusPayload() {
  let bytes = 0;
  let files = 0;
  let dirs = 0;
  for (const d of drives) {
    bytes += d.bytes;
    files += d.files;
    dirs += d.dirs;
  }
  const extTop = [...extStats.entries()]
    .map(([ext, v]) => ({ ext, bytes: v.bytes, files: v.files }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 12);

  return {
    now: Date.now(),
    startedAt: STARTED_AT,
    version: APP_VERSION,
    platform: process.platform,
    dataDir: DATA_DIR,
    phase,
    scanning: drives.some((d) => d.state === 'scanning'),
    drives: drives.map(drivePayload),
    totals: { bytes, files, dirs },
    extTop,
    recentChanges: recentChanges.slice(0, 40),
    errors: errors.slice(0, 10),
    errorCount: drives.reduce((s, d) => s + d.errors, 0),
    network: networkPayload(),
    processes: processPayload(),
  };
}

// ---------------------------------------------------------------------------
// 文件类型统计 / 历史趋势 / 开机自启
// ---------------------------------------------------------------------------

function typesPayload(limit = 200) {
  const list = [...extStats.entries()]
    .map(([ext, v]) => ({ ext, bytes: v.bytes, files: v.files }))
    .filter((t) => t.bytes > 0 || t.files > 0)
    .sort((a, b) => b.bytes - a.bytes);
  let totalBytes = 0;
  let totalFiles = 0;
  for (const t of list) {
    totalBytes += t.bytes;
    totalFiles += t.files;
  }
  return {
    types: list.slice(0, limit),
    totalBytes,
    totalFiles,
    typeCount: list.length,
    version: APP_VERSION,
  };
}

function loadHistory() {
  try {
    if (!fs.existsSync(HISTORY_FILE)) return;
    const cutoff = Date.now() - HISTORY_RETENTION_MS;
    const rows = [];
    for (const line of fs.readFileSync(HISTORY_FILE, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const p = JSON.parse(line);
        if (p && typeof p.t === 'number' && p.t >= cutoff) rows.push(p);
      } catch {}
    }
    rows.sort((a, b) => a.t - b.t);
    const dedup = [];
    for (const p of rows) {
      if (!dedup.length || p.t - dedup[dedup.length - 1].t >= 1000) dedup.push(p);
    }
    history.push(...dedup);
    lastHistoryAt = history.length ? history[history.length - 1].t : 0;
    try {
      fs.writeFileSync(
        HISTORY_FILE,
        history.map((p) => JSON.stringify(p)).join('\n') + (history.length ? '\n' : '')
      );
    } catch {}
  } catch {}
}

function recordHistory(force) {
  const now = Date.now();
  if (!drives.length) return;
  if (phase === 'scanning' && !force) return;
  if (now - lastHistoryAt < (force ? 5000 : HISTORY_INTERVAL_MS)) return;
  const point = { t: now, bytes: 0, files: 0, dirs: 0, drives: {} };
  for (const d of drives) {
    point.bytes += d.bytes;
    point.files += d.files;
    point.dirs += d.dirs;
    point.drives[d.letter] = { bytes: d.bytes, files: d.files };
  }
  if (history.length && now - history[history.length - 1].t < 5000) {
    history[history.length - 1] = point;
  } else {
    history.push(point);
  }
  if (history.length > 25000) history.splice(0, history.length - 25000);
  const cutoff = Date.now() - HISTORY_RETENTION_MS;
  while (history.length && history[0].t < cutoff) history.shift();
  lastHistoryAt = now;
  try {
    fs.appendFileSync(HISTORY_FILE, JSON.stringify(point) + '\n');
  } catch {}
  broadcast('history', point);
}

function historyPayload(hours) {
  const cutoff = Date.now() - hours * 3600 * 1000;
  return {
    points: history.filter((p) => p.t >= cutoff),
    hours,
    retentionHours: 168,
    intervalSeconds: Math.round(HISTORY_INTERVAL_MS / 1000),
    drives: drives.map((d) => d.letter),
    version: APP_VERSION,
  };
}

// ---------------------------------------------------------------------------
// 开机自启（当前用户 HKCU Run）
// ---------------------------------------------------------------------------

const AUTOSTART_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const AUTOSTART_NAME = 'FileScope';
const AUTOSTART_POSITION_FILE = path.join(DATA_DIR, 'autostart-position.txt');
const DEFAULT_AUTOSTART_POSITION = 'top-right';

function readAutostartPosition() {
  try {
    const value = fs.readFileSync(AUTOSTART_POSITION_FILE, 'utf8').trim().toLowerCase();
    if (value === 'top-left' || value === 'top-right') return value;
  } catch {}
  return DEFAULT_AUTOSTART_POSITION;
}

function normalizeAutostartPosition(value) {
  const position = String(value || '').trim().toLowerCase();
  if (position === 'top-left' || position === 'top-right') return position;
  throw httpError(400, '小窗位置只能是 top-left 或 top-right');
}

function setAutostartPosition(value) {
  const position = normalizeAutostartPosition(value);
  try {
    fs.writeFileSync(AUTOSTART_POSITION_FILE, position, 'utf8');
  } catch (err) {
    throw httpError(500, '保存小窗位置失败：' + err.message);
  }
  return position;
}

function decodeRegOutput(buf) {
  if (!buf) return '';
  try {
    return new TextDecoder('gbk').decode(buf);
  } catch {
    return Buffer.from(buf).toString('utf8');
  }
}

function runReg(args) {
  return spawnSync('reg.exe', args, { windowsHide: true, timeout: 10000 });
}

function autostartInfo() {
  let command = '';
  try {
    const out = runReg(['query', AUTOSTART_KEY, '/v', AUTOSTART_NAME]);
    if (out.status === 0 && out.stdout) {
      const text = decodeRegOutput(out.stdout);
      const m = text.match(/REG_SZ\s+(.+)/);
      if (m) command = m[1].trim();
    }
  } catch {}
  const position = readAutostartPosition();
  return {
    enabled: !!command,
    command,
    supported: !!LAUNCHER_EXE,
    target: LAUNCHER_EXE || '',
    key: AUTOSTART_KEY + '\\' + AUTOSTART_NAME,
    position,
    positionLabel: position === 'top-left' ? '左上角' : '右上角',
    version: APP_VERSION,
  };
}

function setAutostart(enabled) {
  if (!LAUNCHER_EXE) {
    throw httpError(400, '源码模式不支持一键自启；请使用打包后的 FileScope.exe');
  }
  if (enabled) {
    // 通过 .reg 导入，确保带空格的路径在注册表里保留引号
    const command = `"${LAUNCHER_EXE}" --autostart`;
    const escaped = command.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const content =
      'Windows Registry Editor Version 5.00\r\n\r\n' +
      '[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run]\r\n' +
      `"${AUTOSTART_NAME}"="${escaped}"\r\n`;
    const regFile = path.join(DATA_DIR, 'autostart.reg');
    try {
      fs.writeFileSync(
        regFile,
        Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(content, 'utf16le')])
      );
      const out = runReg(['import', regFile]);
      if (out.status !== 0) {
        const detail = decodeRegOutput(out.stderr || out.stdout).trim();
        throw httpError(500, '写入启动项失败：' + (detail || '错误码 ' + out.status));
      }
    } finally {
      try {
        fs.unlinkSync(regFile);
      } catch {}
    }
  } else {
    runReg(['delete', AUTOSTART_KEY, '/v', AUTOSTART_NAME, '/f']);
  }
  const info = autostartInfo();
  if (enabled && !info.enabled) {
    throw httpError(500, '启动项写入后未生效，请检查当前用户权限');
  }
  if (!enabled && info.enabled) {
    throw httpError(500, '删除启动项失败，请检查当前用户权限');
  }
  return info;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1e6) {
        reject(httpError(413, '请求体过大'));
        req.destroy();
        return;
      }
      data += chunk;
    });
    req.on('end', () => {
      if (!data.trim()) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(httpError(400, 'JSON 格式错误'));
      }
    });
    req.on('error', reject);
  });
}

function writeRuntimeState(port) {
  try {
    fs.writeFileSync(path.join(STATE_DIR, 'port.txt'), String(port));
    fs.writeFileSync(
      path.join(STATE_DIR, 'runtime.json'),
      JSON.stringify({ port, pid: process.pid, version: APP_VERSION, startedAt: STARTED_AT })
    );
  } catch {}
}

function clearRuntimeState() {
  try {
    fs.unlinkSync(path.join(STATE_DIR, 'port.txt'));
  } catch {}
}

function broadcast(event, data) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
    }
  }
}

function broadcastInvalidate(paths) {
  if (!paths || !paths.length) return;
  broadcast('invalidate', { paths: paths.slice(0, 30) });
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function handleApi(req, res, url) {
  const p = url.pathname;

  if (p === '/api/system') {
    return sendJson(res, 200, systemInfo());
  }

  if (p === '/api/status') {
    return sendJson(res, 200, statusPayload());
  }

  if (p === '/api/mini') {
    return sendJson(res, 200, {
      version: APP_VERSION,
      scanning: phase === 'scanning',
      drives: drives.map((d) => ({
        letter: d.letter,
        root: d.root,
        removable: !!d.removable,
        volumeName: d.volumeName || '',
        total: d.total,
        free: d.free,
        files: d.files,
        bytes: d.bytes,
        state: d.state,
      })),
    });
  }

  if (p === '/api/ui-mode') {
    const requested = url.searchParams.get('mode') || (req.method === 'POST' ? await readJsonBody(req).then((b) => b && b.mode).catch(() => null) : null);
    const mode = setUiMode(requested);
    return sendJson(res, 200, { ok: true, mode });
  }

  if (p === '/api/dir') {
    try {
      const data = await buildListing(url.searchParams.get('path') || '', {
        nocache: url.searchParams.get('nocache') === '1',
        scope: url.searchParams.get('scope') === 'usb' ? 'usb' : 'local',
      });
      return sendJson(res, 200, data);
    } catch (err) {
      return sendJson(res, err.status || 500, { error: err.message });
    }
  }

  if (p === '/api/top') {
    const limit = Math.max(10, Math.min(500, Number(url.searchParams.get('limit') || 200)));
    return sendJson(res, 200, {
      files: topHeap.list().slice(0, limit),
      total: topHeap.list().length,
    });
  }

  if (p === '/api/top-dirs') {
    const limit = Math.max(5, Math.min(30, Number(url.searchParams.get('limit') || 10)));
    if (!topDirsCache.data || Date.now() - topDirsCache.at > 8000) {
      const list = [];
      for (const node of nodes.values()) {
        if (!node.parent || !node.totalSize) continue;
        list.push({
          name: node.name,
          path: node.path,
          drive: driveOf(node.path),
          size: node.totalSize,
          files: node.totalFiles,
          dirs: node.totalDirs,
        });
      }
      list.sort((a, b) => b.size - a.size);
      topDirsCache = { at: Date.now(), data: list.slice(0, 30) };
    }
    return sendJson(res, 200, { dirs: topDirsCache.data.slice(0, limit) });
  }

  if (p === '/api/recent-files') {
    const limit = Math.max(5, Math.min(30, Number(url.searchParams.get('limit') || 10)));
    return sendJson(res, 200, {
      files: recentHeap.list().slice(0, limit),
      total: recentHeap.list().length,
    });
  }

  if (p === '/api/insights') {
    if (!emptyDirsCache.data || Date.now() - emptyDirsCache.at > 10000) {
      const empty = [];
      for (const node of nodes.values()) {
        if (!node.parent) continue;
        if (node.totalFiles === 0 && (!node.children || node.children.size === 0)) {
          empty.push({ name: node.name, path: node.path, drive: driveOf(node.path) });
        }
      }
      empty.sort((a, b) => a.path.localeCompare(b.path));
      emptyDirsCache = { at: Date.now(), data: empty.slice(0, 30) };
    }
    const age = AGE_BUCKET_DEFS.map((b) => ({ id: b.id, label: b.label, ...(ageStats.get(b.id) || { files: 0, bytes: 0 }) }));
    const sizes = SIZE_BUCKET_DEFS.map((b) => ({ id: b.id, label: b.label, ...(sizeStats.get(b.id) || { files: 0, bytes: 0 }) }));
    const cutoff = Date.now() - 365 * 86400000;
    const oldLarge = topHeap.list()
      .filter((f) => f.mtime && f.mtime < cutoff)
      .sort((a, b) => a.mtime - b.mtime)
      .slice(0, 12);
    const junkKinds = [...junkStats.kinds.entries()]
      .map(([kind, bytes]) => ({ kind, bytes }))
      .sort((a, b) => b.bytes - a.bytes);
    return sendJson(res, 200, {
      age,
      sizes,
      emptyDirs: emptyDirsCache.data,
      emptyDirsTotal: emptyDirsCache.data.length,
      oldLarge,
      junk: {
        files: junkStats.files,
        bytes: junkStats.bytes,
        kinds: junkKinds,
        top: junkStats.top.slice(0, 8),
      },
    });
  }

  if (p === '/api/search') {
    return sendJson(res, 200, searchNodes(url.searchParams.get('q') || ''));
  }

  if (p === '/api/types') {
    const limit = Math.max(10, Math.min(500, Number(url.searchParams.get('limit') || 200)));
    return sendJson(res, 200, typesPayload(limit));
  }

function appMemoryUsed() {
  return Math.max(Number(procSnapshot.groupWs) || 0, process.memoryUsage().rss || 0);
}

  if (p === '/api/memory') {
    const m = process.memoryUsage();
    const total = os.totalmem();
    const free = os.freemem();
    const usedApp = appMemoryUsed();
    recordAppMemory(usedApp);
    const peak7d = appMemoryPeak7d();
    const appLimit = Math.max(peak7d, usedApp);
    return sendJson(res, 200, {
      rss: m.rss,
      heapTotal: m.heapTotal,
      heapUsed: m.heapUsed,
      external: m.external,
      arrayBuffers: m.arrayBuffers || 0,
      nodes: nodes.size,
      historyPoints: history.length,
      listingCache: listingCache.size,
      pendingWatch: pendingWatch.size,
      dirtyDirs: dirtyDirs.size,
      uptimeSeconds: Math.round(process.uptime()),
      version: APP_VERSION,
      system: { total, free, used: total - free },
      processCount: procSnapshot.total,
      appProcesses: procSnapshot.groupWs || 0,
      appUsed: usedApp,
      appLimit,
      appPeak7d: peak7d,
      appMemoryWindowDays: 7,
      appMemoryPoints: appMemoryPoints.length,
      overLimit: false,
      trimmed: false,
    });
  }

  if (p === '/api/network') {
    return sendJson(res, 200, networkPayload());
  }

  if (p === '/api/processes') {
    return sendJson(res, 200, processPayload());
  }

  if (p === '/api/star') {
    const scope = url.searchParams.get('scope') === 'usb' ? 'usb' : 'local';
    const limit = Math.max(200, Math.min(5000, Number(url.searchParams.get('limit') || 2400)));
    return sendJson(res, 200, buildStarData(scope, limit));
  }

  if (p === '/api/usb-files') {
    const letter = String(url.searchParams.get('letter') || '').toUpperCase();
    const drive = drives.find((d) => d.removable && d.letter === letter);
    if (!drive) return sendJson(res, 404, { error: 'U 盘未连接' });
    const page = Math.max(1, Math.min(10000, Number(url.searchParams.get('page') || 1)));
    const pageSize = Math.max(10, Math.min(200, Number(url.searchParams.get('pageSize') || 50)));
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
    let list = drive.allFiles;
    if (q) {
      list = list.filter((f) => f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q));
    }
    list = list.slice().sort((a, b) => b.size - a.size);
    const total = list.length;
    const start = (page - 1) * pageSize;
    return sendJson(res, 200, {
      letter: drive.letter,
      volumeName: drive.volumeName || '',
      total,
      page,
      pageSize,
      items: list.slice(start, start + pageSize),
    });
  }

  if (p === '/api/open') {
    const target = url.searchParams.get('path');
    if (!target) return sendJson(res, 400, { error: '缺少 path' });
    let full;
    try {
      full = normalizePath(target);
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.message });
    }
    let stat;
    try {
      stat = fs.statSync(safePath(full));
    } catch {
      return sendJson(res, 404, { error: '文件不存在或无法访问' });
    }
    if (!stat.isFile() && !stat.isDirectory()) {
      return sendJson(res, 400, { error: '不支持的文件类型' });
    }
    // The desktop shell (C#) runs in the user's normal process context and can
    // use ShellExecute reliably. Ask it to open the file; fall back to explorer.
    if (LAUNCHER_EXE) {
      try {
        fs.writeFileSync(path.join(STATE_DIR, 'open-request.txt'), full, 'utf8');
        return sendJson(res, 200, { ok: true, isDir: stat.isDirectory(), native: true });
      } catch {}
    }
    try {
      const command = IS_WIN ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
      const args = IS_WIN ? [full] : [full];
      const child = spawn(command, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    } catch (err) {
      return sendJson(res, 500, { error: '无法打开：' + err.message });
    }
    return sendJson(res, 200, { ok: true, isDir: stat.isDirectory() });
  }

  if (p === '/api/history') {
    const hours = Math.max(1, Math.min(168, Number(url.searchParams.get('hours') || 24)));
    return sendJson(res, 200, historyPayload(hours));
  }

  if (p === '/api/autostart') {
    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (Object.prototype.hasOwnProperty.call(body, 'position')) {
          setAutostartPosition(body.position);
        }
        if (Object.prototype.hasOwnProperty.call(body, 'enabled')) {
          setAutostart(!!body.enabled);
        }
        return sendJson(res, 200, autostartInfo());
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message });
      }
    }
    return sendJson(res, 200, autostartInfo());
  }

  if (p === '/api/reveal') {
    const target = url.searchParams.get('path');
    if (!target) return sendJson(res, 400, { error: '缺少 path' });
    let full;
    try {
      full = normalizePath(target);
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.message });
    }
    let ok = false;
    try {
      ok = fs.existsSync(safePath(full));
    } catch {
      ok = false;
    }
    if (!ok) return sendJson(res, 404, { error: '文件不存在' });
    if (IS_WIN && LAUNCHER_EXE) {
      try {
        fs.writeFileSync(path.join(STATE_DIR, 'reveal-request.txt'), full, 'utf8');
        return sendJson(res, 200, { ok: true, native: true });
      } catch {}
    }
    try {
      const folder = path.dirname(full);
      if (IS_WIN) {
        // 直接打开所在文件夹。explorer.exe /select 在部分 Windows 上会
        // 复用后台窗口或不出现在前台，改为打开目录更稳定。
        spawn('explorer.exe', [folder], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      } else {
        const command = process.platform === 'darwin' ? 'open' : 'xdg-open';
        spawn(command, process.platform === 'darwin' ? ['-R', full] : [folder], { detached: true, stdio: 'ignore' }).unref();
      }
    } catch {
      return sendJson(res, 500, { error: '无法打开文件所在位置' });
    }
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    sseClients.add(res);
    res.write(`event: status\ndata: ${JSON.stringify(statusPayload())}\n\n`);
    const ping = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(ping);
      }
    }, 15000);
    req.on('close', () => {
      clearInterval(ping);
      sseClients.delete(res);
    });
    return;
  }

  sendJson(res, 404, { error: '未知接口' });
}

function serveStatic(req, res, url) {
  let name = url.pathname === '/' ? '/index.html' : url.pathname;
  if (!/^\/[\w.-]+(\/[\w.-]+)*$/.test(name)) {
    res.writeHead(400);
    return res.end('bad request');
  }
  const file = path.join(PUBLIC_DIR, name);
  if (!file.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('forbidden');
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(buf);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch((err) => {
      if (!res.headersSent) sendJson(res, 500, { error: String((err && err.message) || err) });
      else res.end();
    });
  } else {
    serveStatic(req, res, url);
  }
});

async function listenWithFallback() {
  for (let i = 0; i < 20; i++) {
    const port = PORT + i;
    try {
      await new Promise((resolve, reject) => {
        const onError = (err) => {
          server.removeListener('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, HOST);
      });
      return port;
    } catch (err) {
      if (err.code !== 'EADDRINUSE') throw err;
    }
  }
  throw new Error('端口 4780-4799 全部被占用');
}

function openBrowser(url) {
  try {
    const child = IS_WIN
      ? spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true })
      : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch {
    /* 用户可手动打开 */
  }
}

function sampleNetwork() {
  if (netBusy) return;
  if (!IS_WIN) {
    netBusy = true;
    fs.readFile('/proc/net/dev', 'utf8', (err, text) => {
      netBusy = false;
      if (err) {
        netSnapshot.error = err.message;
        return;
      }
      let rx = 0;
      let tx = 0;
      for (const line of text.split('\n')) {
        const m = line.match(/^\s*[^:]+:\s*(\d+)\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+(\d+)/);
        if (m) {
          rx += Number(m[1]);
          tx += Number(m[2]);
        }
      }
      updateNetworkCounters(rx, tx);
    });
    return;
  }
  netBusy = true;
  execFile('netstat.exe', ['-e'], { windowsHide: true, timeout: 4000, encoding: 'buffer' }, (err, stdout) => {
    netBusy = false;
    if (err) {
      sampleNetworkFallback(err);
      return;
    }
    let text;
    try {
      text = new TextDecoder('gbk').decode(stdout);
    } catch {
      text = String(stdout || '');
    }
    const m = text.match(/^\s*(?:Bytes|字节)\s+([\d,]+)\s+([\d,]+)/mi);
    if (!m) {
      netSnapshot.error = '无法解析网络计数器';
      sampleNetworkFallback(new Error('netstat parse failed'));
      return;
    }
    updateNetworkCounters(Number(String(m[1]).replace(/,/g, '')), Number(String(m[2]).replace(/,/g, '')));
  });
}

function sampleNetworkFallback(reason) {
  if (netFallbackBusy) return;
  const now = Date.now();
  if (now < netFallbackNext) return;
  netFallbackBusy = true;
  netFallbackNext = now + 8000;
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    '$rx=0; $tx=0',
    'try {',
    '  foreach ($s in (Get-NetAdapterStatistics -ErrorAction Stop)) { $rx += [double]$s.ReceivedBytes; $tx += [double]$s.SentBytes }',
    '} catch {',
    '  try { foreach ($s in (Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface)) { $rx += [double]$s.BytesReceivedPersec; $tx += [double]$s.BytesSentPersec } } catch {}',
    '}',
    'Write-Output ("{0} {1}" -f [long]$rx,[long]$tx)',
  ].join('\n');
  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { windowsHide: true, timeout: 8000, encoding: 'buffer' },
    (err, stdout) => {
      netFallbackBusy = false;
      if (err) {
        netSnapshot.error = reason ? String(reason.message || reason) : '网络计数器不可用';
        return;
      }
      const text = new TextDecoder('utf8').decode(stdout);
      const m = text.match(/(\d+)\s+(\d+)/);
      if (!m) {
        netSnapshot.error = '网络计数器不可用';
        return;
      }
      updateNetworkCounters(Number(m[1]), Number(m[2]));
    }
  );
}

function updateNetworkCounters(rx, tx) {
  const now = Date.now();
  if (netPrev && now > netPrev.at) {
    const dt = (now - netPrev.at) / 1000;
    let dr = rx - netPrev.rx;
    let ds = tx - netPrev.tx;
    if (dr < 0 || ds < 0) {
      dr = 0;
      ds = 0;
    }
    const down = dr / dt;
    const up = ds / dt;
    netSnapshot = {
      at: now,
      down,
      up,
      totalDown: rx,
      totalUp: tx,
      error: null,
    };
    netHistory.push({ t: now, down, up });
    while (netHistory.length > NET_HISTORY_MAX) netHistory.shift();
  } else {
    netSnapshot = {
      at: now,
      down: 0,
      up: 0,
      totalDown: rx,
      totalUp: tx,
      error: null,
    };
  }
  netPrev = { rx, tx, at: now };
}

function networkPayload() {
  return {
    ...netSnapshot,
    history: netHistory.slice(-60),
  };
}

const PROC_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
$parentPid = ${process.pid}
while ($true) {
  if (-not (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)) { break }
  $conns = @{}
  Get-NetTCPConnection | ForEach-Object {
    $k = [int]$_.OwningProcess
    if ($k -gt 0) { $conns[$k] = 1 + [int]$conns[$k] }
  }
  $disks = @()
  Get-CimInstance Win32_PerfFormattedData_PerfDisk_LogicalDisk | ForEach-Object {
    $disks += [pscustomobject]@{
      name = [string]$_.Name
      read = [double]$_.DiskReadBytesPerSec
      write = [double]$_.DiskWriteBytesPerSec
    }
  }
  $list = New-Object System.Collections.ArrayList
  $procMap = @{}
  Get-Process | ForEach-Object { $procMap[[int]$_.Id] = $_ }
  foreach ($p in (Get-CimInstance Win32_Process)) {
    if ($p.ProcessId -le 4 -or $p.ProcessId -eq $PID) { continue }
    $proc = $procMap[[int]$p.ProcessId]
    if (-not $proc) { continue }
    $name = [string]$p.Name
    if ($name.EndsWith('.exe', [StringComparison]::OrdinalIgnoreCase)) {
      $name = $name.Substring(0, $name.Length - 4)
    }
    [void]$list.Add([pscustomobject]@{
      pid = [int]$p.ProcessId
      ppid = [int]$p.ParentProcessId
      name = $name
      ws = [long]$proc.WorkingSet64
      priv = [long]$proc.PrivateMemorySize64
      cpu = [double]$proc.CPU
      conn = [int]$conns[$p.ProcessId]
    })
  }
  [pscustomobject]@{
    t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    self = [int]$PID
    node = ${process.pid}
    procs = $list
    disks = $disks
  } | ConvertTo-Json -Compress -Depth 3
  Start-Sleep -Milliseconds 1800
}
`;

function startProcessSampler() {
  if (procChild || procStopping || !processSamplerAllowed || uiMode !== 'normal') return;
  if (!IS_WIN) {
    procSnapshot.error = 'Linux 暂不支持逐进程内存排行';
    procSnapshot.at = Date.now();
    return;
  }
  try {
    const useNative = !nativeSamplerFailed && fs.existsSync(NATIVE_SAMPLER);
    const command = useNative ? NATIVE_SAMPLER : 'powershell.exe';
    const args = useNative
      ? [String(process.pid)]
      : ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PROC_SCRIPT];
    procChild = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let buf = '';
    procChild.stdout.setEncoding('utf8');
    procChild.stdout.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim().replace(/^\uFEFF/, '');
        buf = buf.slice(idx + 1);
        if (!line.startsWith('{')) continue;
        try {
          updateProcessSnapshot(JSON.parse(line));
        } catch {}
      }
      if (buf.length > 4 * 1024 * 1024) buf = '';
    });
    procChild.on('error', () => {
      if (useNative) nativeSamplerFailed = true;
      procChild = null;
      if (!procStopping && processSamplerAllowed && uiMode === 'normal') {
        clearTimeout(procRestartTimer);
        procRestartTimer = setTimeout(startProcessSampler, 3000);
      }
    });
    procChild.on('exit', (code) => {
      if (useNative && code && code !== 0) nativeSamplerFailed = true;
      procChild = null;
      if (!procStopping && processSamplerAllowed && uiMode === 'normal') {
        clearTimeout(procRestartTimer);
        procRestartTimer = setTimeout(startProcessSampler, 3000);
      }
    });
  } catch (err) {
    procSnapshot.error = err.message;
    clearTimeout(procRestartTimer);
    procRestartTimer = setTimeout(startProcessSampler, 5000);
  }
}

function stopProcessSampler() {
  processSamplerAllowed = false;
  if (procRestartTimer) {
    clearTimeout(procRestartTimer);
    procRestartTimer = null;
  }
  const child = procChild;
  procChild = null;
  if (child) {
    try {
      child.kill();
    } catch {}
  }
}

function setUiMode(requested) {
  const mode = requested === 'normal' ? 'normal' : requested === 'mini' ? 'mini' : uiMode;
  if (mode === 'normal') {
    uiMode = 'normal';
    if (!networkTimer && !procStopping) {
      sampleNetwork();
      networkTimer = setInterval(sampleNetwork, 1000);
    }
    processSamplerAllowed = true;
    startProcessSampler();
  } else {
    uiMode = 'mini';
    if (networkTimer) {
      clearInterval(networkTimer);
      networkTimer = null;
    }
    stopProcessSampler();
  }
  return uiMode;
}

function updateProcessSnapshot(obj) {
  if (!obj || !Array.isArray(obj.procs)) return;
  const now = Number(obj.t) || Date.now();
  const selfPid = Number(obj.self) || 0;
  const seen = new Set();
  const list = [];
  const groupNames = new Set(['filescope', 'node', 'msedgewebview2', 'filescopesampler']);
  let groupWs = 0;
  const byPid = new Map();
  for (const p of obj.procs) {
    const pid = Number(p.pid);
    if (pid) byPid.set(pid, p);
  }
  const nodePid = Number(obj.node) || 0;
  let rootPid = 0;
  let cursor = nodePid;
  for (let depth = 0; depth < 12 && cursor; depth += 1) {
    const p = byPid.get(cursor);
    if (!p) break;
    const name = String(p.name || '').toLowerCase();
    if (name === 'filescope') {
      rootPid = cursor;
      break;
    }
    cursor = Number(p.ppid) || 0;
  }
  const groupSet = new Set();
  if (rootPid) {
    const childMap = new Map();
    for (const p of obj.procs) {
      const pid = Number(p.pid);
      const ppid = Number(p.ppid);
      if (!pid || !ppid) continue;
      if (!childMap.has(ppid)) childMap.set(ppid, []);
      childMap.get(ppid).push(pid);
    }
    const stack = [rootPid];
    while (stack.length) {
      const pid = stack.pop();
      if (!pid || groupSet.has(pid)) continue;
      groupSet.add(pid);
      const children = childMap.get(pid);
      if (children) stack.push(...children);
    }
  }

  for (const p of obj.procs) {
    const pid = Number(p.pid);
    if (!pid || pid === selfPid) continue;
    const name = String(p.name || '?');
    if (SYSTEM_PROCESS_NAMES.has(name.toLowerCase())) continue;
    const ws = Math.max(0, Number(p.ws) || 0);
    if (!ws) continue;
    seen.add(pid);
    const cpuTotal = Number(p.cpu) || 0;
    const prev = procPrev.get(pid);
    let cpu = 0;
    if (prev && now > prev.at) {
      const dt = (now - prev.at) / 1000;
      cpu = Math.max(0, ((cpuTotal - prev.cpu) / dt) * 100);
      if (!isFinite(cpu)) cpu = 0;
    }
    procPrev.set(pid, { cpu: cpuTotal, at: now });
    if (rootPid) {
      if (groupSet.has(pid) && groupNames.has(name.toLowerCase())) groupWs += ws;
    } else if (pid === nodePid) {
      groupWs += ws;
    }
    list.push({
      pid,
      name,
      ws,
      priv: Math.max(0, Number(p.priv) || 0),
      cpu,
      conn: Math.max(0, Number(p.conn) || 0),
    });
  }

  for (const pid of procPrev.keys()) {
    if (!seen.has(pid)) procPrev.delete(pid);
  }

  list.sort((a, b) => b.ws - a.ws);
  const total = os.totalmem();
  const free = os.freemem();
  const threshold = Math.max(PROC_ALERT_MIN, total * PROC_ALERT_RATIO);
  const alert = list.find((p) => p.ws >= threshold) || null;
  let diskRows = Array.isArray(obj.disks) ? obj.disks : obj.disks ? [obj.disks] : [];
  const disks = diskRows
    .map((d) => ({
      name: String(d.name || '').toUpperCase(),
      read: Math.max(0, Number(d.read) || 0),
      write: Math.max(0, Number(d.write) || 0),
    }))
    .filter((d) => /^[A-Z]:$/.test(d.name));
  procSnapshot = {
    at: now,
    list: list.slice(0, PROC_TOP),
    total: list.length,
    used: total - free,
    threshold,
    alert,
    groupWs,
    disks,
    error: null,
  };
}

function processPayload() {
  return {
    ...procSnapshot,
    list: procSnapshot.list.slice(0, 12),
    alert: procSnapshot.alert
      ? {
          pid: procSnapshot.alert.pid,
          name: procSnapshot.alert.name,
          ws: procSnapshot.alert.ws,
        }
      : null,
    systemTotal: os.totalmem(),
    systemUsed: os.totalmem() - os.freemem(),
  };
}

function startBackgroundJobs() {
  setInterval(checkDriveChanges, 5000);

  setInterval(() => {
    if (!sseClients.size) return;
    if (uiMode === 'mini') return;
    broadcast('status', statusPayload());
  }, 1000);

  setInterval(() => {
    for (const d of drives) refreshCapacity(d);
  }, 20000);

  setInterval(() => recordHistory(false), HISTORY_INTERVAL_MS);
}

async function boot() {
  phase = 'scanning';
  await Promise.all(
    drives.map((d) =>
      scanDrive(d).catch((err) => {
        d.state = 'error';
        pushError(d.root, err);
      })
    )
  );
  phase = 'watching';
  broadcast('status', statusPayload());
  recordHistory(true);
}

(async () => {
  discoverDrives();
  if (!drives.length) {
    console.error('没有找到可扫描的磁盘。');
    process.exit(1);
  }
  loadHistory();
  loadAppMemoryHistory();
  const port = await listenWithFallback();
  writeRuntimeState(port);
  const url = `http://${HOST}:${port}`;
  console.log('');
  console.log('  FileScope 已启动');
  console.log(`  ${url}`);
  console.log(`  磁盘: ${drives.map((d) => d.letter).join('  ')}`);
  console.log(`  数据目录: ${DATA_DIR}`);
  console.log('  关闭此窗口即停止监控。');
  console.log('');

  startBackgroundJobs();
  if (process.argv.includes('--open') && process.env.FILE_SCOPE_NO_OPEN !== '1') openBrowser(url);

  boot().catch((err) => {
    console.error('扫描失败:', err);
  });
})().catch((err) => {
  console.error('启动失败:', err);
  process.exit(1);
});

function shutdown() {
  procStopping = true;
  clearTimeout(procRestartTimer);
  try {
    if (procChild) procChild.kill();
  } catch {}
  clearRuntimeState();
  for (const w of watchers) {
    try {
      w.close();
    } catch {}
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('exit', () => {
  procStopping = true;
  try {
    if (procChild) procChild.kill();
  } catch {}
});
