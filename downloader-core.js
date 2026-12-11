'use strict';

// Core downloader engine: URL/SSRF validation, tool resolution, yt-dlp argument building,
// progress parsing, metadata summarization, download queue, and atomic history storage.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const dns = require('node:dns');
const net = require('node:net');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { spawn, execFile } = require('node:child_process');

const VIDEO_CONTAINERS = new Set(['mkv', 'mp4', 'webm']);
const AUDIO_CONTAINERS = new Set(['mp3', 'm4a', 'opus', 'flac', 'wav']);
const QUALITY_HEIGHTS = new Set(['2160', '1440', '1080', '720', '480', '360', '240', '144']);
const MEDIA_EXT_RE = /\.(mp4|m4v|webm|ogv|mov|mkv|avi|wmv|flv|ts|m2ts|mpg|mpeg|3gp|mp3|m4a|aac|opus|ogg|wav|flac)$/i;
const THUMB_EXT_ORDER = ['.jpg', '.jpeg', '.png', '.webp'];
const SAFE_FORMAT_ID_RE = /^[A-Za-z0-9_+./-]{1,64}$/;
const SAFE_SUBLANG_RE = /^[A-Za-z0-9_.,*-]{1,40}$/;
const MAX_HISTORY_ITEMS = 120;
const MAX_LOG_LINES = 80;

function cleanInputUrl(rawUrl) {
  let text = String(rawUrl || '').trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    text = text.slice(1, -1).trim();
  }
  return text;
}

function isBlockedIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
  return false;
}

function isBlockedRemoteIP(ip) {
  const normalized = String(ip || '').toLowerCase().replace(/%.*$/, '');
  if (!normalized) return true;
  if (net.isIP(normalized) === 4) return isBlockedIPv4(normalized);
  if (net.isIP(normalized) !== 6) return true;
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('::ffff:')) return isBlockedIPv4(normalized.slice(7));
  if (/^fe[89ab][0-9a-f]:/i.test(normalized) || /^fe[89ab][0-9a-f]$/i.test(normalized)) return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(normalized)) return true;
  return false;
}

async function assertSafeDownloadUrl(rawUrl, options = {}) {
  const cleaned = cleanInputUrl(rawUrl);
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error('Enter a valid http:// or https:// video URL.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http:// and https:// URLs are supported.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not supported.');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost')) {
    throw new Error('Local or private network URLs cannot be downloaded.');
  }
  if (net.isIP(host)) {
    if (isBlockedRemoteIP(host)) throw new Error('Local or private network URLs cannot be downloaded.');
    return parsed;
  }
  if (options.skipDns) return parsed;
  const lookup = options.lookup || ((hostname, opts) => dns.promises.lookup(hostname, opts));
  let records;
  try {
    records = await lookup(host, { all: true });
  } catch {
    throw new Error('Could not resolve that website address.');
  }
  if (!Array.isArray(records) || !records.length) {
    throw new Error('Could not resolve that website address.');
  }
  for (const record of records) {
    if (isBlockedRemoteIP(record.address)) {
      throw new Error('Local or private network URLs cannot be downloaded.');
    }
  }
  return parsed;
}

function findCommandOnPath(name, envPath = process.env.PATH || '') {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const dirs = envPath.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, name + suffix);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function resolveTools(config = {}, baseDirectory = __dirname) {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const candidateDirs = [
    config.toolsFolder ? path.resolve(baseDirectory, config.toolsFolder) : null,
    path.resolve(baseDirectory, 'ffmpeg'),
    path.resolve(baseDirectory, '../ffmpeg'),
    path.resolve(baseDirectory, '../../ffmpeg'),
  ].filter(Boolean);

  function resolveOne(name) {
    const envKey = name.toUpperCase().replace(/[^A-Z0-9]/g, '_') + '_PATH';
    if (process.env[envKey] && fs.existsSync(process.env[envKey])) {
      return process.env[envKey];
    }
    for (const dir of candidateDirs) {
      const bin = path.join(dir, name + suffix);
      if (fs.existsSync(bin)) return bin;
      if (suffix && fs.existsSync(path.join(dir, name))) return path.join(dir, name);
    }
    const onPath = findCommandOnPath(name);
    if (onPath) return onPath;
    return name + suffix;
  }

  const ytdlp = resolveOne('yt-dlp');
  const ffmpeg = resolveOne('ffmpeg');
  const ffprobe = resolveOne('ffprobe');

  let jsRuntime = null;
  for (const dir of candidateDirs) {
    const denoBin = path.join(dir, 'deno' + suffix);
    if (fs.existsSync(denoBin)) {
      jsRuntime = `deno:${denoBin}`;
      break;
    }
  }
  if (!jsRuntime) {
    const pathDeno = findCommandOnPath('deno');
    if (pathDeno) jsRuntime = `deno:${pathDeno}`;
  }
  if (!jsRuntime) {
    jsRuntime = process.execPath ? `node:${process.execPath}` : 'node';
  }

  return { ytdlp, ffmpeg, ffprobe, jsRuntime };
}

function sanitizeSubfolder(rawSubfolder) {
  const clean = String(rawSubfolder || '').trim().replace(/\\/g, '/');
  if (!clean) return '';
  const segments = clean.split('/').filter(Boolean);
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || /[<>:"|?*\x00-\x1f]/.test(seg)) {
      throw new Error('Subfolder contains invalid characters.');
    }
  }
  return segments.join(path.sep);
}

function sanitizeFilenameBase(rawName) {
  const clean = String(rawName || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  return clean.replace(/\.+$/, '');
}

function resolveTargetFolder(downloadRoot, subfolder = '') {
  const root = path.resolve(downloadRoot);
  const safeSub = sanitizeSubfolder(subfolder);
  const target = safeSub ? path.resolve(root, safeSub) : root;
  const rel = path.relative(root, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Invalid download subfolder.');
  }
  return target;
}

function normalizeJobOptions(input = {}) {
  const mode = input.mode === 'audio' ? 'audio' : 'video';
  const defaultContainer = mode === 'audio' ? 'mp3' : 'mkv';
  let container = String(input.container || defaultContainer).toLowerCase().trim();
  if (mode === 'audio' && !AUDIO_CONTAINERS.has(container)) container = 'mp3';
  if (mode === 'video' && !VIDEO_CONTAINERS.has(container)) container = 'mkv';

  let quality = String(input.quality || 'best').toLowerCase().trim();
  if (quality !== 'best' && !QUALITY_HEIGHTS.has(quality)) quality = 'best';

  let formatId = '';
  if (typeof input.formatId === 'string' && input.formatId.trim()) {
    const candidate = input.formatId.trim();
    if (!SAFE_FORMAT_ID_RE.test(candidate)) {
      throw new Error('Invalid format selector.');
    }
    formatId = candidate;
  }

  const subtitles = Boolean(input.subtitles);
  const saveThumbnail = input.saveThumbnail !== undefined ? Boolean(input.saveThumbnail) : true;
  const embedThumbnail = Boolean(input.embedThumbnail);
  const playlist = Boolean(input.playlist);
  let playlistItems = '';
  if (playlist && typeof input.playlistItems === 'string' && input.playlistItems.trim()) {
    const items = input.playlistItems.trim();
    if (!/^[0-9,\-: ]{1,60}$/.test(items)) {
      throw new Error('Playlist items must use numbers, commas, or ranges like 1-5.');
    }
    playlistItems = items.replace(/\s+/g, '');
  }

  const subLangs = typeof input.subLangs === 'string' && SAFE_SUBLANG_RE.test(input.subLangs.trim())
    ? input.subLangs.trim()
    : 'en.*,en';

  const subfolder = sanitizeSubfolder(input.subfolder || '');
  const customFilename = sanitizeFilenameBase(input.customFilename || '');

  return {
    mode,
    container,
    quality,
    formatId,
    subtitles,
    subLangs,
    saveThumbnail,
    embedThumbnail,
    playlist,
    playlistItems,
    subfolder,
    customFilename,
  };
}

function buildFormatSelector(job) {
  if (job.formatId) return job.formatId;
  if (job.mode === 'audio') {
    return 'bestaudio/best';
  }
  const height = QUALITY_HEIGHTS.has(job.quality) ? Number(job.quality) : null;
  if (!height) {
    return job.container === 'mp4'
      ? 'bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b'
      : 'bv*+ba/b';
  }
  if (job.container === 'mp4') {
    return `bv*[height<=${height}][ext=mp4]+ba[ext=m4a]/bv*[height<=${height}]+ba/b[height<=${height}]/b`;
  }
  return `bv*[height<=${height}]+ba/b[height<=${height}]/b`;
}

function buildYtDlpArgs(job, targetFolder, tools, thumbFolder = '') {
  const args = [
    '--ignore-config',
    '--newline',
    '--progress',
    '--no-warnings',
  ];

  const hasFfmpeg = Boolean(tools.ffmpeg && fs.existsSync(tools.ffmpeg));
  if (hasFfmpeg) {
    args.push('--ffmpeg-location', tools.ffmpeg);
  }
  if (tools.jsRuntime) {
    args.push('--js-runtimes', tools.jsRuntime);
  }

  if (job.playlist) {
    args.push('--yes-playlist');
    if (job.playlistItems) {
      args.push('--playlist-items', job.playlistItems);
    }
  } else {
    args.push('--no-playlist');
  }

  const formatSelector = buildFormatSelector(job);
  args.push('-f', formatSelector);

  if (job.mode === 'audio') {
    args.push('-x', '--audio-format', job.container, '--audio-quality', '0');
  } else {
    args.push('--merge-output-format', job.container);
  }

  if (job.subtitles && job.mode === 'video') {
    args.push('--write-subs', '--write-auto-subs', '--sub-langs', job.subLangs);
    if (job.container === 'mkv' || job.container === 'mp4') {
      args.push('--embed-subs');
    }
  }

  if (job.saveThumbnail !== false) {
    args.push('--write-thumbnail');
    if (hasFfmpeg) {
      args.push('--convert-thumbnails', 'jpg');
    }
  }

  if (job.embedThumbnail && (job.container === 'mkv' || job.container === 'mp4' || job.container === 'mp3' || job.container === 'm4a')) {
    args.push('--embed-thumbnail');
  }

  args.push('-P', targetFolder);
  if (job.saveThumbnail !== false && thumbFolder && path.resolve(thumbFolder) !== path.resolve(targetFolder)) {
    args.push('-P', `thumbnail:${thumbFolder}`);
  }

  if (job.customFilename && !job.playlist) {
    args.push('-o', `${job.customFilename}.%(ext)s`);
  } else if (job.playlist) {
    args.push('-o', '%(playlist_title,title).80B/%(playlist_index)02d - %(title).140B [%(id)s].%(ext)s');
  } else {
    args.push('-o', '%(title).160B [%(id)s].%(ext)s');
  }

  args.push('--print', 'after_move:YT_DL_FILE:%(filepath)s');
  args.push('--', job.url);
  return args;
}

function parseYtDlpLine(line) {
  const text = String(line || '').trim();
  if (!text) return null;

  if (text.startsWith('YT_DL_FILE:')) {
    return { type: 'final_file', filePath: text.slice('YT_DL_FILE:'.length).trim() };
  }

  const dlMatch = /^\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+~?\s*(\S+)(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?/i.exec(text);
  if (dlMatch) {
    const percent = Math.max(0, Math.min(100, Number(dlMatch[1])));
    const totalSize = dlMatch[2] || '';
    const speed = dlMatch[3] && dlMatch[3] !== 'Unknown' ? dlMatch[3] : '';
    const eta = dlMatch[4] && dlMatch[4] !== 'Unknown' ? dlMatch[4] : '';
    return { type: 'progress', percent, totalSize, speed, eta };
  }

  const doneMatch = /^\[download\]\s+100%\s+of\s+~?\s*(\S+)\s+in\s+(\S+)/i.exec(text);
  if (doneMatch) {
    return { type: 'progress', percent: 100, totalSize: doneMatch[1], speed: '', eta: '00:00' };
  }

  const itemMatch = /^\[download\]\s+Downloading item\s+(\d+)\s+of\s+(\d+)/i.exec(text);
  if (itemMatch) {
    return { type: 'playlist_item', current: Number(itemMatch[1]), total: Number(itemMatch[2]) };
  }

  const alreadyMatch = /^\[download\]\s+(.+?)\s+has already been downloaded/i.exec(text);
  if (alreadyMatch) {
    return { type: 'already_downloaded', filePath: alreadyMatch[1].trim() };
  }

  const destMatch = /^\[download\]\s+Destination:\s+(.+)$/i.exec(text);
  if (destMatch) {
    return { type: 'destination', filePath: destMatch[1].trim() };
  }

  const mergeMatch = /^\[Merger\]\s+Merging formats into\s+"(.+)"$/i.exec(text);
  if (mergeMatch) {
    return { type: 'merging', filePath: mergeMatch[1].trim() };
  }

  const extractMatch = /^\[ExtractAudio\]\s+Destination:\s+(.+)$/i.exec(text);
  if (extractMatch) {
    return { type: 'converting', filePath: extractMatch[1].trim() };
  }

  if (/^\[(?:EmbedThumbnail|EmbedSubtitle|Metadata|ThumbnailsConvertor)\]/i.test(text)) {
    return { type: 'postprocess', message: text };
  }

  if (/^ERROR:/i.test(text)) {
    return { type: 'error', message: text.replace(/^ERROR:\s*/i, '') };
  }

  return null;
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (!total) return '';
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function summarizeMetadata(rawJson) {
  if (!rawJson || typeof rawJson !== 'object') {
    throw new Error('Could not parse video metadata.');
  }
  const isPlaylist = rawJson._type === 'playlist' && Array.isArray(rawJson.entries);
  if (isPlaylist) {
    const entries = rawJson.entries
      .filter(Boolean)
      .slice(0, 100)
      .map((entry, idx) => ({
        index: entry.playlist_index || idx + 1,
        id: entry.id || '',
        title: entry.title || `Item ${idx + 1}`,
        duration: Number(entry.duration) || 0,
        durationString: entry.duration_string || formatDuration(entry.duration),
        url: entry.webpage_url || entry.url || '',
        thumbnail: entry.thumbnail || (Array.isArray(entry.thumbnails) && entry.thumbnails.at(-1)?.url) || '',
      }));

    return {
      isPlaylist: true,
      id: rawJson.id || '',
      title: rawJson.title || 'Playlist',
      uploader: rawJson.uploader || rawJson.channel || '',
      extractor: rawJson.extractor_key || rawJson.extractor || '',
      webpageUrl: rawJson.webpage_url || '',
      thumbnail: entries[0]?.thumbnail || '',
      entryCount: rawJson.playlist_count || rawJson.entries.length,
      entries,
      qualities: [
        { height: 2160, label: '2160p (4K)' },
        { height: 1440, label: '1440p (2K)' },
        { height: 1080, label: '1080p (Full HD)' },
        { height: 720, label: '720p (HD)' },
        { height: 480, label: '480p' },
        { height: 360, label: '360p' },
      ],
      subtitles: [],
    };
  }

  const formats = Array.isArray(rawJson.formats) ? rawJson.formats : [];
  let bestAudioBytes = 0;
  let bestAudioAbr = 0;
  for (const fmt of formats) {
    if (fmt && fmt.vcodec === 'none' && fmt.acodec && fmt.acodec !== 'none') {
      const size = Number(fmt.filesize || fmt.filesize_approx || 0);
      const abr = Number(fmt.abr || fmt.tbr || 0);
      if (abr >= bestAudioAbr) {
        bestAudioAbr = abr;
        if (size > bestAudioBytes) bestAudioBytes = size;
      }
    }
  }

  const heightMap = new Map();
  for (const fmt of formats) {
    if (!fmt || !fmt.height || fmt.vcodec === 'none') continue;
    const h = Number(fmt.height);
    if (!Number.isFinite(h) || h < 144) continue;
    const size = Number(fmt.filesize || fmt.filesize_approx || 0);
    const hasAudio = fmt.acodec && fmt.acodec !== 'none';
    const estTotal = size > 0 ? (hasAudio ? size : size + bestAudioBytes) : 0;
    const prev = heightMap.get(h);
    const fps = Number(fmt.fps || 0);
    const tbr = Number(fmt.tbr || 0);
    if (!prev || tbr > prev.tbr || estTotal > prev.estimatedBytes) {
      heightMap.set(h, {
        height: h,
        label: h >= 2160 ? `${h}p (4K)` : h >= 1440 ? `${h}p (2K)` : h === 1080 ? '1080p (Full HD)' : h === 720 ? '720p (HD)' : `${h}p`,
        fps: fps ? Math.round(fps) : null,
        vcodec: (fmt.vcodec || '').split('.')[0],
        ext: fmt.ext || '',
        estimatedBytes: estTotal,
        tbr,
        formatId: !hasAudio && fmt.format_id ? `${fmt.format_id}+ba/b[height<=${h}]` : (fmt.format_id || ''),
      });
    }
  }

  const qualities = [...heightMap.values()].sort((a, b) => b.height - a.height);
  const subKeys = new Set([
    ...Object.keys(rawJson.subtitles || {}),
    ...Object.keys(rawJson.automatic_captions || {}),
  ].filter(k => k && k !== 'live_chat'));

  return {
    isPlaylist: false,
    id: rawJson.id || '',
    title: rawJson.title || 'Untitled video',
    uploader: rawJson.uploader || rawJson.channel || '',
    duration: Number(rawJson.duration) || 0,
    durationString: rawJson.duration_string || formatDuration(rawJson.duration),
    thumbnail: rawJson.thumbnail || (Array.isArray(rawJson.thumbnails) && rawJson.thumbnails.at(-1)?.url) || '',
    webpageUrl: rawJson.webpage_url || '',
    extractor: rawJson.extractor_key || rawJson.extractor || '',
    viewCount: Number(rawJson.view_count) || 0,
    qualities,
    hasAudio: bestAudioAbr > 0 || formats.some(f => f && f.acodec && f.acodec !== 'none'),
    bestAudioSize: bestAudioBytes,
    subtitles: [...subKeys].slice(0, 25),
  };
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {
      try { child.kill('SIGKILL'); } catch {}
    });
    return;
  }
  try {
    child.kill('SIGTERM');
    setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
    }, 1500).unref();
  } catch {}
}

function createDownloadManager(options = {}) {
  const emitter = new EventEmitter();
  const baseDirectory = options.baseDirectory || __dirname;
  const historyFile = options.historyFile || path.join(baseDirectory, 'download-history.json');
  const getConfig = options.getConfig || (() => ({}));
  const now = options.now || Date.now;
  const jobs = new Map();
  const children = new Map();
  let writeChain = Promise.resolve();
  let draining = false;

  function loadHistorySync() {
    try {
      if (!fs.existsSync(historyFile)) return;
      const parsed = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
      const list = Array.isArray(parsed?.jobs) ? parsed.jobs : [];
      for (const item of list.slice(0, MAX_HISTORY_ITEMS)) {
        if (!item || !item.id || !item.url) continue;
        const normalizedStatus = ['queued', 'fetching', 'downloading', 'merging', 'converting'].includes(item.status)
          ? 'cancelled'
          : item.status;
        jobs.set(item.id, {
          ...item,
          status: normalizedStatus,
          error: normalizedStatus === 'cancelled' && !item.error ? 'Interrupted when server stopped.' : (item.error || ''),
          speed: '',
          eta: '',
          logs: Array.isArray(item.logs) ? item.logs.slice(-MAX_LOG_LINES) : [],
        });
      }
    } catch {
      // Ignore corrupt history file and start fresh.
    }
  }

  function snapshotJobs() {
    return [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  function persistHistory() {
    const serializable = snapshotJobs().slice(0, MAX_HISTORY_ITEMS).map(job => ({
      id: job.id,
      url: job.url,
      title: job.title,
      thumbnail: job.thumbnail,
      uploader: job.uploader,
      durationString: job.durationString,
      mode: job.mode,
      container: job.container,
      quality: job.quality,
      formatId: job.formatId,
      subtitles: job.subtitles,
      subLangs: job.subLangs,
      saveThumbnail: job.saveThumbnail !== false,
      embedThumbnail: job.embedThumbnail,
      playlist: job.playlist,
      playlistItems: job.playlistItems,
      subfolder: job.subfolder,
      customFilename: job.customFilename,
      status: job.status,
      phase: job.phase,
      percent: job.percent,
      totalSize: job.totalSize,
      outputFile: job.outputFile,
      relativePath: job.relativePath,
      error: job.error,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
      logs: job.logs.slice(-25),
    }));

    writeChain = writeChain.then(async () => {
      const dir = path.dirname(historyFile);
      await fsp.mkdir(dir, { recursive: true });
      const temp = `${historyFile}.${process.pid}.${Date.now()}.tmp`;
      await fsp.writeFile(temp, JSON.stringify({ version: 1, jobs: serializable }, null, 2), 'utf8');
      await fsp.rename(temp, historyFile);
    }).catch(() => {});
  }

  function emitJob(job, eventType = 'job') {
    emitter.emit(eventType, { job: serializeJob(job) });
  }

  function serializeJob(job) {
    return {
      id: job.id,
      url: job.url,
      title: job.title,
      thumbnail: job.thumbnail,
      uploader: job.uploader,
      durationString: job.durationString,
      mode: job.mode,
      container: job.container,
      quality: job.quality,
      formatId: job.formatId,
      subtitles: job.subtitles,
      saveThumbnail: job.saveThumbnail !== false,
      embedThumbnail: job.embedThumbnail,
      playlist: job.playlist,
      playlistItems: job.playlistItems,
      subfolder: job.subfolder,
      customFilename: job.customFilename,
      status: job.status,
      phase: job.phase,
      percent: job.percent,
      totalSize: job.totalSize,
      speed: job.speed,
      eta: job.eta,
      playlistProgress: job.playlistProgress || '',
      outputFile: job.outputFile,
      relativePath: job.relativePath,
      error: job.error,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
      logs: job.logs,
    };
  }

  function appendLog(job, line) {
    const clean = String(line || '').replace(/[\r\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
    if (!clean) return;
    job.logs.push(clean);
    if (job.logs.length > MAX_LOG_LINES) job.logs.splice(0, job.logs.length - MAX_LOG_LINES);
  }

  function getDownloadRoot() {
    const cfg = getConfig();
    return path.resolve(baseDirectory, cfg.downloadFolder || './Videos');
  }

  function getThumbnailRoot() {
    const cfg = getConfig();
    if (cfg.thumbnailFolder && typeof cfg.thumbnailFolder === 'string') {
      return path.resolve(baseDirectory, cfg.thumbnailFolder);
    }
    return getDownloadRoot();
  }

  async function inspect(rawUrl, opts = {}) {
    const parsed = await assertSafeDownloadUrl(rawUrl, options);
    const cfg = getConfig();
    const tools = resolveTools(cfg, baseDirectory);
    const allowPlaylist = Boolean(opts.playlist);

    const args = [
      '--ignore-config',
      '--dump-single-json',
      '--no-warnings',
      '--skip-download',
      allowPlaylist ? '--flat-playlist' : '--no-playlist',
    ];
    if (tools.jsRuntime) args.push('--js-runtimes', tools.jsRuntime);
    args.push('--', parsed.toString());

    return new Promise((resolve, reject) => {
      execFile(tools.ytdlp, args, {
        timeout: 45000,
        maxBuffer: 24 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      }, (error, stdout, stderr) => {
        if (error) {
          const errMsg = String(stderr || error.message || 'Inspection failed.').trim().split('\n').pop();
          return reject(new Error(errMsg || 'Could not inspect video URL.'));
        }
        try {
          const jsonData = JSON.parse(stdout);
          return resolve(summarizeMetadata(jsonData));
        } catch {
          return reject(new Error('yt-dlp returned invalid metadata JSON.'));
        }
      });
    });
  }

  async function enqueue(input = {}) {
    const parsed = await assertSafeDownloadUrl(input.url, options);
    const normalized = normalizeJobOptions(input);
    const root = getDownloadRoot();
    resolveTargetFolder(root, normalized.subfolder);

    const id = crypto.randomBytes(6).toString('hex');
    const job = {
      id,
      url: parsed.toString(),
      title: String(input.title || '').trim() || parsed.hostname + parsed.pathname.slice(0, 48),
      thumbnail: typeof input.thumbnail === 'string' && /^https?:\/\//i.test(input.thumbnail) ? input.thumbnail : '',
      uploader: String(input.uploader || '').trim(),
      durationString: String(input.durationString || '').trim(),
      ...normalized,
      status: 'queued',
      phase: 'Queued',
      percent: 0,
      totalSize: '',
      speed: '',
      eta: '',
      playlistProgress: '',
      outputFile: '',
      relativePath: '',
      error: '',
      createdAt: now(),
      completedAt: 0,
      logs: [],
    };
    jobs.set(id, job);
    while (jobs.size > MAX_HISTORY_ITEMS) {
      const oldest = snapshotJobs().find(item => !['queued', 'fetching', 'downloading', 'merging', 'converting'].includes(item.status));
      if (!oldest) break;
      jobs.delete(oldest.id);
    }
    persistHistory();
    emitJob(job);
    scheduleQueue();
    return serializeJob(job);
  }

  function activeCount() {
    let count = 0;
    for (const job of jobs.values()) {
      if (['fetching', 'downloading', 'merging', 'converting'].includes(job.status)) count++;
    }
    return count;
  }

  function scheduleQueue() {
    if (draining) return;
    draining = true;
    try {
      const cfg = getConfig();
      const maxConcurrent = Math.max(1, Math.min(4, Number(cfg.maxConcurrentDownloads) || 2));
      const queued = [...jobs.values()]
        .filter(j => j.status === 'queued')
        .sort((a, b) => a.createdAt - b.createdAt);

      while (activeCount() < maxConcurrent && queued.length) {
        const next = queued.shift();
        startJob(next);
      }
    } finally {
      draining = false;
    }
  }

  async function startJob(job) {
    const cfg = getConfig();
    const tools = resolveTools(cfg, baseDirectory);
    const root = getDownloadRoot();
    const thumbRoot = getThumbnailRoot();
    let targetDir;
    let thumbDir;
    try {
      targetDir = resolveTargetFolder(root, job.subfolder);
      await fsp.mkdir(targetDir, { recursive: true });
      thumbDir = resolveTargetFolder(thumbRoot, job.subfolder);
      if (job.saveThumbnail !== false) {
        await fsp.mkdir(thumbDir, { recursive: true });
      }
    } catch (error) {
      job.status = 'failed';
      job.phase = 'Failed';
      job.error = error.message;
      persistHistory();
      emitJob(job);
      scheduleQueue();
      return;
    }

    job.status = 'fetching';
    job.phase = 'Starting yt-dlp…';
    job.error = '';
    job.speed = '';
    job.eta = '';
    appendLog(job, `Starting download into ${targetDir}`);
    emitJob(job);

    const args = buildYtDlpArgs(job, targetDir, tools, thumbDir);
    const child = spawn(tools.ytdlp, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    });
    children.set(job.id, child);

    let lastLineError = '';
    let lastEmit = 0;
    let lineBuffer = '';

    function handleLine(line) {
      const trimmed = String(line || '').trim();
      if (!trimmed) return;
      if (!trimmed.startsWith('YT_DL_FILE:')) {
        appendLog(job, trimmed);
      }
      const parsed = parseYtDlpLine(trimmed);
      if (!parsed) return;

      if (parsed.type === 'progress') {
        job.status = 'downloading';
        job.phase = job.playlistProgress ? `Downloading (${job.playlistProgress})` : 'Downloading';
        job.percent = parsed.percent;
        if (parsed.totalSize) job.totalSize = parsed.totalSize;
        job.speed = parsed.speed;
        job.eta = parsed.eta;
      } else if (parsed.type === 'playlist_item') {
        job.playlistProgress = `${parsed.current}/${parsed.total}`;
        job.phase = `Item ${parsed.current} of ${parsed.total}`;
      } else if (parsed.type === 'destination') {
        job.status = 'downloading';
        job.phase = 'Downloading stream';
        job.outputFile = parsed.filePath;
        const baseTitle = path.basename(parsed.filePath, path.extname(parsed.filePath));
        if (baseTitle && (job.title.startsWith('http') || job.title.includes('/'))) {
          job.title = baseTitle;
        }
      } else if (parsed.type === 'merging') {
        job.status = 'merging';
        job.phase = `Merging ${job.container.toUpperCase()}…`;
        job.percent = 99;
        job.speed = '';
        job.eta = '';
        job.outputFile = parsed.filePath;
      } else if (parsed.type === 'converting') {
        job.status = 'converting';
        job.phase = `Extracting ${job.container.toUpperCase()}…`;
        job.percent = 99;
        job.speed = '';
        job.eta = '';
        job.outputFile = parsed.filePath;
      } else if (parsed.type === 'postprocess') {
        job.phase = 'Post-processing…';
      } else if (parsed.type === 'already_downloaded') {
        job.outputFile = parsed.filePath;
        job.percent = 100;
        job.phase = 'Already downloaded';
      } else if (parsed.type === 'final_file') {
        job.outputFile = parsed.filePath;
        const rel = path.relative(root, parsed.filePath);
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
          job.relativePath = rel.split(path.sep).join('/');
        }
        const baseName = path.basename(parsed.filePath, path.extname(parsed.filePath));
        if (baseName) job.title = baseName;
      } else if (parsed.type === 'error') {
        lastLineError = parsed.message;
      }

      const currentMs = now();
      if (parsed.type !== 'progress' || currentMs - lastEmit >= 200) {
        lastEmit = currentMs;
        emitJob(job);
      }
    }

    function consumeChunk(chunk) {
      lineBuffer += chunk.toString('utf8');
      const lines = lineBuffer.split(/\r?\n|\r/);
      lineBuffer = lines.pop() || '';
      for (const line of lines) handleLine(line);
    }

    child.stdout.on('data', consumeChunk);
    child.stderr.on('data', consumeChunk);

    child.on('error', err => {
      children.delete(job.id);
      job.status = 'failed';
      job.phase = 'Failed';
      job.error = err.code === 'ENOENT'
        ? `yt-dlp not found (${tools.ytdlp}). Check toolsFolder in config.json.`
        : err.message;
      job.speed = '';
      job.eta = '';
      persistHistory();
      emitJob(job);
      scheduleQueue();
    });

    child.on('close', code => {
      if (lineBuffer.trim()) handleLine(lineBuffer);
      children.delete(job.id);

      if (job.status === 'cancelled') {
        job.phase = 'Cancelled';
        job.speed = '';
        job.eta = '';
        persistHistory();
        emitJob(job);
        scheduleQueue();
        return;
      }

      if (code === 0) {
        job.status = 'completed';
        job.phase = 'Completed';
        job.percent = 100;
        job.speed = '';
        job.eta = '';
        job.completedAt = now();
        if (job.outputFile && !job.relativePath) {
          const rel = path.relative(root, job.outputFile);
          if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
            job.relativePath = rel.split(path.sep).join('/');
          }
        }
        appendLog(job, `Completed: ${job.outputFile || targetDir}`);
      } else {
        job.status = 'failed';
        job.phase = 'Failed';
        job.speed = '';
        job.eta = '';
        job.error = lastLineError || `yt-dlp exited with code ${code}.`;
      }
      persistHistory();
      emitJob(job);
      scheduleQueue();
    });
  }

  function cancelJob(id) {
    const job = jobs.get(id);
    if (!job) return null;
    if (job.status === 'queued') {
      job.status = 'cancelled';
      job.phase = 'Cancelled';
      job.error = 'Cancelled by user.';
      persistHistory();
      emitJob(job);
      return serializeJob(job);
    }
    if (['fetching', 'downloading', 'merging', 'converting'].includes(job.status)) {
      job.status = 'cancelled';
      job.phase = 'Cancelling…';
      job.error = 'Cancelled by user.';
      appendLog(job, 'Download cancelled by user.');
      const child = children.get(id);
      if (child) killProcessTree(child);
      persistHistory();
      emitJob(job);
      return serializeJob(job);
    }
    return serializeJob(job);
  }

  function retryJob(id) {
    const oldJob = jobs.get(id);
    if (!oldJob) return null;
    if (['queued', 'fetching', 'downloading', 'merging', 'converting'].includes(oldJob.status)) {
      return serializeJob(oldJob);
    }
    oldJob.status = 'queued';
    oldJob.phase = 'Queued';
    oldJob.percent = 0;
    oldJob.speed = '';
    oldJob.eta = '';
    oldJob.error = '';
    oldJob.completedAt = 0;
    appendLog(oldJob, 'Retrying download…');
    persistHistory();
    emitJob(oldJob);
    scheduleQueue();
    return serializeJob(oldJob);
  }

  function removeJob(id) {
    const job = jobs.get(id);
    if (!job) return false;
    if (['fetching', 'downloading', 'merging', 'converting'].includes(job.status)) {
      cancelJob(id);
    }
    jobs.delete(id);
    persistHistory();
    emitter.emit('removed', { id });
    return true;
  }

  function clearFinished() {
    let removed = 0;
    for (const [id, job] of jobs.entries()) {
      if (['completed', 'failed', 'cancelled'].includes(job.status)) {
        jobs.delete(id);
        removed++;
      }
    }
    if (removed > 0) {
      persistHistory();
      emitter.emit('cleared', { removed });
    }
    return removed;
  }

  async function listDownloadedFiles(limit = 60) {
    const root = getDownloadRoot();
    const thumbRoot = getThumbnailRoot();
    const files = [];
    const thumbsByStem = new Map();

    function relativeStemKey(baseRoot, fullPath) {
      const rel = path.relative(baseRoot, fullPath);
      const parsed = path.parse(rel);
      return path.join(parsed.dir, parsed.name).split(path.sep).join('/').toLowerCase();
    }

    async function walkThumbs(dir, depth) {
      if (depth > 3) return;
      let entries;
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); }
      catch { return; }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walkThumbs(full, depth + 1);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          const thumbRank = THUMB_EXT_ORDER.indexOf(ext);
          if (thumbRank !== -1) {
            const stemKey = relativeStemKey(thumbRoot, full);
            const prev = thumbsByStem.get(stemKey);
            if (!prev || thumbRank < prev.rank) {
              const rel = path.relative(thumbRoot, full).split(path.sep).join('/');
              thumbsByStem.set(stemKey, { rank: thumbRank, relativePath: rel, fromThumbRoot: true });
            }
          }
        }
      }
    }

    async function walk(dir, depth) {
      if (depth > 3) return;
      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full, depth + 1);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          const thumbRank = THUMB_EXT_ORDER.indexOf(ext);
          if (thumbRank !== -1) {
            const stemKey = relativeStemKey(root, full);
            const prev = thumbsByStem.get(stemKey);
            if (!prev || (!prev.fromThumbRoot && thumbRank < prev.rank)) {
              const rel = path.relative(root, full).split(path.sep).join('/');
              thumbsByStem.set(stemKey, { rank: thumbRank, relativePath: rel, fromThumbRoot: false });
            }
            continue;
          }
          if (MEDIA_EXT_RE.test(entry.name)) {
            try {
              const stat = await fsp.stat(full);
              const rel = path.relative(root, full).split(path.sep).join('/');
              files.push({
                name: entry.name,
                relativePath: rel,
                size: stat.size,
                mtimeMs: stat.mtimeMs,
                ext: ext.slice(1),
                _stemKey: relativeStemKey(root, full),
              });
            } catch {}
          }
        }
      }
    }
    if (thumbRoot !== root) {
      await walkThumbs(thumbRoot, 0);
    }
    await walk(root, 0);
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return files.slice(0, limit).map(({ _stemKey, ...item }) => {
      const thumb = thumbsByStem.get(_stemKey);
      return thumb ? { ...item, thumbnailPath: thumb.relativePath } : item;
    });
  }

  function resolveInside(baseDir, relativePath) {
    const cleaned = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleaned || cleaned.includes('\0')) return null;
    const candidate = path.resolve(baseDir, cleaned);
    const rel = path.relative(baseDir, candidate);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return candidate;
  }

  function resolveDownloadFile(relativePath) {
    return resolveInside(getDownloadRoot(), relativePath);
  }

  function resolveThumbnailFile(relativePath) {
    const thumbCandidate = resolveInside(getThumbnailRoot(), relativePath);
    if (thumbCandidate && fs.existsSync(thumbCandidate)) return thumbCandidate;
    return resolveInside(getDownloadRoot(), relativePath);
  }

  function closeAll() {
    for (const child of children.values()) {
      killProcessTree(child);
    }
    children.clear();
  }

  loadHistorySync();

  return {
    emitter,
    inspect,
    enqueue,
    cancelJob,
    retryJob,
    removeJob,
    clearFinished,
    listJobs: () => snapshotJobs().map(serializeJob),
    getJob: id => (jobs.has(id) ? serializeJob(jobs.get(id)) : null),
    listDownloadedFiles,
    resolveDownloadFile,
    resolveThumbnailFile,
    getDownloadRoot,
    getThumbnailRoot,
    closeAll,
  };
}

module.exports = {
  cleanInputUrl,
  isBlockedIPv4,
  isBlockedRemoteIP,
  assertSafeDownloadUrl,
  resolveTools,
  sanitizeSubfolder,
  sanitizeFilenameBase,
  resolveTargetFolder,
  normalizeJobOptions,
  buildFormatSelector,
  buildYtDlpArgs,
  parseYtDlpLine,
  formatDuration,
  summarizeMetadata,
  createDownloadManager,
  MEDIA_EXT_RE,
};
