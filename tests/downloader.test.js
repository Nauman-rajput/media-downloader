'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');

const {
  cleanInputUrl,
  assertSafeDownloadUrl,
  sanitizeSubfolder,
  resolveTargetFolder,
  normalizeJobOptions,
  buildYtDlpArgs,
  parseYtDlpLine,
  summarizeMetadata,
  createDownloadManager,
} = require('../downloader-core');
const { createDownloaderServer, validateConfig } = require('../server');

test('cleanInputUrl trims whitespace and surrounding quotes', () => {
  assert.equal(cleanInputUrl('  "https://youtu.be/abc"  '), 'https://youtu.be/abc');
  assert.equal(cleanInputUrl(" 'https://example.com/v' "), 'https://example.com/v');
});

test('assertSafeDownloadUrl blocks private, local, credentialed, and non-http URLs', async () => {
  const valid = await assertSafeDownloadUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ', { skipDns: true });
  assert.equal(valid.hostname, 'www.youtube.com');

  await assert.rejects(() => assertSafeDownloadUrl('http://127.0.0.1:8000/video.mp4', { skipDns: true }), /Local or private/);
  await assert.rejects(() => assertSafeDownloadUrl('http://localhost/test', { skipDns: true }), /Local or private/);
  await assert.rejects(() => assertSafeDownloadUrl('http://192.168.1.50/test', { skipDns: true }), /Local or private/);
  await assert.rejects(() => assertSafeDownloadUrl('http://10.0.0.5/test', { skipDns: true }), /Local or private/);
  await assert.rejects(() => assertSafeDownloadUrl('file:///C:/secret.mp4', { skipDns: true }), /Only http/);
  await assert.rejects(() => assertSafeDownloadUrl('https://user:pass@example.com/v', { skipDns: true }), /credentials/);
  await assert.rejects(
    () => assertSafeDownloadUrl('https://rebind.example/v', { lookup: async () => [{ address: '127.0.0.1' }] }),
    /Local or private/
  );
});

test('sanitizeSubfolder and resolveTargetFolder block path traversal', () => {
  assert.equal(sanitizeSubfolder('Courses/Node'), path.join('Courses', 'Node'));
  assert.throws(() => sanitizeSubfolder('../outside'), /invalid/i);
  assert.throws(() => sanitizeSubfolder('a/../../b'), /invalid/i);
  const root = path.join(os.tmpdir(), 'yt-dl-root');
  assert.equal(resolveTargetFolder(root, 'Music'), path.join(root, 'Music'));
});

test('buildYtDlpArgs constructs safe video and audio commands', () => {
  const tools = { ytdlp: 'yt-dlp.exe', ffmpeg: '', ffprobe: '', jsRuntime: 'node' };
  const videoJob = {
    url: 'https://www.youtube.com/watch?v=abc123',
    ...normalizeJobOptions({ mode: 'video', quality: '1080', container: 'mp4', subtitles: true }),
  };
  const vArgs = buildYtDlpArgs(videoJob, 'D:\\Videos', tools);
  assert.ok(vArgs.includes('--no-playlist'));
  assert.ok(vArgs.includes('--write-thumbnail'));
  assert.ok(vArgs.includes('--merge-output-format'));
  assert.equal(vArgs[vArgs.indexOf('--merge-output-format') + 1], 'mp4');
  assert.ok(vArgs.includes('--embed-subs'));
  assert.equal(vArgs[vArgs.length - 2], '--');
  assert.equal(vArgs[vArgs.length - 1], videoJob.url);

  const noThumbJob = {
    url: 'https://www.youtube.com/watch?v=abc123',
    ...normalizeJobOptions({ mode: 'video', saveThumbnail: false }),
  };
  assert.equal(noThumbJob.saveThumbnail, false);
  assert.ok(!buildYtDlpArgs(noThumbJob, 'D:\\Videos', tools).includes('--write-thumbnail'));

  const audioJob = {
    url: 'https://www.youtube.com/watch?v=abc123',
    ...normalizeJobOptions({ mode: 'audio', container: 'mp3', playlist: true, playlistItems: '1-3' }),
  };
  const aArgs = buildYtDlpArgs(audioJob, 'D:\\Videos', tools);
  assert.ok(aArgs.includes('--yes-playlist'));
  assert.ok(aArgs.includes('--write-thumbnail'));
  assert.equal(aArgs[aArgs.indexOf('--playlist-items') + 1], '1-3');
  assert.ok(aArgs.includes('-x'));
  assert.equal(aArgs[aArgs.indexOf('--audio-format') + 1], 'mp3');
});

test('buildYtDlpArgs converts thumbnails to jpg when ffmpeg exists and listDownloadedFiles attaches thumbnailPath', async t => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'yt-thumb-test-'));
  t.after(() => fsp.rm(tmpDir, { recursive: true, force: true }));
  const fakeFfmpeg = path.join(tmpDir, 'ffmpeg.exe');
  await fsp.writeFile(fakeFfmpeg, 'stub');

  const job = {
    url: 'https://www.youtube.com/watch?v=abc123',
    ...normalizeJobOptions({ mode: 'video', container: 'mkv', embedThumbnail: true }),
  };
  const args = buildYtDlpArgs(job, tmpDir, { ytdlp: 'yt-dlp.exe', ffmpeg: fakeFfmpeg, ffprobe: '', jsRuntime: 'node' });
  assert.ok(args.includes('--write-thumbnail'));
  assert.ok(args.includes('--convert-thumbnails'));
  assert.equal(args[args.indexOf('--convert-thumbnails') + 1], 'jpg');
  assert.ok(args.includes('--embed-thumbnail'));

  const dlDir = path.join(tmpDir, 'Videos');
  const thumbDir = path.join(tmpDir, 'PlayerThumbs');
  await fsp.mkdir(dlDir, { recursive: true });
  await fsp.mkdir(thumbDir, { recursive: true });
  const argsWithThumbDir = buildYtDlpArgs(job, dlDir, { ytdlp: 'yt-dlp.exe', ffmpeg: fakeFfmpeg, ffprobe: '', jsRuntime: 'node' }, thumbDir);
  assert.ok(argsWithThumbDir.includes(`thumbnail:${thumbDir}`));

  await fsp.writeFile(path.join(dlDir, 'Demo [abc123].mkv'), 'video');
  await fsp.writeFile(path.join(thumbDir, 'Demo [abc123].jpg'), 'thumb-from-player-folder');
  const manager = createDownloadManager({
    baseDirectory: tmpDir,
    historyFile: path.join(tmpDir, 'history.json'),
    getConfig: () => ({ downloadFolder: dlDir, thumbnailFolder: thumbDir }),
  });
  const listed = await manager.listDownloadedFiles();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, 'Demo [abc123].mkv');
  assert.equal(listed[0].thumbnailPath, 'Demo [abc123].jpg');
  assert.equal(manager.resolveThumbnailFile('Demo [abc123].jpg'), path.join(thumbDir, 'Demo [abc123].jpg'));
  assert.equal(manager.resolveThumbnailFile('../secret.jpg'), null);
});

test('parseYtDlpLine parses progress, merger, audio extraction, final file, and errors', () => {
  const p1 = parseYtDlpLine('[download]  42.5% of ~ 120.50MiB at  4.25MiB/s ETA 00:15');
  assert.deepEqual(p1, {
    type: 'progress',
    percent: 42.5,
    totalSize: '120.50MiB',
    speed: '4.25MiB/s',
    eta: '00:15',
  });

  const p2 = parseYtDlpLine('[Merger] Merging formats into "D:\\Videos\\Demo [abc].mkv"');
  assert.deepEqual(p2, { type: 'merging', filePath: 'D:\\Videos\\Demo [abc].mkv' });

  const p3 = parseYtDlpLine('[ExtractAudio] Destination: D:\\Videos\\Song [xyz].mp3');
  assert.deepEqual(p3, { type: 'converting', filePath: 'D:\\Videos\\Song [xyz].mp3' });

  const p4 = parseYtDlpLine('YT_DL_FILE:D:\\Videos\\Final.mkv');
  assert.deepEqual(p4, { type: 'final_file', filePath: 'D:\\Videos\\Final.mkv' });

  const p5 = parseYtDlpLine('ERROR: Video unavailable');
  assert.deepEqual(p5, { type: 'error', message: 'Video unavailable' });
});

test('summarizeMetadata groups qualities and handles playlists', () => {
  const summary = summarizeMetadata({
    id: 'vid1',
    title: 'Sample Talk',
    uploader: 'Channel A',
    duration: 125,
    extractor_key: 'Youtube',
    formats: [
      { format_id: '251', vcodec: 'none', acodec: 'opus', abr: 160, filesize: 2000000 },
      { format_id: '137', height: 1080, fps: 30, vcodec: 'avc1.640028', acodec: 'none', tbr: 2500, filesize: 20000000 },
      { format_id: '22', height: 720, fps: 30, vcodec: 'avc1', acodec: 'mp4a', tbr: 1200, filesize: 12000000 },
    ],
    subtitles: { en: [{}], ur: [{}] },
  });
  assert.equal(summary.isPlaylist, false);
  assert.equal(summary.durationString, '2:05');
  assert.equal(summary.qualities[0].height, 1080);
  assert.equal(summary.qualities[0].estimatedBytes, 22000000);
  assert.deepEqual(summary.subtitles, ['en', 'ur']);

  const pl = summarizeMetadata({
    _type: 'playlist',
    id: 'pl1',
    title: 'My Playlist',
    entries: [{ id: 'a', title: 'Part 1', duration: 60 }],
  });
  assert.equal(pl.isPlaylist, true);
  assert.equal(pl.entries.length, 1);
  assert.equal(pl.entries[0].durationString, '1:00');
});

test('validateConfig enforces lanPin when lanAccess is enabled', () => {
  assert.throws(() => validateConfig({ lanAccess: true, lanPin: '' }), /lanPin/);
  assert.doesNotThrow(() => validateConfig({ lanAccess: true, lanPin: '1234' }));
});

test('HTTP server serves UI, health, files with range, settings, and queue endpoints', async t => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'yt-downloader-test-'));
  const dlDir = path.join(tmpDir, 'Videos');
  await fsp.mkdir(dlDir, { recursive: true });
  const sampleFile = path.join(dlDir, 'sample.mp4');
  await fsp.writeFile(sampleFile, Buffer.from('0123456789abcdef'));

  const historyFile = path.join(tmpDir, 'history.json');
  let mockId = 0;
  const mockJobs = new Map();
  const { EventEmitter } = require('node:events');
  const emitter = new EventEmitter();

  const mockManager = {
    emitter,
    getDownloadRoot: () => dlDir,
    listJobs: () => [...mockJobs.values()],
    listDownloadedFiles: async () => [{
      name: 'sample.mp4',
      relativePath: 'sample.mp4',
      size: 16,
      mtimeMs: Date.now(),
      ext: 'mp4',
    }],
    resolveDownloadFile: rel => {
      const target = path.resolve(dlDir, rel);
      const r = path.relative(dlDir, target);
      if (!r || r.startsWith('..') || path.isAbsolute(r)) return null;
      return target;
    },
    inspect: async url => {
      await assertSafeDownloadUrl(url, { skipDns: true });
      return { isPlaylist: false, title: 'Mock Video', qualities: [], subtitles: [] };
    },
    enqueue: async body => {
      await assertSafeDownloadUrl(body.url, { skipDns: true });
      const id = `abc00${++mockId}`;
      const job = { id, url: body.url, title: 'Mock Video', status: 'queued', percent: 0, logs: [] };
      mockJobs.set(id, job);
      return job;
    },
    cancelJob: id => {
      const job = mockJobs.get(id);
      if (!job) return null;
      job.status = 'cancelled';
      return job;
    },
    retryJob: id => mockJobs.get(id) || null,
    removeJob: id => mockJobs.delete(id),
    clearFinished: () => 0,
    closeAll: () => {},
  };

  const srv = createDownloaderServer({
    downloadFolder: dlDir,
    port: 0,
    logRequests: false,
    lanAccess: false,
  }, {
    baseDirectory: path.resolve(__dirname, '..'),
    historyFile,
    manager: mockManager,
    persistConfig: false,
    skipDns: true,
    log: () => {},
  });

  const { url } = await srv.start({ openBrowser: false });
  t.after(async () => {
    await new Promise(resolve => srv.server.close(resolve));
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  // 1. UI HTML
  const homeRes = await fetch(`${url}/`);
  assert.equal(homeRes.status, 200);
  const html = await homeRes.text();
  assert.match(html, /YOUTUBE DOWNLOADER/i);

  // 2. Health
  const healthRes = await fetch(`${url}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.downloadFolder, dlDir);

  // 3. Reject unsafe URL
  const badRes = await fetch(`${url}/api/downloads`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'http://127.0.0.1:8000/secret.mp4' }),
  });
  assert.equal(badRes.status, 400);

  // 4. Enqueue and cancel
  const addRes = await fetch(`${url}/api/downloads`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }),
  });
  assert.equal(addRes.status, 201);
  const added = await addRes.json();
  assert.equal(added.job.status, 'queued');

  const cancelRes = await fetch(`${url}/api/downloads/${added.job.id}/cancel`, { method: 'POST' });
  assert.equal(cancelRes.status, 200);
  const cancelled = await cancelRes.json();
  assert.equal(cancelled.job.status, 'cancelled');

  // 5. Files list + range stream + traversal block
  const filesRes = await fetch(`${url}/api/files`);
  const filesData = await filesRes.json();
  assert.equal(filesData.files.length, 1);

  const rangeRes = await fetch(`${url}/api/files/stream?path=sample.mp4`, {
    headers: { Range: 'bytes=0-3' },
  });
  assert.equal(rangeRes.status, 206);
  assert.equal(await rangeRes.text(), '0123');

  const traversalRes = await fetch(`${url}/api/files/stream?path=../../secret.txt`);
  assert.equal(traversalRes.status, 400);

  // 6. Settings update
  const setRes = await fetch(`${url}/api/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      downloadFolder: dlDir,
      maxConcurrentDownloads: 3,
      defaultContainer: 'mp4',
      defaultQuality: '1080',
    }),
  });
  assert.equal(setRes.status, 200);
  const setData = await setRes.json();
  assert.equal(setData.maxConcurrentDownloads, 3);
  assert.equal(setData.defaultContainer, 'mp4');
});
