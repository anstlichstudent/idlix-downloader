import { formatBytes, formatEta, formatClock } from '../lib/util.js';

const RUNNING = ['resolving', 'gate', 'downloading', 'saving'];
const IDLIX_URL_RE = /^https?:\/\/([a-z0-9-]+\.)*idlixku\.com\//i;

const $ = (id) => document.getElementById(id);
const els = {
  pageLoading: $('page-loading'),
  pageEmpty: $('page-empty'),
  emptyTitle: $('empty-title'),
  emptyDesc: $('empty-desc'),
  pageForm: $('page-form'),
  pageKind: $('page-kind'),
  pageTitle: $('page-title'),
  pageMeta: $('page-meta'),
  seriesFields: $('series-fields'),
  seasonSelect: $('season-select'),
  episodeSelect: $('episode-select'),
  qualitySelect: $('quality-select'),
  estimateLine: $('estimate-line'),
  downloadBtn: $('download-btn'),
  pageNote: $('page-note'),
  queueCount: $('queue-count'),
  queueEmpty: $('queue-empty'),
  queueList: $('queue-list'),
};

let queue = [];
let activeId = null;
let pageInfo = null;
let tabId = null;
let currentSeason = null;
let episodes = [];
let episodesLoading = false;
let episodesError = null;
let submitting = false;
let noteTimer = null;

// ---------------------------------------------------------------------------
// Komunikasi
// ---------------------------------------------------------------------------

async function bg(msg) {
  try {
    return await chrome.runtime.sendMessage({ target: 'background', ...msg });
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

async function content(tab, msg) {
  try {
    return await chrome.tabs.sendMessage(tab, msg);
  } catch (e) {
    return { kind: 'other', injectError: true, error: 'Muat ulang halaman IDLIX lalu buka popup ini lagi.' };
  }
}

function showNote(text, tone) {
  els.pageNote.textContent = text;
  els.pageNote.className = 'note' + (tone === 'err' ? ' err' : tone === 'warn' ? ' warn' : '');
  els.pageNote.classList.remove('hidden');
  if (noteTimer) clearTimeout(noteTimer);
  noteTimer = setTimeout(() => els.pageNote.classList.add('hidden'), 4500);
}

// ---------------------------------------------------------------------------
// Info halaman
// ---------------------------------------------------------------------------

async function loadPage() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs && tabs[0];
  if (!tab || !tab.id || !IDLIX_URL_RE.test(tab.url || '')) {
    tabId = null;
    pageInfo = { kind: 'other' };
    renderPage();
    return;
  }
  tabId = tab.id;
  const info = await content(tab.id, { target: 'content', type: 'GET_PAGE' });
  pageInfo = info || { kind: 'other' };
  episodes = [];
  episodesError = null;
  currentSeason = null;
  renderPage();
  if (pageInfo.kind === 'series' && !pageInfo.error) {
    const seasons = pageInfo.seasons || [];
    const first = seasons.some((s) => s.seasonNumber === pageInfo.defaultSeasonNumber)
      ? pageInfo.defaultSeasonNumber
      : seasons[0] && seasons[0].seasonNumber;
    if (first !== undefined && first !== null) loadEpisodes(first);
  }
}

function renderPage() {
  els.pageLoading.classList.add('hidden');
  const info = pageInfo;
  const valid = info && !info.error && ['movie', 'episode', 'series'].includes(info.kind);
  if (!valid) {
    els.pageForm.classList.add('hidden');
    els.pageEmpty.classList.remove('hidden');
    if (info && info.error && info.kind !== 'other') {
      els.emptyTitle.textContent = 'Halaman tidak bisa dibaca';
      els.emptyDesc.textContent = info.error + ' Coba muat ulang halaman IDLIX lalu buka popup ini lagi.';
    } else if (info && info.injectError) {
      els.emptyTitle.textContent = 'Halaman IDLIX belum siap';
      els.emptyDesc.textContent = info.error;
    } else {
      els.emptyTitle.textContent = 'Pilih film atau serial di IDLIX';
      els.emptyDesc.textContent = 'Buka halaman judul atau episode, lalu klik ikon IDLIX Downloader di toolbar.';
    }
    return;
  }

  els.pageEmpty.classList.add('hidden');
  els.pageForm.classList.remove('hidden');
  els.pageTitle.textContent = info.title || info.seriesTitle || info.displayTitle;
  if (/^\/[\w-]+\.(jpg|png|webp)$/i.test(info.artwork)) {
    const art = $('art');
    art.onload = () => { art.hidden = false; };
    art.src = `https://image.tmdb.org/t/p/w780${info.artwork}`;
  }
  if (Number(info.rating) > 0) {
    $('rating').textContent = `★ ${Number(info.rating).toFixed(1)}`;
    $('rating').hidden = false;
  }

  if (info.kind === 'movie') {
    els.pageKind.textContent = 'FILM';
    const meta = [];
    if (info.year) meta.push(info.year);
    if (info.runtime) meta.push(`${info.runtime} menit`);
    if (info.quality) meta.push(info.quality);
    els.pageMeta.textContent = meta.join(' · ');
    els.seriesFields.classList.add('hidden');
  } else if (info.kind === 'episode') {
    els.pageKind.textContent = 'EPISODE';
    const meta = [`S${info.seasonNumber}E${info.episodeNumber}`];
    if (info.episodeName) meta.push(info.episodeName);
    if (info.runtime) meta.push(`${info.runtime} menit`);
    if (info.quality) meta.push(info.quality);
    els.pageMeta.textContent = meta.join(' · ');
    els.seriesFields.classList.add('hidden');
  } else {
    els.pageKind.textContent = 'SERIES';
    const seasons = info.seasons || [];
    els.pageMeta.textContent = `${seasons.length} musim`;
    els.seriesFields.classList.remove('hidden');
    els.seasonSelect.textContent = '';
    for (const s of seasons) {
      const opt = document.createElement('option');
      opt.value = String(s.seasonNumber);
      opt.textContent = `${s.name}${s.episodeCount ? ` (${s.episodeCount} episode)` : ''}`;
      els.seasonSelect.append(opt);
    }
    if (currentSeason !== null && seasons.some((s) => s.seasonNumber === currentSeason)) {
      els.seasonSelect.value = String(currentSeason);
    }
    renderEpisodes();
  }
  updateEstimate();
}

function renderEpisodes() {
  if (!pageInfo || pageInfo.kind !== 'series') return;
  els.episodeSelect.textContent = '';
  if (episodesLoading) {
    addOption(els.episodeSelect, '', 'Memuat episode…', true);
    els.episodeSelect.disabled = true;
  } else if (episodesError) {
    addOption(els.episodeSelect, '', episodesError, true);
    els.episodeSelect.disabled = true;
  } else if (!episodes.length) {
    addOption(els.episodeSelect, '', 'Belum ada episode', true);
    els.episodeSelect.disabled = true;
  } else {
    for (const ep of episodes) {
      const opt = document.createElement('option');
      opt.value = String(ep.episodeNumber);
      opt.textContent = `E${ep.episodeNumber} — ${ep.name || 'Episode ' + ep.episodeNumber}`;
      opt.dataset.runtime = String(ep.runtime || 0);
      els.episodeSelect.append(opt);
    }
    els.episodeSelect.disabled = false;
  }
  updateEstimate();
}

function addOption(select, value, label, disabled) {
  const opt = document.createElement('option');
  opt.value = value;
  opt.textContent = label;
  if (disabled) opt.disabled = true;
  select.append(opt);
}

async function loadEpisodes(seasonNumber) {
  if (!pageInfo || pageInfo.kind !== 'series') return;
  const season = Number(seasonNumber);
  currentSeason = season;
  els.seasonSelect.value = String(season);
  episodes = [];
  episodesError = null;
  episodesLoading = true;
  renderEpisodes();
  const res = await content(tabId, {
    target: 'content',
    type: 'GET_SEASON',
    slug: pageInfo.seriesSlug,
    seasonNumber: season,
  });
  if (currentSeason !== season) return;
  episodesLoading = false;
  if (res && res.ok) {
    episodes = res.episodes || [];
  } else {
    episodesError = (res && res.error) || 'Gagal memuat daftar episode.';
  }
  renderEpisodes();
}

function runtimeMinutes() {
  const info = pageInfo;
  if (!info) return 0;
  if (info.kind === 'movie' || info.kind === 'episode') return Number(info.runtime) || 0;
  if (info.kind === 'series') {
    const opt = els.episodeSelect.selectedOptions && els.episodeSelect.selectedOptions[0];
    return opt ? Number(opt.dataset.runtime) || 0 : 0;
  }
  return 0;
}

function updateEstimate() {
  const quality = Number(els.qualitySelect.querySelector(':checked').value);
  els.downloadBtn.disabled = submitting || (pageInfo?.kind === 'series' && !episodes.length);
  const runtime = runtimeMinutes();
  if (runtime > 0) {
    // Perkiraan kasar dari pengamatan bitrate server (1080p ~20 MB/menit, 720p ~10 MB/menit).
    const mbPerMin = quality >= 1080 ? 20 : 10;
    const bytes = runtime * mbPerMin * 1024 * 1024;
    els.estimateLine.textContent = `Perkiraan ${formatBytes(bytes)}`;
  } else {
    els.estimateLine.textContent = '';
  }
}

// ---------------------------------------------------------------------------
// Aksi
// ---------------------------------------------------------------------------

async function refreshState() {
  const st = await bg({ type: 'GET_STATE' });
  if (st && st.ok) {
    queue = st.queue;
    activeId = st.activeId;
    renderQueue();
  }
}

async function act(msg) {
  const res = await bg(msg);
  if (res && !res.ok && res.error) showNote(res.error, 'err');
  await refreshState();
}

async function onDownload() {
  if (submitting || !pageInfo) return;
  const info = pageInfo;
  const quality = Number(els.qualitySelect.querySelector(':checked').value);
  let item = null;

  if (info.kind === 'movie') {
    item = {
      contentType: 'movie',
      apiType: 'movie',
      contentId: info.contentId,
      origin: info.origin,
      pageUrl: info.url,
      title: info.displayTitle,
      quality,
    };
  } else if (info.kind === 'episode') {
    item = {
      contentType: 'episode',
      apiType: 'episode',
      contentId: info.contentId,
      origin: info.origin,
      pageUrl: info.url,
      title: info.displayTitle,
      seriesTitle: info.seriesTitle,
      seasonNumber: info.seasonNumber,
      episodeNumber: info.episodeNumber,
      episodeName: info.episodeName,
      quality,
    };
  } else if (info.kind === 'series') {
    const ep = episodes.find((e) => String(e.episodeNumber) === els.episodeSelect.value);
    if (!ep) {
      showNote('Pilih episode dulu.', 'warn');
      return;
    }
    const seriesTitle = info.seriesTitle;
    item = {
      contentType: 'episode',
      apiType: 'episode',
      contentId: ep.id,
      origin: info.origin,
      pageUrl: `${info.origin}/series/${info.seriesSlug}/season/${currentSeason}/episode/${ep.episodeNumber}`,
      title: `${seriesTitle} S${currentSeason}E${ep.episodeNumber}${ep.name ? ': ' + ep.name : ''}`,
      seriesTitle,
      seasonNumber: currentSeason,
      episodeNumber: ep.episodeNumber,
      episodeName: ep.name,
      quality,
    };
  }
  if (!item) return;

  submitting = true;
  els.downloadBtn.disabled = true;
  $('download-label').textContent = 'Menambahkan…';
  try {
    const res = await bg({ type: 'ENQUEUE', item: { ...item, id: crypto.randomUUID() } });
    if (res && res.ok) {
      showNote(
        res.duplicate ? 'Judul ini sudah ada di antrean.' : 'Ditambahkan ke antrean. Unduhan berjalan di latar belakang.',
        res.duplicate ? 'warn' : 'ok'
      );
      await refreshState();
    } else {
      showNote((res && res.error) || 'Gagal menambahkan ke antrean.', 'err');
    }
  } finally {
    submitting = false;
    updateEstimate();
    $('download-label').textContent = 'Unduh MP4';
  }
}

// ---------------------------------------------------------------------------
// Antrean
// ---------------------------------------------------------------------------

function statusLabel(item) {
  switch (item.status) {
    case 'queued':
      return 'Menunggu';
    case 'resolving':
    case 'gate':
      return 'Menyiapkan';
    case 'downloading':
      return `${item.progress?.percent || 0}%`;
    case 'saving':
      return 'Menyimpan';
    case 'done':
      return 'Selesai';
    case 'error':
      return 'Gagal';
    case 'canceled':
      return 'Dibatalkan';
    default:
      return item.status || '';
  }
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function makeButton(label, cls, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn small' + (cls ? ' ' + cls : '');
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

function renderQueue() {
  els.queueList.textContent = '';
  const total = queue.length;
  els.queueCount.textContent = total ? `${total} item` : '';
  els.queueEmpty.classList.toggle('hidden', total > 0);
  const rank = item => RUNNING.includes(item.status) ? 0 : item.status === 'queued' ? 1 : 2;
  for (const item of [...queue].sort((a,b) => rank(a)-rank(b) || (rank(a)===2 ? b.createdAt-a.createdAt : 0))) {
    els.queueList.append(renderQueueItem(item));
  }
}

function renderQueueItem(item) {
  const li = el('li', `q-item status-${item.status}`);
  if (item.serverTitle || item.fileName) li.title = item.fileName || item.serverTitle;

  const top = el('div', 'q-top');
  top.append(el('div', 'q-title', item.title || 'Tanpa judul'));
  top.append(el('span', 'badge', statusLabel(item)));
  li.append(top);

  const sub = [];
  if (item.contentType === 'episode' && item.seasonNumber !== null && item.seasonNumber !== undefined && item.episodeNumber !== null && item.episodeNumber !== undefined) {
    sub.push(`S${item.seasonNumber}E${item.episodeNumber}`);
  }
  sub.push(`${item.quality}p`);
  if (item.estimate && item.estimate.height && item.estimate.height !== item.quality) sub.push(`tersedia ${item.estimate.height}p`);
  li.append(el('div', 'q-sub', sub.join(' · ')));

  const p = item.progress;
  if (p && (item.status === 'downloading' || item.status === 'done' || item.status === 'error' || item.status === 'saving' || item.status === 'canceled')) {
    const bar = el('div', 'q-bar');
    const fill = el('div', 'q-fill');
    fill.style.width = `${item.status === 'done' ? 100 : Math.max(0, Math.min(100, p.percent || 0))}%`;
    bar.append(fill);
    li.append(bar);
  }

  if (item.status === 'queued') {
    li.append(el('div', 'q-detail', 'Menunggu giliran…'));
  } else if (item.status === 'resolving') {
    li.append(el('div', 'q-detail', item.phase || 'Menyiapkan…'));
  } else if (item.status === 'gate') {
    const d = el('div', 'q-detail');
    d.append('Unduhan dimulai dalam ');
    const span = el('span', '', formatClock(Math.max(0, Math.ceil(((item.gateEndsAt || Date.now()) - Date.now()) / 1000))));
    span.dataset.gateEnds = String(item.gateEndsAt || 0);
    d.append(span);
    li.append(d);
  } else if (item.status === 'downloading') {
    const cur = p || {};
    const parts = [];
    if (cur.estTotalBytes) parts.push(`${formatBytes(cur.bytes)} / ≈ ${formatBytes(cur.estTotalBytes)}`);
    if (cur.speed) parts.push(`${formatBytes(cur.speed)}/dtk`);
    if (cur.etaSec) parts.push(`sisa ${formatEta(cur.etaSec)}`);
    li.append(el('div', 'q-detail', parts.join(' · ') || item.phase || 'Mengunduh…'));
  } else if (item.status === 'saving') {
    li.append(el('div', 'q-detail', item.phase || 'Menyimpan ke Chrome Downloads…'));
  } else if (item.status === 'done') {
    const parts = ['Tersimpan di Chrome Downloads'];
    if (p && p.bytes) parts.push(formatBytes(p.bytes));
    if (item.subtitleState === 'done') parts.push('subtitle .id.vtt tersimpan');
    else if (item.subtitleState === 'failed' || item.subtitleNote) parts.push(item.subtitleNote || 'subtitle gagal disimpan');
    li.append(el('div', 'q-detail', parts.join(' · ')));
  } else if (item.status === 'canceled') {
    li.append(el('div', 'q-detail', p && p.percent ? `Dibatalkan pada ${p.percent}%` : 'Dibatalkan'));
  } else if (item.status === 'error') {
    if (p && p.total) li.append(el('div', 'q-detail', `${p.done || 0} / ${p.total} segmen terunduh sebelum gagal`));
    li.append(el('div', 'q-error', item.error || 'Terjadi kesalahan.'));
  }

  const actions = el('div', 'q-actions');
  if (item.status === 'queued' || RUNNING.includes(item.status)) {
    actions.append(makeButton('Batalkan', 'danger', () => act({ type: 'CANCEL', id: item.id })));
  }
  if (item.status === 'error' || item.status === 'canceled') {
    actions.append(makeButton('Coba lagi', '', () => act({ type: 'RETRY', id: item.id })));
  }
  if (item.status !== 'queued' && !RUNNING.includes(item.status)) {
    actions.append(makeButton('Hapus', '', () => act({ type: 'REMOVE', id: item.id })));
  }
  if (actions.children.length) li.append(actions);

  return li;
}

function updateGateCountdowns() {
  const now = Date.now();
  for (const span of els.queueList.querySelectorAll('[data-gate-ends]')) {
    const ends = Number(span.dataset.gateEnds) || 0;
    span.textContent = formatClock(Math.max(0, Math.ceil((ends - now) / 1000)));
  }
}

// ---------------------------------------------------------------------------
// Event & start
// ---------------------------------------------------------------------------

function bind() {
  $('folder').addEventListener('click', () => chrome.downloads.showDefaultFolder());
  els.seasonSelect.addEventListener('change', () => loadEpisodes(Number(els.seasonSelect.value)));
  els.episodeSelect.addEventListener('change', updateEstimate);
  els.qualitySelect.addEventListener('change', updateEstimate);
  els.downloadBtn.addEventListener('click', onDownload);

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.target !== 'popup' || msg.type !== 'STATE') return;
    queue = msg.queue || [];
    activeId = msg.activeId || null;
    renderQueue();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.idlixQueue) return;
    queue = Array.isArray(changes.idlixQueue.newValue) ? changes.idlixQueue.newValue : [];
    const active = queue.find((i) => RUNNING.includes(i.status));
    activeId = active ? active.id : null;
    renderQueue();
  });
}

async function main() {
  bind();
  await refreshState();
  await loadPage();
  setInterval(updateGateCountdowns, 250);
}

main().catch((err) => {
  console.error('[idlix popup]', err);
  els.pageLoading.textContent = 'Gagal memuat extension: ' + String((err && err.message) || err);
});
