'use strict';

(() => {
  const VIDEO_FORMATS = [
    { value: 'mkv', label: 'MKV (Recommended)' },
    { value: 'mp4', label: 'MP4' },
    { value: 'webm', label: 'WebM' },
  ];
  const AUDIO_FORMATS = [
    { value: 'mp3', label: 'MP3' },
    { value: 'm4a', label: 'M4A (AAC)' },
    { value: 'opus', label: 'Opus' },
    { value: 'flac', label: 'FLAC (Lossless)' },
    { value: 'wav', label: 'WAV' },
  ];

  const state = {
    mode: 'video',
    selectedFormatId: '',
    inspected: null,
    jobs: new Map(),
    files: [],
    health: null,
    openLogs: new Set(),
    sseConnected: false,
  };

  const els = {
    toolStatusPill: document.getElementById('toolStatusPill'),
    toolStatusText: document.getElementById('toolStatusText'),
    openFolderBtn: document.getElementById('openFolderBtn'),
    settingsBtn: document.getElementById('settingsBtn'),
    themeBtn: document.getElementById('themeBtn'),
    downloadForm: document.getElementById('downloadForm'),
    urlInput: document.getElementById('urlInput'),
    pasteBtn: document.getElementById('pasteBtn'),
    inspectBtn: document.getElementById('inspectBtn'),
    downloadBtn: document.getElementById('downloadBtn'),
    modeVideoBtn: document.getElementById('modeVideoBtn'),
    modeAudioBtn: document.getElementById('modeAudioBtn'),
    qualityGroup: document.getElementById('qualityGroup'),
    qualitySelect: document.getElementById('qualitySelect'),
    containerSelect: document.getElementById('containerSelect'),
    subtitlesChip: document.getElementById('subtitlesChip'),
    subtitlesCheck: document.getElementById('subtitlesCheck'),
    saveThumbCheck: document.getElementById('saveThumbCheck'),
    thumbCheck: document.getElementById('thumbCheck'),
    playlistCheck: document.getElementById('playlistCheck'),
    advancedToggle: document.getElementById('advancedToggle'),
    advancedRow: document.getElementById('advancedRow'),
    subfolderInput: document.getElementById('subfolderInput'),
    filenameInput: document.getElementById('filenameInput'),
    playlistItemsGroup: document.getElementById('playlistItemsGroup'),
    playlistItemsInput: document.getElementById('playlistItemsInput'),
    saveFolderDisplay: document.getElementById('saveFolderDisplay'),
    previewCard: document.getElementById('previewCard'),
    previewThumb: document.getElementById('previewThumb'),
    previewDuration: document.getElementById('previewDuration'),
    previewExtractor: document.getElementById('previewExtractor'),
    previewTypeBadge: document.getElementById('previewTypeBadge'),
    previewTitle: document.getElementById('previewTitle'),
    previewUploader: document.getElementById('previewUploader'),
    previewSubsInfo: document.getElementById('previewSubsInfo'),
    downloadInspectedBtn: document.getElementById('downloadInspectedBtn'),
    dismissPreviewBtn: document.getElementById('dismissPreviewBtn'),
    qualityGridWrap: document.getElementById('qualityGridWrap'),
    qualityGrid: document.getElementById('qualityGrid'),
    playlistWrap: document.getElementById('playlistWrap'),
    playlistEntries: document.getElementById('playlistEntries'),
    queueSummary: document.getElementById('queueSummary'),
    clearQueueBtn: document.getElementById('clearQueueBtn'),
    queueEmpty: document.getElementById('queueEmpty'),
    queueList: document.getElementById('queueList'),
    filesCount: document.getElementById('filesCount'),
    fileFilterInput: document.getElementById('fileFilterInput'),
    refreshFilesBtn: document.getElementById('refreshFilesBtn'),
    filesEmpty: document.getElementById('filesEmpty'),
    filesGrid: document.getElementById('filesGrid'),
    settingsDialog: document.getElementById('settingsDialog'),
    settingsForm: document.getElementById('settingsForm'),
    closeSettingsBtn: document.getElementById('closeSettingsBtn'),
    cancelSettingsBtn: document.getElementById('cancelSettingsBtn'),
    settingFolder: document.getElementById('settingFolder'),
    settingConcurrency: document.getElementById('settingConcurrency'),
    settingContainer: document.getElementById('settingContainer'),
    settingQuality: document.getElementById('settingQuality'),
    toolsInfoBox: document.getElementById('toolsInfoBox'),
    playerDialog: document.getElementById('playerDialog'),
    playerDialogTitle: document.getElementById('playerDialogTitle'),
    closePlayerBtn: document.getElementById('closePlayerBtn'),
    previewVideo: document.getElementById('previewVideo'),
    previewAudio: document.getElementById('previewAudio'),
    toastStack: document.getElementById('toastStack'),
  };

  function toast(message, type = 'ok') {
    const div = document.createElement('div');
    div.className = `toast ${type}`;
    div.textContent = message;
    els.toastStack.appendChild(div);
    setTimeout(() => div.remove(), 4200);
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      cache: 'no-store',
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let idx = 0;
    let val = n;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val.toFixed(idx >= 2 ? 1 : 0)} ${units[idx]}`;
  }

  function formatRelativeTime(ms) {
    if (!ms) return '';
    const diff = Math.max(0, Date.now() - ms);
    const min = Math.floor(diff / 60000);
    if (min < 1) return 'Just now';
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    return new Date(ms).toLocaleDateString();
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('yt_downloader_theme', theme); } catch {}
  }

  function syncModeUI() {
    const isAudio = state.mode === 'audio';
    els.modeVideoBtn.classList.toggle('active', !isAudio);
    els.modeAudioBtn.classList.toggle('active', isAudio);
    els.qualityGroup.hidden = isAudio;
    els.subtitlesChip.hidden = isAudio;

    const list = isAudio ? AUDIO_FORMATS : VIDEO_FORMATS;
    const prev = els.containerSelect.value;
    els.containerSelect.innerHTML = '';
    for (const item of list) {
      const opt = document.createElement('option');
      opt.value = item.value;
      opt.textContent = item.label;
      els.containerSelect.appendChild(opt);
    }
    if (list.some(i => i.value === prev)) {
      els.containerSelect.value = prev;
    } else if (!isAudio && state.health?.defaultContainer) {
      els.containerSelect.value = state.health.defaultContainer;
    }
  }

  function renderHealth(health) {
    state.health = health;
    els.saveFolderDisplay.textContent = health.downloadFolder;
    els.openFolderBtn.hidden = !health.localClient;
    els.settingsBtn.hidden = !health.localClient;

    const ytdlpOk = Boolean(health.tools?.ytdlp?.available);
    const ffmpegOk = Boolean(health.tools?.ffmpeg?.available);
    if (ytdlpOk && ffmpegOk) {
      els.toolStatusPill.className = 'status-pill ready';
      els.toolStatusText.textContent = `yt-dlp ${health.tools.ytdlp.version} · FFmpeg OK`;
    } else {
      els.toolStatusPill.className = 'status-pill warn';
      const missing = [!ytdlpOk && 'yt-dlp', !ffmpegOk && 'FFmpeg'].filter(Boolean).join(' & ');
      els.toolStatusText.textContent = `${missing} missing`;
    }

    if (health.defaultContainer && state.mode === 'video') {
      els.containerSelect.value = health.defaultContainer;
    }
    if (health.defaultQuality) {
      els.qualitySelect.value = health.defaultQuality;
    }
  }

  async function loadHealth(refresh = false) {
    try {
      const health = await api(`/api/health${refresh ? '?refresh=1' : ''}`);
      renderHealth(health);
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  function renderPreview(info) {
    state.inspected = info;
    state.selectedFormatId = '';
    els.previewCard.hidden = false;

    if (info.thumbnail) {
      els.previewThumb.src = info.thumbnail;
      els.previewThumb.hidden = false;
    } else {
      els.previewThumb.removeAttribute('src');
    }

    els.previewDuration.textContent = info.durationString || '';
    els.previewDuration.hidden = !info.durationString;
    els.previewExtractor.textContent = info.extractor || 'Video';
    els.previewTitle.textContent = info.title || 'Untitled';
    els.previewUploader.textContent = info.uploader ? `Channel / Uploader: ${info.uploader}` : '';

    if (info.isPlaylist) {
      els.previewTypeBadge.textContent = `Playlist · ${info.entryCount || info.entries.length} videos`;
      els.previewTypeBadge.hidden = false;
      els.playlistCheck.checked = true;
      els.playlistItemsGroup.hidden = false;
      els.qualityGridWrap.hidden = true;
      els.playlistWrap.hidden = false;
      els.playlistEntries.innerHTML = '';
      for (const entry of info.entries.slice(0, 40)) {
        const li = document.createElement('li');
        li.textContent = `${entry.index}. ${entry.title}`;
        if (entry.durationString) {
          const span = document.createElement('span');
          span.textContent = `(${entry.durationString})`;
          li.appendChild(span);
        }
        els.playlistEntries.appendChild(li);
      }
      els.previewSubsInfo.hidden = true;
    } else {
      els.previewTypeBadge.hidden = true;
      els.playlistWrap.hidden = true;
      if (info.subtitles?.length) {
        els.previewSubsInfo.textContent = `Subtitles available: ${info.subtitles.slice(0, 8).join(', ')}`;
        els.previewSubsInfo.hidden = false;
      } else {
        els.previewSubsInfo.hidden = true;
      }

      if (info.qualities?.length) {
        els.qualityGridWrap.hidden = false;
        els.qualityGrid.innerHTML = '';

        const bestBtn = document.createElement('button');
        bestBtn.type = 'button';
        bestBtn.className = 'quality-card selected';
        bestBtn.innerHTML = '<strong>Best Available</strong><span>Auto highest + audio</span>';
        bestBtn.addEventListener('click', () => {
          state.selectedFormatId = '';
          els.qualitySelect.value = 'best';
          for (const c of els.qualityGrid.children) c.classList.remove('selected');
          bestBtn.classList.add('selected');
        });
        els.qualityGrid.appendChild(bestBtn);

        for (const q of info.qualities) {
          const card = document.createElement('button');
          card.type = 'button';
          card.className = 'quality-card';
          const sizeStr = q.estimatedBytes ? `~${formatBytes(q.estimatedBytes)}` : 'Size unknown';
          const details = [q.fps ? `${q.fps}fps` : '', q.vcodec || '', sizeStr].filter(Boolean).join(' · ');
          card.innerHTML = `<strong>${q.label}</strong><span>${details}</span>`;
          card.addEventListener('click', () => {
            state.mode = 'video';
            syncModeUI();
            const qStr = String(q.height);
            if ([...els.qualitySelect.options].some(o => o.value === qStr)) {
              els.qualitySelect.value = qStr;
            }
            state.selectedFormatId = q.formatId || '';
            for (const c of els.qualityGrid.children) c.classList.remove('selected');
            card.classList.add('selected');
          });
          els.qualityGrid.appendChild(card);
        }
      } else {
        els.qualityGridWrap.hidden = true;
      }
    }
  }

  async function inspectCurrentUrl() {
    const url = els.urlInput.value.trim();
    if (!url) {
      els.urlInput.focus();
      return toast('Paste a video URL first.', 'err');
    }
    els.inspectBtn.disabled = true;
    const origText = els.inspectBtn.querySelector('span').textContent;
    els.inspectBtn.querySelector('span').textContent = 'Inspecting…';
    try {
      const res = await api('/api/inspect', {
        method: 'POST',
        body: JSON.stringify({ url, playlist: els.playlistCheck.checked }),
      });
      renderPreview(res.info);
      toast('Video details loaded.');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      els.inspectBtn.disabled = false;
      els.inspectBtn.querySelector('span').textContent = origText;
    }
  }

  async function startDownload() {
    const url = els.urlInput.value.trim();
    if (!url) {
      els.urlInput.focus();
      return toast('Paste a video URL first.', 'err');
    }

    const payload = {
      url,
      mode: state.mode,
      quality: els.qualitySelect.value,
      container: els.containerSelect.value,
      formatId: state.mode === 'video' ? state.selectedFormatId : '',
      subtitles: els.subtitlesCheck.checked,
      saveThumbnail: els.saveThumbCheck ? els.saveThumbCheck.checked : true,
      embedThumbnail: els.thumbCheck.checked,
      playlist: els.playlistCheck.checked,
      playlistItems: els.playlistItemsInput.value.trim(),
      subfolder: els.subfolderInput.value.trim(),
      customFilename: els.filenameInput.value.trim(),
      title: state.inspected && state.inspected.webpageUrl === url ? state.inspected.title : (state.inspected?.title || ''),
      thumbnail: state.inspected?.thumbnail || '',
      uploader: state.inspected?.uploader || '',
      durationString: state.inspected?.durationString || '',
    };

    els.downloadBtn.disabled = true;
    try {
      const res = await api('/api/downloads', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      state.jobs.set(res.job.id, res.job);
      renderQueue();
      toast('Download added to queue.');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      els.downloadBtn.disabled = false;
    }
  }

  function statusBadgeClass(status) {
    if (status === 'completed') return 'green';
    if (status === 'failed' || status === 'cancelled') return 'red';
    if (status === 'merging' || status === 'converting') return 'blue';
    return 'gold';
  }

  function renderQueue() {
    const jobs = [...state.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
    const active = jobs.filter(j => ['fetching', 'downloading', 'merging', 'converting'].includes(j.status)).length;
    const queued = jobs.filter(j => j.status === 'queued').length;
    const finished = jobs.filter(j => ['completed', 'failed', 'cancelled'].includes(j.status)).length;

    els.queueSummary.textContent = queued ? `${active} active · ${queued} queued` : `${active} active`;
    els.clearQueueBtn.hidden = finished === 0;
    els.queueEmpty.hidden = jobs.length > 0;
    els.queueList.innerHTML = '';

    for (const job of jobs) {
      const card = document.createElement('article');
      card.className = 'job-card';

      const top = document.createElement('div');
      top.className = 'job-top';

      const thumb = document.createElement('div');
      thumb.className = 'job-thumb';
      if (job.thumbnail) {
        const img = document.createElement('img');
        img.src = job.thumbnail;
        img.alt = '';
        thumb.appendChild(img);
      } else {
        thumb.textContent = (job.container || 'VID').toUpperCase();
      }

      const info = document.createElement('div');
      info.className = 'job-info';
      const title = document.createElement('h3');
      title.className = 'job-title';
      title.textContent = job.title || job.url;

      const sub = document.createElement('div');
      sub.className = 'job-sub';
      const statusBadge = document.createElement('span');
      statusBadge.className = `badge ${statusBadgeClass(job.status)}`;
      statusBadge.textContent = job.phase || job.status;
      sub.appendChild(statusBadge);

      const spec = document.createElement('span');
      const qualityLabel = job.mode === 'audio' ? 'Audio' : (job.quality === 'best' ? 'Best' : `${job.quality}p`);
      spec.textContent = `${qualityLabel} · ${(job.container || '').toUpperCase()}`;
      sub.appendChild(spec);

      if (job.uploader) {
        const up = document.createElement('span');
        up.textContent = job.uploader;
        sub.appendChild(up);
      }
      info.append(title, sub);

      const actions = document.createElement('div');
      actions.className = 'job-actions';

      const isActive = ['queued', 'fetching', 'downloading', 'merging', 'converting'].includes(job.status);
      if (isActive) {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'button danger small-button';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => jobAction(job.id, 'cancel'));
        actions.appendChild(cancelBtn);
      } else {
        if (job.status === 'completed' && job.relativePath) {
          const playBtn = document.createElement('button');
          playBtn.type = 'button';
          playBtn.className = 'button primary small-button';
          playBtn.textContent = 'Play';
          playBtn.addEventListener('click', () => openMediaPreview(job.relativePath, job.title));
          actions.appendChild(playBtn);

          if (state.health?.localClient) {
            const revealBtn = document.createElement('button');
            revealBtn.type = 'button';
            revealBtn.className = 'button secondary small-button';
            revealBtn.textContent = 'Folder';
            revealBtn.addEventListener('click', () => openFolder(job.relativePath));
            actions.appendChild(revealBtn);
          }
        }
        if (job.status === 'failed' || job.status === 'cancelled') {
          const retryBtn = document.createElement('button');
          retryBtn.type = 'button';
          retryBtn.className = 'button secondary small-button';
          retryBtn.textContent = 'Retry';
          retryBtn.addEventListener('click', () => jobAction(job.id, 'retry'));
          actions.appendChild(retryBtn);
        }
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'button secondary small-button';
        removeBtn.textContent = 'Remove';
        removeBtn.addEventListener('click', () => removeJob(job.id));
        actions.appendChild(removeBtn);
      }

      const logBtn = document.createElement('button');
      logBtn.type = 'button';
      logBtn.className = 'button secondary small-button';
      logBtn.textContent = state.openLogs.has(job.id) ? 'Hide log' : 'Log';
      logBtn.addEventListener('click', () => {
        if (state.openLogs.has(job.id)) state.openLogs.delete(job.id);
        else state.openLogs.add(job.id);
        renderQueue();
      });
      actions.appendChild(logBtn);

      top.append(thumb, info, actions);
      card.appendChild(top);

      // Progress row
      const progressRow = document.createElement('div');
      progressRow.className = 'progress-row';
      const track = document.createElement('div');
      track.className = 'progress-track';
      const fill = document.createElement('div');
      const fillState = (job.status === 'merging' || job.status === 'converting') ? 'merging' : job.status;
      fill.className = `progress-fill ${fillState}`;
      fill.style.width = `${Math.max(0, Math.min(100, Number(job.percent) || 0))}%`;
      track.appendChild(fill);

      const meta = document.createElement('div');
      meta.className = 'progress-meta';
      const pctLabel = document.createElement('span');
      pctLabel.textContent = job.status === 'completed'
        ? (job.relativePath || 'Saved')
        : `${Number(job.percent || 0).toFixed(1)}%`;

      const stats = document.createElement('div');
      stats.className = 'progress-stats';
      if (job.totalSize) {
        const s = document.createElement('span');
        s.textContent = job.totalSize;
        stats.appendChild(s);
      }
      if (job.speed) {
        const s = document.createElement('span');
        s.textContent = job.speed;
        stats.appendChild(s);
      }
      if (job.eta) {
        const s = document.createElement('span');
        s.textContent = `ETA ${job.eta}`;
        stats.appendChild(s);
      }
      meta.append(pctLabel, stats);
      progressRow.append(track, meta);
      card.appendChild(progressRow);

      if (job.error) {
        const errP = document.createElement('p');
        errP.className = 'job-error';
        errP.textContent = job.error;
        card.appendChild(errP);
      }

      if (state.openLogs.has(job.id)) {
        const pre = document.createElement('pre');
        pre.className = 'job-logs';
        pre.textContent = (job.logs && job.logs.length) ? job.logs.join('\n') : 'Waiting for output...';
        card.appendChild(pre);
        requestAnimationFrame(() => { pre.scrollTop = pre.scrollHeight; });
      }

      els.queueList.appendChild(card);
    }
  }

  async function jobAction(id, action) {
    try {
      const res = await api(`/api/downloads/${id}/${action}`, { method: 'POST' });
      if (res.job) {
        state.jobs.set(res.job.id, res.job);
        renderQueue();
      }
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function removeJob(id) {
    try {
      await api(`/api/downloads/${id}`, { method: 'DELETE' });
      state.jobs.delete(id);
      state.openLogs.delete(id);
      renderQueue();
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function loadFiles() {
    try {
      const data = await api('/api/files');
      state.files = data.files || [];
      renderFiles();
    } catch {}
  }

  function renderFiles() {
    const query = els.fileFilterInput.value.trim().toLowerCase();
    const list = query
      ? state.files.filter(f => f.relativePath.toLowerCase().includes(query))
      : state.files;

    els.filesCount.textContent = `${state.files.length} file${state.files.length === 1 ? '' : 's'}`;
    els.filesEmpty.hidden = list.length > 0;
    els.filesGrid.innerHTML = '';

    for (const file of list) {
      const card = document.createElement('article');
      card.className = 'file-card';

      if (file.thumbnailPath) {
        const thumbWrap = document.createElement('div');
        thumbWrap.className = 'file-thumb';
        const img = document.createElement('img');
        img.src = `/api/files/thumbnail?path=${encodeURIComponent(file.thumbnailPath)}`;
        img.alt = '';
        img.loading = 'lazy';
        img.addEventListener('error', () => thumbWrap.remove());
        thumbWrap.appendChild(img);
        card.appendChild(thumbWrap);
      }

      const top = document.createElement('div');
      const name = document.createElement('h3');
      name.className = 'file-name';
      name.textContent = file.name;

      const meta = document.createElement('div');
      meta.className = 'file-meta';
      const extBadge = document.createElement('span');
      extBadge.className = 'badge';
      extBadge.textContent = file.ext || 'file';
      const sizeSpan = document.createElement('span');
      sizeSpan.textContent = formatBytes(file.size);
      const timeSpan = document.createElement('span');
      timeSpan.textContent = formatRelativeTime(file.mtimeMs);
      meta.append(extBadge, sizeSpan, timeSpan);
      top.append(name, meta);

      const actions = document.createElement('div');
      actions.className = 'file-actions';

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'button primary small-button';
      playBtn.textContent = 'Play';
      playBtn.addEventListener('click', () => openMediaPreview(file.relativePath, file.name, file.thumbnailPath || ''));

      const dlLink = document.createElement('a');
      dlLink.className = 'button secondary small-button';
      dlLink.href = `/api/files/stream?path=${encodeURIComponent(file.relativePath)}&download=1`;
      dlLink.download = file.name;
      dlLink.textContent = 'Save';
      dlLink.style.textDecoration = 'none';

      actions.append(playBtn, dlLink);

      if (state.health?.localClient) {
        const folderBtn = document.createElement('button');
        folderBtn.type = 'button';
        folderBtn.className = 'button secondary small-button';
        folderBtn.textContent = 'Folder';
        folderBtn.addEventListener('click', () => openFolder(file.relativePath));
        actions.appendChild(folderBtn);
      }

      card.append(top, actions);
      els.filesGrid.appendChild(card);
    }
  }

  async function openFolder(relativePath = '') {
    try {
      await api('/api/open-folder', {
        method: 'POST',
        body: JSON.stringify({ path: relativePath }),
      });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  function openMediaPreview(relativePath, title, thumbnailPath = '') {
    const url = `/api/files/stream?path=${encodeURIComponent(relativePath)}`;
    const isAudio = /\.(mp3|m4a|opus|ogg|wav|flac)$/i.test(relativePath);
    els.playerDialogTitle.textContent = title || relativePath;
    els.previewVideo.pause();
    els.previewAudio.pause();
    if (isAudio) {
      els.previewVideo.hidden = true;
      els.previewVideo.removeAttribute('src');
      els.previewVideo.removeAttribute('poster');
      els.previewAudio.hidden = false;
      els.previewAudio.src = url;
      els.previewAudio.play().catch(() => {});
    } else {
      els.previewAudio.hidden = true;
      els.previewAudio.removeAttribute('src');
      els.previewVideo.hidden = false;
      if (thumbnailPath) {
        els.previewVideo.poster = `/api/files/thumbnail?path=${encodeURIComponent(thumbnailPath)}`;
      } else {
        els.previewVideo.removeAttribute('poster');
      }
      els.previewVideo.src = url;
      els.previewVideo.play().catch(() => {});
    }
    els.playerDialog.showModal();
  }

  function closeMediaPreview() {
    els.previewVideo.pause();
    els.previewAudio.pause();
    els.previewVideo.removeAttribute('src');
    els.previewAudio.removeAttribute('src');
    els.playerDialog.close();
  }

  function openSettings() {
    if (!state.health) return;
    els.settingFolder.value = state.health.downloadFolder || '';
    els.settingConcurrency.value = String(state.health.maxConcurrentDownloads || 2);
    els.settingContainer.value = state.health.defaultContainer || 'mkv';
    els.settingQuality.value = state.health.defaultQuality || 'best';

    const t = state.health.tools || {};
    els.toolsInfoBox.innerHTML = [
      `<div><strong>yt-dlp:</strong> ${t.ytdlp?.available ? `${t.ytdlp.version} (${t.ytdlp.path})` : 'Missing'}</div>`,
      `<div><strong>FFmpeg:</strong> ${t.ffmpeg?.available ? t.ffmpeg.path : 'Missing'}</div>`,
      `<div><strong>JS Runtime:</strong> ${t.jsRuntime || 'None'}</div>`,
    ].join('');
    els.settingsDialog.showModal();
  }

  function connectEvents() {
    const es = new EventSource('/api/events');
    es.addEventListener('open', () => { state.sseConnected = true; });
    es.addEventListener('init', event => {
      const data = JSON.parse(event.data);
      state.jobs.clear();
      for (const job of data.jobs || []) state.jobs.set(job.id, job);
      renderQueue();
    });
    es.addEventListener('job', event => {
      const { job } = JSON.parse(event.data);
      const prev = state.jobs.get(job.id);
      state.jobs.set(job.id, job);
      renderQueue();
      if (prev && prev.status !== 'completed' && job.status === 'completed') {
        toast(`Completed: ${job.title}`, 'ok');
        loadFiles();
      } else if (prev && prev.status !== 'failed' && job.status === 'failed') {
        toast(`Failed: ${job.error || job.title}`, 'err');
      }
    });
    es.addEventListener('removed', event => {
      const { id } = JSON.parse(event.data);
      state.jobs.delete(id);
      renderQueue();
    });
    es.addEventListener('cleared', () => {
      for (const [id, job] of state.jobs.entries()) {
        if (['completed', 'failed', 'cancelled'].includes(job.status)) state.jobs.delete(id);
      }
      renderQueue();
    });
    es.addEventListener('error', () => {
      state.sseConnected = false;
    });
  }

  // Event bindings
  try {
    const savedTheme = localStorage.getItem('yt_downloader_theme');
    if (savedTheme === 'light' || savedTheme === 'dark') applyTheme(savedTheme);
  } catch {}

  els.themeBtn.addEventListener('click', () => {
    const current = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    applyTheme(current === 'dark' ? 'light' : 'dark');
  });

  els.toolStatusPill.addEventListener('click', () => {
    loadHealth(true).then(() => toast('Tool status refreshed.'));
  });

  els.openFolderBtn.addEventListener('click', () => openFolder());
  els.settingsBtn.addEventListener('click', openSettings);
  els.closeSettingsBtn.addEventListener('click', () => els.settingsDialog.close());
  els.cancelSettingsBtn.addEventListener('click', () => els.settingsDialog.close());

  els.settingsForm.addEventListener('submit', async event => {
    event.preventDefault();
    try {
      const updated = await api('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          downloadFolder: els.settingFolder.value.trim(),
          maxConcurrentDownloads: Number(els.settingConcurrency.value),
          defaultContainer: els.settingContainer.value,
          defaultQuality: els.settingQuality.value,
        }),
      });
      await loadHealth();
      await loadFiles();
      els.settingsDialog.close();
      toast(`Settings saved. Folder: ${updated.downloadFolder}`);
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  els.closePlayerBtn.addEventListener('click', closeMediaPreview);
  els.playerDialog.addEventListener('close', () => {
    els.previewVideo.pause();
    els.previewAudio.pause();
  });

  els.pasteBtn.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        els.urlInput.value = text.trim();
        els.urlInput.focus();
      } else {
        toast('Clipboard is empty.', 'err');
      }
    } catch {
      els.urlInput.focus();
      toast('Clipboard permission blocked — press Ctrl+V to paste.', 'err');
    }
  });

  els.modeVideoBtn.addEventListener('click', () => { state.mode = 'video'; syncModeUI(); });
  els.modeAudioBtn.addEventListener('click', () => { state.mode = 'audio'; state.selectedFormatId = ''; syncModeUI(); });

  els.playlistCheck.addEventListener('change', () => {
    els.playlistItemsGroup.hidden = !els.playlistCheck.checked;
    if (els.playlistCheck.checked && els.advancedRow.hidden) {
      els.advancedRow.hidden = false;
      els.advancedToggle.setAttribute('aria-expanded', 'true');
    }
  });

  els.advancedToggle.addEventListener('click', () => {
    const nextHidden = !els.advancedRow.hidden;
    els.advancedRow.hidden = nextHidden;
    els.advancedToggle.setAttribute('aria-expanded', String(!nextHidden));
  });

  els.inspectBtn.addEventListener('click', inspectCurrentUrl);
  els.downloadInspectedBtn.addEventListener('click', startDownload);
  els.dismissPreviewBtn.addEventListener('click', () => { els.previewCard.hidden = true; });
  els.downloadForm.addEventListener('submit', event => {
    event.preventDefault();
    startDownload();
  });

  els.clearQueueBtn.addEventListener('click', async () => {
    try {
      await api('/api/downloads/clear', { method: 'POST' });
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  els.refreshFilesBtn.addEventListener('click', () => loadFiles());
  els.fileFilterInput.addEventListener('input', renderFiles);

  // Boot
  syncModeUI();
  loadHealth().then(loadFiles);
  connectEvents();
})();
