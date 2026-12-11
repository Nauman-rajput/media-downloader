'use strict';

// YouTube Downloader — Standalone Web UI & queue server for yt-dlp + FFmpeg (Node 22+, built-in modules only).
const http = require('node:http');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const {
  resolveTools,
  createDownloadManager,
} = require('./downloader-core');

const SESSION_MS = 12 * 60 * 60 * 1000;
const LOCKOUT_MS = 5 * 60 * 1000;
const COOKIE = 'downloader_session';
const VIRTUAL_IFACE_RE = /vethernet|virtualbox|vbox|vmware|docker|br-|virbr|wsl|hyper-v|hamachi|zerotier|tailscale|tun|tap|utun|loopback/i;

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.opus': 'audio/opus',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
};

function privateIPv4(address) {
  if (net.isIP(address) !== 4) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function getLanAddresses(interfaces = os.networkInterfaces()) {
  const list = [];
  for (const [name, addresses] of Object.entries(interfaces || {})) {
    for (const item of addresses || []) {
      if (!item.internal && item.family === 'IPv4' && privateIPv4(item.address)) {
        list.push({ name, address: item.address, virtual: VIRTUAL_IFACE_RE.test(name) });
      }
    }
  }
  return list.sort((a, b) => Number(a.virtual) - Number(b.virtual));
}

function normalizeIP(address = '') {
  return address.startsWith('::ffff:') ? address.slice(7) : address;
}

function loopback(address) {
  return address === '127.0.0.1' || address === '::1';
}

function parseHost(value) {
  const match = /^(localhost|\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?$/.exec(value || '');
  if (!match || (match[2] && (Number(match[2]) < 1 || Number(match[2]) > 65535))) return null;
  const name = match[1];
  if (name !== 'localhost' && net.isIP(name) !== 4) return null;
  return { name, local: name === 'localhost' || name === '127.0.0.1' };
}

function validateConfig(input = {}) {
  const config = {
    downloadFolder: './Videos',
    thumbnailFolder: '',
    toolsFolder: './ffmpeg',
    port: 8020,
    logRequests: true,
    lanAccess: false,
    lanPin: '',
    maxConcurrentDownloads: 2,
    defaultContainer: 'mkv',
    defaultQuality: 'best',
    ...input,
  };
  if (!config.downloadFolder || typeof config.downloadFolder !== 'string') {
    throw new Error('downloadFolder must be a folder path.');
  }
  if (typeof config.lanAccess !== 'boolean') {
    throw new Error('lanAccess must be true or false.');
  }
  if (config.lanAccess && (typeof config.lanPin !== 'string' || !/^\d{4,}$/.test(config.lanPin))) {
    throw new Error('LAN refused: lanPin must be a string containing at least 4 digits. Set lanAccess=false or configure a PIN.');
  }
  if (!Number.isInteger(config.maxConcurrentDownloads) || config.maxConcurrentDownloads < 1) {
    throw new Error('maxConcurrentDownloads must be an integer of at least 1.');
  }
  config.maxConcurrentDownloads = Math.min(4, config.maxConcurrentDownloads);
  if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535) {
    throw new Error('Invalid port.');
  }
  return config;
}

function pinPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#0b1018">
<title>Unlock Downloader</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100svh;display:grid;place-items:center;background:#0b1018;color:#f1f4f9;font:16px system-ui;padding:24px}
main{width:min(100%,400px);background:#192334;border:1px solid #3b475b;border-radius:24px;padding:32px}b{display:inline-grid;place-items:center;background:#edb877;color:#17130e;width:48px;height:48px;border-radius:12px;font:32px Georgia}
h1{font:26px Georgia}p{color:#b9c3d4;line-height:1.6}label{display:block;margin:24px 0 8px}input,button{width:100%;height:48px;border-radius:12px;font:inherit}input{border:1px solid #64748b;background:#0b1018;color:#fff;padding:12px}button{border:0;background:#edb877;color:#17130e;font-weight:650;margin-top:16px;cursor:pointer}input:focus-visible,button:focus-visible{outline:3px solid #edb877;outline-offset:4px}#message{min-height:48px;font-size:14px;color:#ffcbad}.note{font-size:13px}
</style></head><body><main><b aria-hidden="true">D</b><h1>YouTube Downloader</h1><p>Enter the PIN configured on your computer to access the downloader.</p><form id="unlock"><label for="pin">Access PIN</label><input id="pin" type="password" inputmode="numeric" pattern="[0-9]{4,}" minlength="4" autocomplete="off" required autofocus><button>Unlock Downloader</button></form><p id="message" role="status"></p><p class="note">Trusted home Wi-Fi only. This connection uses plain HTTP.</p></main><script>
document.getElementById('unlock').addEventListener('submit',async event=>{event.preventDefault();const button=event.currentTarget.querySelector('button'),message=document.getElementById('message');button.disabled=true;try{const response=await fetch('/auth',{method:'GET',headers:{'X-DOWNLOADER-PIN':document.getElementById('pin').value},cache:'no-store'});const result=await response.json();if(response.ok){location.replace('/');return;}message.textContent=result.error||'Could not unlock.';}catch{message.textContent='Cannot reach the computer. Check your Wi-Fi and try again.';}finally{document.getElementById('pin').value='';button.disabled=false;}});
</script></body></html>`;
}

async function checkBinary(binPath, args = ['--version']) {
  return new Promise(resolve => {
    execFile(binPath, args, { timeout: 6000, windowsHide: true }, (error, stdout) => {
      if (error) return resolve({ available: false, path: binPath, version: '' });
      const firstLine = String(stdout || '').trim().split(/\r?\n/)[0] || '';
      resolve({ available: true, path: binPath, version: firstLine });
    });
  });
}

function createDownloaderServer(input = {}, options = {}) {
  const config = validateConfig(input);
  const now = options.now || Date.now;
  const baseDirectory = options.baseDirectory || __dirname;
  const publicRoot = path.join(baseDirectory, 'public');
  const configFile = options.configFile || path.join(baseDirectory, 'config.json');
  const sessions = new Map();
  const attempts = new Map();
  const sseClients = new Set();
  let actualPort = config.port;
  let toolCache = null;

  const manager = options.manager || createDownloadManager({
    baseDirectory,
    historyFile: options.historyFile,
    getConfig: () => config,
    now,
    skipDns: options.skipDns,
    lookup: options.lookup,
  });

  function log(level, message) {
    const clean = String(message).replace(/[\r\n\x00-\x1f\x7f]/g, ' ').slice(0, 1600);
    const time = new Date(now()).toLocaleTimeString('en-GB', { hour12: false });
    (options.log || console.log)(`[${time}] [${level}] ${clean}`);
  }

  function json(res, status, value, extra = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
    res.end(JSON.stringify(value));
  }

  function securityHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  }

  function pruneAuthentication() {
    for (const [token, session] of sessions) if (session.expires <= now()) sessions.delete(token);
    for (const [ip, state] of attempts) if (state.until <= now()) attempts.delete(ip);
  }

  function authenticated(req, ip) {
    const match = new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})(?:;|$)`).exec(req.headers.cookie || '');
    if (!match) return false;
    const session = sessions.get(match[1]);
    return !!session && session.ip === ip && session.expires > now();
  }

  function unlock(req, res, ip) {
    const state = attempts.get(ip);
    if (state && state.locked && state.until > now()) {
      const seconds = Math.ceil((state.until - now()) / 1000);
      return json(res, 429, { error: `Too many attempts. Try again in ${seconds} seconds.` }, { 'Retry-After': String(seconds) });
    }
    const supplied = String(req.headers['x-downloader-pin'] || '');
    const digest = value => crypto.createHash('sha256').update(value).digest();
    const valid = crypto.timingSafeEqual(digest(supplied), digest(config.lanPin));
    if (!valid) {
      const count = (state?.count || 0) + 1;
      const locked = count >= 5;
      attempts.set(ip, { count, locked, until: now() + LOCKOUT_MS });
      return json(res, locked ? 429 : 401, { error: locked ? 'Too many attempts. Wait 5 minutes.' : 'Incorrect PIN. Try again.' }, locked ? { 'Retry-After': '300' } : {});
    }
    attempts.delete(ip);
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, { ip, expires: now() + SESSION_MS });
    return json(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200` });
  }

  async function readJsonBody(req, maxBytes = 64 * 1024) {
    let raw = '';
    for await (const chunk of req) {
      raw += chunk.toString('utf8');
      if (Buffer.byteLength(raw) > maxBytes) {
        const err = new Error('Request payload too large.');
        err.statusCode = 413;
        throw err;
      }
    }
    try {
      return raw ? JSON.parse(raw) : {};
    } catch {
      const err = new Error('Invalid JSON body.');
      err.statusCode = 400;
      throw err;
    }
  }

  async function sendAsset(req, res, file, type) {
    const stat = await fsp.stat(file);
    const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
    if (['GET', 'HEAD'].includes(req.method) && req.headers['if-none-match'] === etag) {
      res.writeHead(304, { 'Cache-Control': 'no-cache', 'ETag': etag, 'Last-Modified': stat.mtime.toUTCString() });
      return res.end();
    }
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
      'ETag': etag,
      'Last-Modified': stat.mtime.toUTCString(),
    });
    if (req.method === 'HEAD' || stat.size === 0) return res.end();
    const stream = fs.createReadStream(file);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  async function streamDownloadFile(req, res, filePath, asAttachment = false) {
    let stat;
    try {
      stat = await fsp.stat(filePath);
    } catch {
      return json(res, 404, { error: 'File not found.' });
    }
    if (!stat.isFile()) return json(res, 404, { error: 'Not a file.' });

    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_MAP[ext] || 'application/octet-stream';
    const fileName = path.basename(filePath);
    const encodedName = encodeURIComponent(fileName);
    const disposition = asAttachment
      ? `attachment; filename*=UTF-8''${encodedName}`
      : `inline; filename*=UTF-8''${encodedName}`;

    const range = req.headers.range;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
      if (!match) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        return res.end();
      }
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(stat.size - 1, Number(match[2])) : stat.size - 1;
      if (start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        return res.end();
      }
      res.writeHead(206, {
        'Content-Type': mime,
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Disposition': disposition,
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') return res.end();
      const stream = fs.createReadStream(filePath, { start, end });
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      return stream.pipe(res);
    }

    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
      'Content-Disposition': disposition,
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD' || stat.size === 0) return res.end();
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  async function getToolStatus(forceRefresh = false) {
    if (toolCache && !forceRefresh && now() - toolCache.checkedAt < 60000) {
      return toolCache;
    }
    const tools = resolveTools(config, baseDirectory);
    const [ytdlp, ffmpeg, ffprobe] = await Promise.all([
      checkBinary(tools.ytdlp, ['--version']),
      checkBinary(tools.ffmpeg, ['-version']),
      checkBinary(tools.ffprobe, ['-version']),
    ]);
    toolCache = {
      checkedAt: now(),
      ytdlp,
      ffmpeg,
      ffprobe,
      jsRuntime: tools.jsRuntime,
    };
    return toolCache;
  }

  function broadcastSse(eventName, payload) {
    if (!sseClients.size) return;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      if (!res.writableEnded) {
        res.write(frame);
      } else {
        sseClients.delete(res);
      }
    }
  }

  manager.emitter.on('job', data => broadcastSse('job', data));
  manager.emitter.on('removed', data => broadcastSse('removed', data));
  manager.emitter.on('cleared', data => broadcastSse('cleared', data));

  const heartbeat = setInterval(() => {
    if (!sseClients.size) return;
    for (const res of sseClients) {
      if (!res.writableEnded) res.write(': ping\n\n');
    }
  }, 15000);
  heartbeat.unref();

  const handler = async (req, res) => {
    securityHeaders(res);
    pruneAuthentication();

    const parsedHost = parseHost(req.headers.host);
    if (!parsedHost) return json(res, 400, { error: 'Invalid Host header.' });

    const remoteIp = normalizeIP(req.socket?.remoteAddress || '');
    const isLocalClient = loopback(remoteIp) && parsedHost.local;

    if (!isLocalClient) {
      if (!config.lanAccess) {
        return json(res, 403, { error: 'LAN access is disabled on this server.' });
      }
      const reqPath = (req.url || '/').split('?')[0];
      if (reqPath === '/auth') return unlock(req, res, remoteIp);
      if (!authenticated(req, remoteIp)) {
        if (reqPath.startsWith('/api/')) return json(res, 401, { error: 'PIN required.' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(pinPage());
      }
    }

    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;

    if (config.logRequests && pathname !== '/api/events') {
      log('HTTP', `${req.method} ${pathname}`);
    }

    try {
      // Static UI assets
      if ((req.method === 'GET' || req.method === 'HEAD') && !pathname.startsWith('/api/')) {
        const target = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const resolved = path.resolve(publicRoot, target);
        const rel = path.relative(publicRoot, resolved);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          return json(res, 403, { error: 'Forbidden.' });
        }
        try {
          const stat = await fsp.stat(resolved);
          if (stat.isFile()) {
            const ext = path.extname(resolved).toLowerCase();
            return await sendAsset(req, res, resolved, MIME_MAP[ext] || 'application/octet-stream');
          }
        } catch {
          return json(res, 404, { error: 'Not found.' });
        }
      }

      // Health & configuration summary
      if (req.method === 'GET' && pathname === '/api/health') {
        const tools = await getToolStatus(reqUrl.searchParams.get('refresh') === '1');
        return json(res, 200, {
          ok: true,
          port: actualPort,
          downloadFolder: manager.getDownloadRoot(),
          tools,
          maxConcurrentDownloads: config.maxConcurrentDownloads,
          defaultContainer: config.defaultContainer,
          defaultQuality: config.defaultQuality,
          lanAccess: config.lanAccess,
          localClient: isLocalClient,
          lanLinks: config.lanAccess ? getLanAddresses() : [],
        });
      }

      // Live Server-Sent Events stream
      if (req.method === 'GET' && pathname === '/api/events') {
        req.setTimeout(0);
        res.setTimeout(0);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
        });
        res.write(`event: init\ndata: ${JSON.stringify({ jobs: manager.listJobs() })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      // Inspect video/playlist metadata
      if (req.method === 'POST' && pathname === '/api/inspect') {
        const body = await readJsonBody(req);
        const info = await manager.inspect(body.url, { playlist: Boolean(body.playlist) });
        return json(res, 200, { ok: true, info });
      }

      // List jobs
      if (req.method === 'GET' && pathname === '/api/downloads') {
        return json(res, 200, { jobs: manager.listJobs() });
      }

      // Enqueue download
      if (req.method === 'POST' && pathname === '/api/downloads') {
        const body = await readJsonBody(req);
        const job = await manager.enqueue(body);
        return json(res, 201, { ok: true, job });
      }

      // Clear finished/failed/cancelled jobs
      if (req.method === 'POST' && pathname === '/api/downloads/clear') {
        const removed = manager.clearFinished();
        return json(res, 200, { ok: true, removed });
      }

      // Job actions: cancel / retry / delete
      const jobActionMatch = /^\/api\/downloads\/([a-f0-9]+)(?:\/(cancel|retry))?$/i.exec(pathname);
      if (jobActionMatch) {
        const jobId = jobActionMatch[1];
        const action = jobActionMatch[2];
        if (req.method === 'POST' && action === 'cancel') {
          const job = manager.cancelJob(jobId);
          return job ? json(res, 200, { ok: true, job }) : json(res, 404, { error: 'Download job not found.' });
        }
        if (req.method === 'POST' && action === 'retry') {
          const job = manager.retryJob(jobId);
          return job ? json(res, 200, { ok: true, job }) : json(res, 404, { error: 'Download job not found.' });
        }
        if (req.method === 'DELETE' && !action) {
          const ok = manager.removeJob(jobId);
          return ok ? json(res, 200, { ok: true }) : json(res, 404, { error: 'Download job not found.' });
        }
      }

      // List downloaded files
      if (req.method === 'GET' && pathname === '/api/files') {
        const files = await manager.listDownloadedFiles();
        return json(res, 200, { folder: manager.getDownloadRoot(), files });
      }

      // Stream or download a completed file
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/files/stream') {
        const relPath = reqUrl.searchParams.get('path') || '';
        const target = manager.resolveDownloadFile(relPath);
        if (!target) return json(res, 400, { error: 'Invalid file path.' });
        const asAttachment = reqUrl.searchParams.get('download') === '1';
        return await streamDownloadFile(req, res, target, asAttachment);
      }

      // Serve thumbnail for a downloaded file (from thumbnailFolder or downloadFolder)
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/files/thumbnail') {
        const relPath = reqUrl.searchParams.get('path') || '';
        const resolver = manager.resolveThumbnailFile || manager.resolveDownloadFile;
        const target = resolver(relPath);
        if (!target) return json(res, 400, { error: 'Invalid file path.' });
        return await streamDownloadFile(req, res, target, false);
      }

      // Open download folder or reveal file in OS file manager (localhost only)
      if (req.method === 'POST' && pathname === '/api/open-folder') {
        if (!isLocalClient) return json(res, 403, { error: 'Opening local folders is only allowed on the host computer.' });
        const body = await readJsonBody(req);
        const relPath = typeof body.path === 'string' ? body.path : '';
        const root = manager.getDownloadRoot();
        await fsp.mkdir(root, { recursive: true });
        let target = root;
        let revealFile = false;
        if (relPath) {
          const resolved = manager.resolveDownloadFile(relPath);
          if (resolved && fs.existsSync(resolved)) {
            target = resolved;
            revealFile = true;
          }
        }
        if (process.platform === 'win32') {
          const args = revealFile ? ['/select,' + target] : [target];
          spawn('explorer.exe', args, { detached: true, stdio: 'ignore' }).unref();
        } else if (process.platform === 'darwin') {
          const args = revealFile ? ['-R', target] : [target];
          spawn('open', args, { detached: true, stdio: 'ignore' }).unref();
        } else {
          const dir = revealFile ? path.dirname(target) : target;
          spawn('xdg-open', [dir], { detached: true, stdio: 'ignore' }).unref();
        }
        return json(res, 200, { ok: true, target });
      }

      // Update runtime settings (localhost only)
      if (req.method === 'POST' && pathname === '/api/settings') {
        if (!isLocalClient) return json(res, 403, { error: 'Changing server settings is only allowed on the host computer.' });
        const body = await readJsonBody(req);
        const nextMax = Number(body.maxConcurrentDownloads ?? config.maxConcurrentDownloads);
        if (!Number.isInteger(nextMax) || nextMax < 1 || nextMax > 4) {
          return json(res, 400, { error: 'maxConcurrentDownloads must be between 1 and 4.' });
        }
        const nextContainer = String(body.defaultContainer || config.defaultContainer).toLowerCase();
        if (!['mkv', 'mp4', 'webm'].includes(nextContainer)) {
          return json(res, 400, { error: 'Invalid defaultContainer.' });
        }
        const nextQuality = String(body.defaultQuality || config.defaultQuality).toLowerCase();
        if (!['best', '2160', '1440', '1080', '720', '480', '360'].includes(nextQuality)) {
          return json(res, 400, { error: 'Invalid defaultQuality.' });
        }
        let nextFolder = config.downloadFolder;
        if (typeof body.downloadFolder === 'string' && body.downloadFolder.trim()) {
          const candidate = body.downloadFolder.trim();
          const resolved = path.resolve(baseDirectory, candidate);
          await fsp.mkdir(resolved, { recursive: true });
          nextFolder = candidate;
        }
        config.maxConcurrentDownloads = nextMax;
        config.defaultContainer = nextContainer;
        config.defaultQuality = nextQuality;
        config.downloadFolder = nextFolder;

        if (options.persistConfig !== false) {
          try {
            const temp = `${configFile}.${process.pid}.${Date.now()}.tmp`;
            await fsp.writeFile(temp, JSON.stringify(config, null, 2) + '\n', 'utf8');
            await fsp.rename(temp, configFile);
          } catch (err) {
            log('WARN', 'Could not persist config.json: ' + err.message);
          }
        }
        return json(res, 200, {
          ok: true,
          downloadFolder: manager.getDownloadRoot(),
          maxConcurrentDownloads: config.maxConcurrentDownloads,
          defaultContainer: config.defaultContainer,
          defaultQuality: config.defaultQuality,
        });
      }

      return json(res, 404, { error: 'API route not found.' });
    } catch (error) {
      const status = error.statusCode || 400;
      return json(res, status, { error: error.message || 'Request failed.' });
    }
  };

  const server = http.createServer(handler);
  server.requestTimeout = 60000;
  server.headersTimeout = 15000;
  server.on('close', () => {
    clearInterval(heartbeat);
    for (const res of sseClients) {
      try { res.end(); } catch {}
    }
    sseClients.clear();
    manager.closeAll();
  });

  function start({ openBrowser = true } = {}) {
    return new Promise((resolve, reject) => {
      let port = config.port;
      let retries = 0;
      const address = config.lanAccess ? '0.0.0.0' : '127.0.0.1';
      function onError(error) {
        if (error.code === 'EADDRINUSE' && retries++ < 10 && port > 0) {
          log('WARN', `Port ${port} is busy; trying ${port + 1}`);
          port = port < 65535 ? port + 1 : 0;
          server.listen(port, address);
        } else if (['EADDRINUSE', 'EACCES'].includes(error.code) && port !== 0) {
          log('WARN', 'Selecting an available port automatically');
          port = 0;
          server.listen(0, address);
        } else {
          server.removeListener('error', onError);
          reject(error);
        }
      }
      server.on('error', onError);
      server.once('listening', async () => {
        server.removeListener('error', onError);
        actualPort = server.address().port;
        const url = `http://localhost:${actualPort}`;
        log('SERVER', `YouTube Downloader — ${url} | Save folder: ${manager.getDownloadRoot()}`);
        if (config.lanAccess) {
          for (const item of getLanAddresses()) {
            log('LAN', `http://${item.address}:${actualPort} (${item.name})`);
          }
        }
        const tools = await getToolStatus(true);
        log('TOOLS', `yt-dlp: ${tools.ytdlp.available ? tools.ytdlp.version : 'MISSING'} | ffmpeg: ${tools.ffmpeg.available ? 'OK' : 'MISSING'}`);
        if (openBrowser) {
          if (process.platform === 'win32') spawn('explorer.exe', [url], { stdio: 'ignore' }).on('error', () => {});
          else if (process.platform === 'darwin') spawn('open', [url], { stdio: 'ignore' }).on('error', () => {});
          else spawn('xdg-open', [url], { stdio: 'ignore' }).on('error', () => {});
        }
        resolve({ url, port: actualPort, address });
      });
      server.listen(port, address);
    });
  }

  return { server, handler, start, config, manager };
}

if (require.main === module) {
  try {
    const source = process.env.DOWNLOADER_CONFIG_PATH || (
      process.platform !== 'win32' && fs.existsSync(path.join(__dirname, 'config.linux.json'))
        ? path.join(__dirname, 'config.linux.json')
        : path.join(__dirname, 'config.json')
    );
    const fallback = path.join(__dirname, 'config.example.json');
    const chosen = fs.existsSync(source) ? source : fallback;
    const config = fs.existsSync(chosen) ? JSON.parse(fs.readFileSync(chosen, 'utf8')) : {};
    if (process.env.DOWNLOAD_FOLDER) config.downloadFolder = process.env.DOWNLOAD_FOLDER;
    if (process.env.TOOLS_FOLDER) config.toolsFolder = process.env.TOOLS_FOLDER;
    if (process.env.PORT) config.port = Number(process.env.PORT);
    createDownloaderServer(config).start({ openBrowser: !process.argv.includes('--no-open') }).catch(error => {
      console.error('[ERROR] ' + error.message);
      process.exitCode = 1;
    });
  } catch (error) {
    console.error('[ERROR] ' + error.message);
    process.exitCode = 1;
  }
}

module.exports = { createDownloaderServer, validateConfig, getLanAddresses, parseHost, normalizeIP, privateIPv4 };
