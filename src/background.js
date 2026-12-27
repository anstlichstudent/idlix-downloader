// Service worker: mengatur antrean, memanggil API IDLIX, dan menyerahkan berkas ke Chrome Downloads.
// Pekerjaan berat (mengunduh segmen, menggabungkan MP4) berjalan di dokumen offscreen.

import { errorMessage, mapApiError } from './lib/util.js';
import { validItem, validRequest, allowedSender } from './lib/policy.js';

const STORE_KEY = 'idlixQueue';
const RUNNING_STATUSES = ['resolving', 'gate', 'downloading', 'saving'];
const OFFSCREEN_PATH = 'src/offscreen/offscreen.html';
const STARTING = 'Menyiapkan antrean…';

/** @type {Array<any>} */
let queue = [];
let activeId = null;
let initPromise = null;
let pumping = false;
let startupTimer;
let badgeText = '';
/** @type {Map<number, {itemId: string, kind: 'video'|'vtt'}>} */
const pendingDownloads = new Map();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (v) => JSON.parse(JSON.stringify(v));

// ---------------------------------------------------------------------------
// Inisialisasi & rekonsiliasi state setelah service worker bangun kembali
// ---------------------------------------------------------------------------

function ensureInit() {
  if (!initPromise) {
    initPromise = init().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

async function init() {
  await chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
  const stored = await chrome.storage.local.get(STORE_KEY);
  queue = Array.isArray(stored[STORE_KEY]) ? stored[STORE_KEY] : [];
  const migrate = queue.some(item => Object.hasOwn(item, 'pageUrl'));
  for (const item of queue) delete item.pageUrl;
  if (migrate) await persist();
  activeId = null;
  const active = queue.find((i) => RUNNING_STATUSES.includes(i.status)) || null;
  if (active) activeId = active.id;
  await reconcile(active);
}

async function reconcile(active) {
  let changed = false;

  // Hanya boleh ada satu item aktif.
  for (const it of queue) {
    if (it !== active && RUNNING_STATUSES.includes(it.status)) {
      it.status = 'error';
      it.phase = 'Gagal';
      it.error = 'Terputus saat latar belakang dihentikan. Klik "Coba lagi".';
      changed = true;
    }
  }

  if (active) {
    if (active.status === 'saving') {
      const ok = await recoverSaving(active);
      if (!ok) changed = true;
    } else {
      let st = null;
      try {
        st = await sendToOffscreen({ type: 'PING' });
      } catch (e) {
        st = null;
      }
      if (!(st && st.ok && st.runningId === active.id)) {
        active.status = 'error';
        active.phase = 'Gagal';
        active.error = 'Terputus saat latar belakang dihentikan. Klik "Coba lagi".';
        activeId = null;
        changed = true;
      }
    }
  }

  if (changed) await persist();
  updateBadge();
  if (!activeId) schedulePump();
}

async function lookupDownload(id) {
  try {
    const found = await chrome.downloads.search({ id });
    return found && found[0] ? found[0] : null;
  } catch (e) {
    return null;
  }
}

/** Pulihkan item yang sedang diserahkan ke Chrome Downloads. */
async function recoverSaving(item) {
  // Subtitle sudah mulai diunduh: pantau unduhan subtitle itu (unduhan video sudah selesai).
  const vttDownloadId = item._vtt && item._vtt.downloadId;
  if (item.subtitleState === 'saving' && vttDownloadId) {
    const vd = await lookupDownload(vttDownloadId);
    if (vd && vd.state === 'complete') {
      item.subtitleState = 'done';
      await finalizeItem(item);
      return true;
    }
    if (vd && vd.state === 'in_progress') {
      pendingDownloads.set(vttDownloadId, { itemId: item.id, kind: 'vtt' });
      return true;
    }
    item.subtitleState = 'failed';
    item.subtitleNote = 'Subtitle gagal disimpan.';
    await finalizeItem(item);
    return true;
  }

  if (!item.downloadId) {
    await failItem(item, 'Berkas tidak sempat diserahkan ke Chrome Downloads. Klik "Coba lagi".');
    return false;
  }
  const d = await lookupDownload(item.downloadId);
  if (d && d.state === 'complete') {
    await afterVideoDownloaded(item);
    return true;
  }
  if (d && d.state === 'in_progress') {
    pendingDownloads.set(item.downloadId, { itemId: item.id, kind: 'video' });
    return true;
  }
  await failItem(item, 'Unduhan Chrome terputus atau tidak ditemukan. Klik "Coba lagi".');
  return false;
}

// ---------------------------------------------------------------------------
// Antrean
// ---------------------------------------------------------------------------

function schedulePump() {
  setTimeout(() => {
    pump().catch((err) => console.error('[idlix] pump:', err));
  }, 0);
}

async function pump() {
  await ensureInit();
  if (pumping || activeId) return;
  const next = queue.find((i) => i.status === 'queued');
  if (!next) {
    updateBadge();
    return;
  }
  pumping = true;
  try {
    activeId = next.id;
    next.status = 'resolving';
    next.phase = STARTING;
    next.error = null;
    next.progress = null;
    next.gateEndsAt = null;
    next.downloadId = null;
    next._vtt = null;
    next.subtitleState = null;
    next.startedAt = Date.now();
    next.finishedAt = null;
    await persist();
    broadcast();
    updateBadge();

    const engineId = await ensureOffscreen();
    if (next.cancelRequested) return await markCanceled(next);
    const res = await sendToOffscreen({ type: 'PROCESS', engineId, item: clone(next) });
    if (activeId === next.id && next.phase === STARTING) {
      if (!res?.ok) throw new Error('Mesin unduhan tidak menerima perintah.');
      clearTimeout(startupTimer);
      startupTimer = setTimeout(() => {
        if (activeId === next.id && next.phase === STARTING) {
          failItem(next, 'Mesin tidak mengirim status. Buka tab Mesin Unduhan lalu klik "Coba lagi".');
        }
      }, 10000);
    }
  } catch (err) {
    const item = queue.find((i) => i.id === activeId);
    if (item) {
      item.status = 'error';
      item.phase = 'Gagal';
      item.error = 'Gagal memulai mesin unduhan: ' + errorMessage(err);
    }
    activeId = null;
    await persist();
    broadcast();
    updateBadge();
  } finally {
    pumping = false;
  }
  if (!activeId) schedulePump();
}

async function persist() {
  try {
    await chrome.storage.local.set({ [STORE_KEY]: queue });
  } catch (e) {
    console.error('[idlix] persist:', e);
  }
}

function broadcast() {
  try {
    chrome.runtime.sendMessage({ target: 'popup', type: 'STATE', queue: clone(queue), activeId }).catch(() => {});
  } catch (e) {
    /* popup mungkin tidak terbuka */
  }
}

function updateBadge() {
  const active = queue.find((i) => i.id === activeId);
  let text = '';
  let color = '#e50924';
  if (active) {
    const p = active.progress;
    if (active.status === 'downloading' && p && p.total > 0) {
      text = `${Math.min(99, Math.floor((p.done / p.total) * 100))}%`;
    } else {
      text = '…';
    }
  } else {
    const queued = queue.filter((i) => i.status === 'queued').length;
    if (queued > 0) {
      text = String(queued);
      color = '#64748b';
    }
  }
  if (text === badgeText) return;
  badgeText = text;
  try {
    chrome.action.setBadgeText({ text });
    chrome.action.setBadgeBackgroundColor({ color });
  } catch (e) {
    /* abaikan */
  }
}

async function markCanceled(item) {
  item.status = 'canceled';
  item.phase = 'Dibatalkan';
  item.gateEndsAt = null;
  item.cancelRequested = false;
  item._vtt = null;
  if (activeId === item.id) activeId = null;
  await persist();
  broadcast();
  updateBadge();
  await cleanupOffscreen(item.id);
  schedulePump();
}

async function failItem(item, message) {
  item.status = 'error';
  item.phase = 'Gagal';
  item.error = message || 'Terjadi kesalahan.';
  item.gateEndsAt = null;
  item.cancelRequested = false;
  item._vtt = null;
  if (activeId === item.id) activeId = null;
  await persist();
  broadcast();
  updateBadge();
  await cleanupOffscreen(item.id);
  schedulePump();
}

async function finalizeItem(item, extra = {}) {
  item.status = 'done';
  item.phase = 'Selesai';
  item.finishedAt = Date.now();
  item.error = null;
  item.gateEndsAt = null;
  item.cancelRequested = false;
  item._vtt = null;
  if (item.progress) {
    item.progress = { ...item.progress, done: item.progress.total || item.progress.done, percent: 100 };
  }
  Object.assign(item, extra);
  if (activeId === item.id) activeId = null;
  await persist();
  broadcast();
  updateBadge();
  await cleanupOffscreen(item.id);
  schedulePump();
}

async function afterVideoDownloaded(item) {
  const vtt = item._vtt;
  if (vtt && vtt.url) {
    try {
      const downloadId = await chrome.downloads.download({
        url: vtt.url,
        filename: vtt.filename || 'subtitle.vtt',
        conflictAction: 'uniquify',
        saveAs: false,
      });
      pendingDownloads.set(downloadId, { itemId: item.id, kind: 'vtt' });
      item._vtt = { ...vtt, downloadId };
      item.subtitleState = 'saving';
      await persist();
      broadcast();
      return;
    } catch (e) {
      item.subtitleState = 'failed';
      item.subtitleNote = 'Subtitle gagal disimpan.';
    }
  }
  await finalizeItem(item);
}

// ---------------------------------------------------------------------------
// Komunikasi dengan offscreen & popup
// ---------------------------------------------------------------------------

async function withTimeout(request, ms) {
  let timer;
  try {
    return await Promise.race([
      request,
      new Promise(resolve => { timer = setTimeout(() => resolve(null), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function sendToOffscreen(msg) {
  try {
    const request = chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
    return await withTimeout(request, msg.type === 'PING' ? 800 : 5000);
  } catch (e) {
    if (/Receiving end does not exist/i.test(errorMessage(e))) return null;
    throw e;
  }
}

async function cleanupOffscreen(id) {
  clearTimeout(startupTimer);
  try {
    await sendToOffscreen({ type: 'CLEANUP', id });
  } catch (e) {
    /* abaikan */
  }
}

async function hasOffscreenDocument() {
  if (!chrome.runtime.getContexts) return false;
  try {
    const ctx = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)],
    });
    return ctx.length > 0;
  } catch (e) {
    return false;
  }
}

async function ensureOffscreen() {
  if (typeof chrome.offscreen?.createDocument !== 'function') {
    const engine = await sendToOffscreen({ type: 'PING' });
    if (engine?.ok) return engine.engineId;
    if (!chrome.tabs?.create) throw new Error('Browser tidak mendukung tab mesin unduhan.');
    await withTimeout(chrome.tabs.create({ url: chrome.runtime.getURL(OFFSCREEN_PATH), active: true }), 3000);
  } else if (!(await hasOffscreenDocument())) {
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_PATH,
        reasons: ['WORKERS', 'BLOBS'],
        justification: 'Mengunduh dan menggabungkan segmen video di latar belakang lalu menyerahkan MP4 ke Chrome Downloads.',
      });
    } catch (e) {
      if (!/single offscreen|already exists/i.test(errorMessage(e))) throw e;
    }
  }
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const res = await sendToOffscreen({ type: 'PING' });
    if (res?.ok) return res.engineId;
    await sleep(100);
  }
  throw new Error('Mesin tidak merespons. Biarkan tab Mesin Unduhan terbuka lalu klik "Coba lagi".');
}

// ---------------------------------------------------------------------------
// API IDLIX
// Hanya kirim permintaan dari tab dengan origin yang cocok. Jangan ulangi POST.
// ---------------------------------------------------------------------------

async function apiFetch(msg) {
  const { origin, method, path, body } = msg;
  const item = queue.find(i => i.id === activeId);
  if (!validRequest(item,msg) || item.cancelRequested) throw Error('Permintaan sesi tidak valid.');
  const tabs = await chrome.tabs.query({ url: origin + '/*' });
  let tab = tabs.find(t => !t.discarded && t.status === 'complete') || tabs.find(t => !t.discarded);
  const temporary = !tab;
  if (temporary) tab = await chrome.tabs.create({url: origin + '/', active:false});
  try {
    for (let i=0; i<60 && tab.status !== 'complete'; i++) {
      await sleep(250);
      tab = await chrome.tabs.get(tab.id);
    }
    if (item.cancelRequested || activeId !== item.id || !tab.url?.startsWith(origin+'/')) {
      throw Error('Tab IDLIX berubah. Buka kembali halaman dan coba lagi.');
    }
    return await chrome.tabs.sendMessage(tab.id, {target:'content', type:'API_PROXY', origin, path, method, body}, {frameId:0});
  } finally {
    if (temporary) {
      const current = await chrome.tabs.get(tab.id).catch(()=>null);
      if (current && !current.active && current.url === origin+'/') await chrome.tabs.remove(tab.id).catch(()=>{});
    }
  }
}

// ---------------------------------------------------------------------------
// Penanganan pesan
// ---------------------------------------------------------------------------

async function handleMessage(msg) {
  await ensureInit();

  switch (msg.type) {
    case 'GET_STATE':
      return { ok: true, queue: clone(queue), activeId };

    case 'ENQUEUE': {
      const item = msg.item;
      if (!validItem(item)) {
        return { ok: false, error: 'Data halaman tidak lengkap.' };
      }
      const dup = queue.find(
        (i) => i.contentId === item.contentId && i.contentType === item.contentType && (i.status === 'queued' || RUNNING_STATUSES.includes(i.status))
      );
      if (dup) return { ok: true, duplicate: true, id: dup.id };
      const now = Date.now();
      const fresh = {
        id: crypto.randomUUID(),
        contentType: item.contentType,
        contentId: item.contentId,
        apiType: item.apiType,
        origin: item.origin,
        title: item.title || 'Tanpa judul',
        seriesTitle: item.seriesTitle || null,
        seasonNumber: item.seasonNumber ?? null,
        episodeNumber: item.episodeNumber ?? null,
        episodeName: item.episodeName || null,
        quality: Number(item.quality) || 1080,
        status: 'queued',
        phase: 'Menunggu antrean…',
        progress: null,
        error: null,
        serverTitle: null,
        fileName: null,
        estimate: null,
        gateEndsAt: null,
        downloadId: null,
        subtitleState: null,
        subtitleNote: null,
        _vtt: null,
        cancelRequested: false,
        createdAt: now,
        startedAt: null,
        finishedAt: null,
      };
      queue.push(fresh);
      await persist();
      broadcast();
      updateBadge();
      schedulePump();
      return { ok: true, id: fresh.id };
    }

    case 'CANCEL': {
      const item = queue.find((i) => i.id === msg.id);
      if (!item) return { ok: true };
      if (item.status === 'queued') {
        item.status = 'canceled';
        item.phase = 'Dibatalkan';
        await persist();
        broadcast();
        updateBadge();
        return { ok: true };
      }
      if (item.id === activeId) {
        if (item.status === 'saving') {
          item.cancelRequested = true;
          let canceledAny = false;
          for (const [did, info] of [...pendingDownloads.entries()]) {
            if (info.itemId === item.id) {
              canceledAny = true;
              try {
                await chrome.downloads.cancel(did);
              } catch (e) {
                /* mungkin sudah selesai */
              }
            }
          }
          if (!canceledAny) {
            // Unduhan sudah selesai tapi item belum final — finalkan saja.
            item.cancelRequested = false;
            await finalizeItem(item);
          } else {
            await persist();
          }
          return { ok: true };
        }
        item.cancelRequested = true;
        await sendToOffscreen({ type: 'CANCEL', id: item.id });
      }
      return { ok: true };
    }

    case 'RETRY': {
      const item = queue.find((i) => i.id === msg.id);
      if (!item) return { ok: false, error: 'Item tidak ditemukan.' };
      if (item.status === 'queued' || RUNNING_STATUSES.includes(item.status)) return { ok: true };
      item.status = 'queued';
      item.phase = 'Menunggu antrean…';
      item.error = null;
      item.progress = null;
      item.downloadId = null;
      item._vtt = null;
      item.subtitleState = null;
      item.subtitleNote = null;
      item.gateEndsAt = null;
      item.startedAt = null;
      item.finishedAt = null;
      item.cancelRequested = false;
      await persist();
      broadcast();
      schedulePump();
      return { ok: true };
    }

    case 'REMOVE': {
      const idx = queue.findIndex((i) => i.id === msg.id);
      if (idx < 0) return { ok: true };
      const item = queue[idx];
      if (item.id === activeId || RUNNING_STATUSES.includes(item.status)) {
        return { ok: false, error: 'Batalkan dulu sebelum menghapus item yang sedang berjalan.' };
      }
      queue.splice(idx, 1);
      await persist();
      broadcast();
      updateBadge();
      return { ok: true };
    }

    case 'SAVE_FILE': {
      const item = queue.find((i) => i.id === msg.id);
      if (!item || item.id !== activeId || item.cancelRequested || item.downloadId ||
          !msg.url?.startsWith('blob:' + chrome.runtime.getURL('')) || !/^[^/\\]+\.mp4$/i.test(msg.filename)) {
        return {ok:false,error:'Berkas tidak valid atau unduhan dibatalkan.'};
      }
      item.fileName = msg.filename || item.fileName;
      item._vtt = null;
      item.subtitleNote = msg.subtitleNote || null;
      let downloadId;
      try {
        downloadId = await chrome.downloads.download({
          url: msg.url,
          filename: msg.filename || item.fileName || 'video.mp4',
          conflictAction: 'uniquify',
          saveAs: false,
        });
      } catch (e) {
        return { ok: false, error: 'Chrome Downloads menolak berkas: ' + errorMessage(e) };
      }
      if (typeof downloadId !== 'number') {
        return { ok: false, error: 'Chrome Downloads tidak mengembalikan ID unduhan.' };
      }
      pendingDownloads.set(downloadId, { itemId: item.id, kind: 'video' });
      item.downloadId = downloadId;
      item.status = 'saving';
      item.phase = 'Menyimpan ke Chrome Downloads…';
      if (item.cancelRequested) await chrome.downloads.cancel(downloadId).catch(()=>{});
      await persist();
      broadcast();
      updateBadge();
      // Small files can complete before onChanged sees the new download ID.
      const state = await lookupDownload(downloadId);
      if (state && state.state !== 'in_progress') {
        await onDownloadChanged({id: downloadId, state: {current: state.state}, error: {current: state.error}});
      }
      return { ok: true, downloadId };
    }

    case 'JOB_UPDATE': {
      const item = queue.find((i) => i.id === msg.id);
      if (!item || item.id !== activeId || item.status === 'saving') return { ok: true };
      clearTimeout(startupTimer);
      if (msg.patch && typeof msg.patch === 'object') {
        for (const key of ['phase','status','estimate','quality','progress','serverTitle','fileName','gateEndsAt','subtitleNote']) {
          if (Object.hasOwn(msg.patch,key)) item[key] = msg.patch[key];
        }
      }
      await persist();
      broadcast();
      updateBadge();
      return { ok: true };
    }

    case 'JOB_ERROR': {
      const item = queue.find((i) => i.id === msg.id);
      if (!item) return { ok: true };
      if (item.id !== activeId) return { ok: true };
      if (item.cancelRequested) await markCanceled(item);
      else await failItem(item, msg.error);
      return { ok: true };
    }

    case 'JOB_CANCELED': {
      const item = queue.find((i) => i.id === msg.id);
      if (!item) return { ok: true };
      if (item.id !== activeId) return { ok: true };
      await markCanceled(item);
      return { ok: true };
    }

    case 'API_FETCH':
      return apiFetch(msg);

    default:
      return { ok: false, error: 'Pesan tidak dikenal: ' + msg.type };
  }
}

// ---------------------------------------------------------------------------
// Chrome Downloads
// ---------------------------------------------------------------------------

async function onDownloadChanged(delta) {
  const info = pendingDownloads.get(delta.id);
  if (!info) return;
  const item = queue.find((i) => i.id === info.itemId);
  if (!item) {
    pendingDownloads.delete(delta.id);
    return;
  }
  const state = delta.state && delta.state.current;
  if (state === 'complete') {
    pendingDownloads.delete(delta.id);
    if (info.kind === 'video') {
      await afterVideoDownloaded(item);
    } else {
      item.subtitleState = 'done';
      item._vtt = null;
      await finalizeItem(item);
    }
  } else if (state === 'interrupted') {
    pendingDownloads.delete(delta.id);
    const code = (delta.error && delta.error.current) || 'INTERRUPTED';
    if (info.kind === 'video') {
      if (item.cancelRequested) {
        await markCanceled(item);
      } else {
        await failItem(item, `Chrome gagal menyimpan berkas (${code}).`);
      }
    } else {
      item.subtitleState = 'failed';
      item.subtitleNote = 'Subtitle gagal disimpan.';
      item._vtt = null;
      await finalizeItem(item);
    }
  }
}

// ---------------------------------------------------------------------------
// Pendaftaran listener & start
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'background') return;
  if (sender.id !== chrome.runtime.id || !allowedSender(chrome.runtime.getURL(''), sender.url, msg.type)) return;
  handleMessage(msg).then(
    (res) => sendResponse(res || { ok: true }),
    (err) => sendResponse({ ok: false, error: errorMessage(err) })
  );
  return true;
});

chrome.downloads.onChanged.addListener((delta) => {
  ensureInit()
    .then(() => onDownloadChanged(delta))
    .catch((err) => console.error('[idlix] onChanged:', err));
});

chrome.runtime.onInstalled.addListener(() => {
  ensureInit().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  ensureInit().catch(() => {});
});

ensureInit().catch((err) => console.error('[idlix] init:', err));
