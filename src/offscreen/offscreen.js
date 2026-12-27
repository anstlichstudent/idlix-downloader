// Dokumen offscreen: mesin unduhan.
// Alur: play-info (gate 15 dtk) -> claim -> redeem -> playlist HLS -> unduh segmen -> gabung MP4
// (MPEG-TS lewat mux.js, atau fMP4 video+audio digabung manual) -> OPFS sementara -> Chrome Downloads.

import { parseMaster, parseMediaPlaylist, chooseVariant, swapQuery } from '../lib/playlist.js';
import { buildFmp4Init, patchFragment, looksLikeFmp4, patchInitDuration } from '../lib/boxes.js';
import { sanitizeBaseName, estimateBytesFromBandwidth, mapApiError, errorMessage } from '../lib/util.js';

import { flatMp4 } from '../lib/flat.js';
const CONCURRENCY = 4;
const REFRESH_MARGIN_MS = 150000; // refresh token ~2,5 menit sebelum kedaluwarsa
const SEG_TIMEOUT_MS = 45000;

class JobError extends Error {}

/** @type {{id: string, ac: AbortController}|null} */
let job = null;
/** @type {Map<string, {videoUrl: string, vttUrl: string|null, tmpVideo: string, tmpVtt: string|null}>} */
const saved = new Map();

// ---------------------------------------------------------------------------
// Listener pesan
// ---------------------------------------------------------------------------

const engineId = crypto.randomUUID();
window.addEventListener('pagehide', () => {
  if (job) postToBackground({ type: 'JOB_ERROR', id: job.id, error: 'Tab mesin unduhan ditutup. Klik "Coba lagi".' });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen' || sender.id !== chrome.runtime.id || sender.tab) return;
  switch (msg.type) {
    case 'PING':
      sendResponse({ ok: true, engineId, runningId: job ? job.id : null });
      return;
    case 'PROCESS':
      if (msg.engineId !== engineId) return;
      startJob(msg.item);
      sendResponse({ ok: true });
      return;
    case 'CANCEL':
      if (job && job.id === msg.id) job.ac.abort();
      sendResponse({ ok: true });
      return;
    case 'CLEANUP':
      cleanupSaved(msg.id).finally(() => sendResponse({ ok: true }));
      return true;
    default:
      sendResponse({ ok: false });
  }
});

function startJob(item) {
  if (job) {
    if (job.id === item.id) return;
    job.ac.abort();
  }
  const j = { id: item.id, ac: new AbortController() };
  job = j;
  runJob(item, j).catch((err) => console.error('[idlix] runJob:', err));
}

// ---------------------------------------------------------------------------
// Utilitas kecil
// ---------------------------------------------------------------------------

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const decodeText = (buf) => new TextDecoder('utf-8').decode(buf);

function abortError() {
  try {
    return new DOMException('Dibatalkan', 'AbortError');
  } catch (e) {
    const err = new Error('Dibatalkan');
    err.name = 'AbortError';
    return err;
  }
}

function isAbort(err, signal) {
  return !!signal.aborted || (err && err.name === 'AbortError');
}

function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function postToBackground(msg) {
  try {
    chrome.runtime.sendMessage({ target: 'background', ...msg }).catch(() => {});
  } catch (e) {
    /* service worker mungkin sedang bangun */
  }
}

// ---------------------------------------------------------------------------
// Jaringan
// ---------------------------------------------------------------------------

async function api(origin, method, path, body) {
  let res;
  try {
    res = await chrome.runtime.sendMessage({ target: 'background', type: 'API_FETCH', origin, method, path, body });
  } catch (e) {
    throw new JobError('Latar belakang tidak merespons: ' + errorMessage(e));
  }
  if (!res) throw new JobError('Latar belakang tidak merespons.');
  if (!res.ok && res.error) throw new JobError(res.error);
  if (res.networkError) throw new JobError('Tidak bisa terhubung ke server IDLIX. Periksa koneksi internet.');
  return res;
}

async function redeem(origin, path, pentos) {
  const r = await api(origin, 'POST', path, { claim: pentos.claim, mode: 'browser' });
  return r.data || null;
}

async function fetchOnce(url, signal, timeoutMs = SEG_TIMEOUT_MS) {
  const useAny = typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function';
  const s = useAny ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : signal;
  if (new URL(url).protocol !== 'https:') throw new JobError('Alamat media harus menggunakan HTTPS.');
  const res = await fetch(url, { signal: s, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
  if (!res.ok) {
    const err = new Error('HTTP ' + res.status);
    err.status = res.status;
    throw err;
  }
  return await res.arrayBuffer();
}

async function fetchBytes(url, signal, { retries = 2 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal.aborted) throw abortError();
    try {
      return await fetchOnce(url, signal);
    } catch (e) {
      if (isAbort(e, signal)) throw e;
      lastErr = e;
      if (attempt < retries) await abortableSleep(300 * (attempt + 1) + Math.random() * 200, signal);
    }
  }
  throw lastErr || new Error('Gagal mengunduh.');
}

function createTokenManager(session, update) {
  const state = {
    query: new URL(session.masterUrl).search,
    expiresAtMs: session.expiresAt ? session.expiresAt * 1000 : 0,
    lastRefreshAt: Date.now(),
    refreshing: null,
  };

  async function refresh(force) {
    if (state.refreshing) return state.refreshing;
    if (force && Date.now() - state.lastRefreshAt < 20000) return false;
    state.refreshing = (async () => {
      const r = await api(session.origin, 'POST', '/api/watch/session/refresh-claim', {
        renewalToken: session.renewalToken,
        progressToken: session.progressToken,
      });
      const d = r.data;
      if (!r.ok || !d || d.kind !== 'pentos') throw new JobError(mapApiError(d || r, r.status));
      const rd = await redeem(session.origin, '/api' + (d.redeemUrl || '/watch/session/redeem'), d);
      if (!rd || !rd.url) throw new JobError(mapApiError(rd || {}, 200));
      session.renewalToken = d.renewalToken || session.renewalToken;
      session.progressToken = d.progressToken || session.progressToken;
      state.query = new URL(rd.url).search;
      state.expiresAtMs = (Number(rd.expiresAt) || 0) * 1000;
      state.lastRefreshAt = Date.now();
      update({ expiresAt: Number(rd.expiresAt) || 0 });
      return true;
    })().finally(() => {
      state.refreshing = null;
    });
    return state.refreshing;
  }

  return {
    get query() {
      return state.query;
    },
    async ensureFresh() {
      if (!state.expiresAtMs) return;
      if (state.expiresAtMs - Date.now() > REFRESH_MARGIN_MS) return;
      try {
        await refresh(false);
      } catch (e) {
        // Kalau masih ada sisa waktu, lanjutkan dulu; refresh dicoba lagi di segmen berikutnya.
        if (state.expiresAtMs - Date.now() < 25000) throw e;
      }
    },
    refresh,
  };
}

async function fetchSegmentBytes(baseUrl, tm, signal) {
  try {
    await tm.ensureFresh();
  } catch (e) {
    if (isAbort(e, signal)) throw e;
    throw e instanceof JobError ? e : new JobError(errorMessage(e));
  }
  let queryUsed = tm.query;
  let url = swapQuery(baseUrl, queryUsed);
  let lastErr = null;
  for (let attempt = 0; attempt <= 3; attempt++) {
    if (signal.aborted) throw abortError();
    try {
      return await fetchOnce(url, signal);
    } catch (e) {
      if (isAbort(e, signal)) throw e;
      lastErr = e;
      if ((e.status === 401 || e.status === 403) && attempt < 2) {
        try {
          if (tm.query === queryUsed) {
            await tm.refresh(true);
            queryUsed = tm.query;
          }
          url = swapQuery(baseUrl, tm.query);
          continue;
        } catch (re) {
          throw re instanceof JobError ? re : new JobError(errorMessage(re));
        }
      }
      if (attempt < 3) await abortableSleep(400 * (attempt + 1) + Math.random() * 250, signal);
    }
  }
  const suffix = lastErr && lastErr.message ? ` (${lastErr.message})` : '';
  throw new JobError(`Gagal mengunduh segmen${suffix}. Periksa koneksi internet lalu coba lagi.`);
}

// ---------------------------------------------------------------------------
// Playlist & progres
// ---------------------------------------------------------------------------

async function loadStreams(session, quality, signal) {
  const masterText = decodeText(await fetchBytes(session.masterUrl, signal, { retries: 3 }));
  const master = parseMaster(masterText, session.masterUrl);
  if (!master.variants.length) throw new JobError('Daftar kualitas tidak ditemukan di server.');

  const variant = chooseVariant(master.variants, quality);
  if (variant.height > quality) throw new JobError('Kualitas yang diizinkan tidak tersedia.');
  const variantText = decodeText(await fetchBytes(variant.url, signal, { retries: 3 }));
  const videoPl = parseMediaPlaylist(variantText, variant.url, new URL(session.masterUrl).search);
  if (!videoPl.segments.length) throw new JobError('Daftar segmen video kosong.');

  let audioPl = null;
  if (master.audio.length) {
    const a = master.audio.find((x) => x.isDefault) || master.audio[0];
    if (a && a.url) {
      try {
        const at = decodeText(await fetchBytes(a.url, signal, { retries: 3 }));
        const apl = parseMediaPlaylist(at, a.url, new URL(session.masterUrl).search);
        if (apl.segments.length) audioPl = apl;
      } catch (e) {
        if (isAbort(e, signal)) throw e;
        throw new JobError('Daftar segmen audio gagal dimuat. Coba lagi.');
      }
    }
  }

  const mode = videoPl.isFmp4 ? 'fmp4' : 'ts';
  const useAudio = mode === 'fmp4' && audioPl;
  return {
    mode,
    segments: videoPl.segments,
    mapUrl: videoPl.mapUrl,
    audioSegments: useAudio ? audioPl.segments : null,
    audioMapUrl: useAudio ? audioPl.mapUrl : null,
    totalDuration: videoPl.totalDuration,
    estimateBps: variant.averageBandwidth || variant.bandwidth || 0,
    height: variant.height || quality,
    label: variant.height ? `${variant.height}p` : variant.name || `${quality}p`,
  };
}

function pickSubtitle(subs) {
  for (const s of subs || []) {
    if (!s || !s.path) continue;
    const lang = String(s.lang || '').toLowerCase();
    const label = String(s.label || '').toLowerCase();
    if (lang === 'id' || lang.startsWith('id-') || /indones/.test(label)) return s;
  }
  return null;
}

function createProgress(update, total, estInitial, durationSec) {
  let startTime = Date.now();
  let lastSent = 0;
  let lastBytes = 0;
  let lastTime = startTime;
  let speed = 0;
  let done = 0;
  let bytes = 0;

  function snapshot() {
    const now = Date.now();
    const dt = (now - lastTime) / 1000;
    if (dt > 0.25) {
      const inst = (bytes - lastBytes) / dt;
      speed = speed > 0 ? speed * 0.6 + inst * 0.4 : inst;
      lastBytes = bytes;
      lastTime = now;
    }
    let estTotal = estInitial;
    if (done >= total && total > 0) estTotal = bytes;
    else if (done >= 8) estTotal = Math.round(bytes + (bytes / done) * (total - done));
    const etaSec = speed > 0 && estTotal > bytes ? Math.round((estTotal - bytes) / speed) : 0;
    return {
      done,
      total,
      bytes: Math.round(bytes),
      percent: total ? Math.min(100, Math.round((done / total) * 100)) : 0,
      speed: Math.round(speed),
      etaSec,
      estTotalBytes: Math.max(0, Math.round(estTotal)),
      elapsedSec: Math.round((now - startTime) / 1000),
      durationSec: durationSec || 0,
    };
  }

  return {
    addBytes(n) {
      bytes += n;
    },
    setDone(d) {
      done = d;
    },
    tick(force) {
      const now = Date.now();
      if (!force && now - lastSent < 450) return;
      lastSent = now;
      update({ progress: snapshot() });
    },
    snapshot,
  };
}

// ---------------------------------------------------------------------------
// Pipeline unduh berurutan dengan prefetch paralel
// ---------------------------------------------------------------------------

function fetchOrdered(urls, { concurrency, signal, fetchOne }) {
  const pending = new Map();
  let nextStart = 0;
  let nextYield = 0;
  let stopped = false;

  const fill = () => {
    while (!stopped && pending.size < concurrency && nextStart < urls.length) {
      const i = nextStart++;
      const p = fetchOne(i, urls[i]);
      p.catch(() => {});
      pending.set(i, p);
    }
  };

  return {
    async *[Symbol.asyncIterator]() {
      fill();
      while (nextYield < urls.length) {
        const p = pending.get(nextYield);
        let data;
        try {
          data = await p;
        } catch (e) {
          stopped = true;
          if (signal.aborted || (e && e.name === 'AbortError')) throw abortError();
          throw e;
        }
        pending.delete(nextYield);
        const index = nextYield;
        nextYield++;
        fill();
        yield { index, data };
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Penggabungan media
// ---------------------------------------------------------------------------

async function downloadTs({ streams, tm, signal, writeOut, progress, total, firstBuf }) {
  const mux = globalThis.muxjs;
  if (!mux || !mux.mp4 || !mux.mp4.Transmuxer) throw new JobError('Komponen penggabung video (mux.js) tidak termuat.');

  const urls = streams.segments.map((s) => s.url);
  const durationSec = streams.totalDuration || 0;
  let outputs = [];
  const transmuxer = new mux.mp4.Transmuxer();
  transmuxer.on('data', (seg) => outputs.push(seg));
  let wroteInit = false;

  const gen = fetchOrdered(urls, {
    concurrency: CONCURRENCY,
    signal,
    fetchOne: (i, url) => (i === 0 && firstBuf ? Promise.resolve(firstBuf) : fetchSegmentBytes(url, tm, signal)),
  });

  for await (const { index, data } of gen) {
    const u8 = new Uint8Array(data);
    outputs = [];
    transmuxer.push(u8);
    transmuxer.flush();
    for (const out of outputs) {
      if (out.initSegment && !wroteInit) {
        await writeOut(patchInitDuration(out.initSegment, durationSec));
        wroteInit = true;
      }
      if (out.data && out.data.byteLength) await writeOut(out.data);
    }
    progress.addBytes(u8.byteLength);
    progress.setDone(index + 1);
    progress.tick(false);
  }

  if (!wroteInit) throw new JobError('Gagal membaca aliran video (format tidak dikenali).');
  progress.setDone(total);
  progress.tick(true);
}

async function downloadFmp4({ streams, tm, signal, writeOut, progress, total, firstBuf }) {
  if (!streams.mapUrl) throw new JobError('Init video fMP4 tidak ditemukan di playlist.');
  const vInit = new Uint8Array(await fetchSegmentBytes(streams.mapUrl, tm, signal));
  const useAudio = !!(streams.audioSegments && streams.audioMapUrl && streams.audioSegments.length);
  let initBytes;
  if (useAudio) {
    const aInit = new Uint8Array(await fetchSegmentBytes(streams.audioMapUrl, tm, signal));
    initBytes = buildFmp4Init(vInit, aInit);
  } else {
    initBytes = vInit;
  }
  initBytes = patchInitDuration(initBytes, streams.totalDuration || 0);
  await writeOut(initBytes);

  const vSegs = streams.segments;
  const aSegs = useAudio ? streams.audioSegments : [];
  const tasks = [];
  if (useAudio) {
    const m = Math.max(vSegs.length, aSegs.length);
    for (let i = 0; i < m; i++) {
      if (i < vSegs.length) tasks.push({ url: vSegs[i].url, track: 1, kind: 'v' });
      if (i < aSegs.length) tasks.push({ url: aSegs[i].url, track: 2, kind: 'a' });
    }
  } else {
    for (let i = 0; i < vSegs.length; i++) tasks.push({ url: vSegs[i].url, track: 1, kind: 'v' });
  }

  const urls = tasks.map((t) => t.url);
  let seq = 1;
  let videoDone = 0;
  const gen = fetchOrdered(urls, {
    concurrency: CONCURRENCY,
    signal,
    fetchOne: (i, url) => (i === 0 && firstBuf && tasks[0].kind === 'v' ? Promise.resolve(firstBuf) : fetchSegmentBytes(url, tm, signal)),
  });

  for await (const { index, data } of gen) {
    const task = tasks[index];
    const u8 = new Uint8Array(data);
    const patched = patchFragment(u8, { trackId: task.track, seq });
    seq = patched.seq;
    await writeOut(patched.bytes);
    progress.addBytes(u8.byteLength);
    if (task.kind === 'v') {
      videoDone++;
      progress.setDone(videoDone);
    }
    progress.tick(false);
  }

  progress.setDone(total);
  progress.tick(true);
}

// ---------------------------------------------------------------------------
// Pembersihan berkas sementara
// ---------------------------------------------------------------------------

async function cleanupSaved(id) {
  const entry = saved.get(id);
  if (!entry) return;
  saved.delete(id);
  try {
    if (entry.videoUrl) URL.revokeObjectURL(entry.videoUrl);
  } catch (e) {
    /* abaikan */
  }
  try {
    if (entry.vttUrl) URL.revokeObjectURL(entry.vttUrl);
  } catch (e) {
    /* abaikan */
  }
  try {
    const root = await navigator.storage.getDirectory();
    for (const name of [entry.tmpVideo, entry.tmpVtt]) {
      if (name) await root.removeEntry(name).catch(() => {});
    }
  } catch (e) {
    /* abaikan */
  }
}

// ---------------------------------------------------------------------------
// Pekerjaan utama satu item
// ---------------------------------------------------------------------------

async function runJob(item, j) {
  const { signal } = j.ac;
  const update = (patch) => postToBackground({ type: 'JOB_UPDATE', id: item.id, patch });
  const origin = item.origin;
  const tmpVideo = `idlix-tmp-${item.id}.mp4`;
  const tmpVtt = `idlix-tmp-${item.id}.vtt`;
  let root = null;
  let writer = null;
  let handedOff = false;

  try {
    // ---- 1. play-info -> gate -> claim -> redeem ----
    update({ status: 'resolving', phase: 'Menyiapkan sesi pemutaran…', gateEndsAt: null });
    const pi = await api(origin, 'GET', `/api/watch/play-info/${item.apiType}/${item.contentId}`);
    let pentos = null;
    const piData = pi.data;

    if (pi.ok && piData && piData.kind === 'gate') {
      const delay = clamp(Number(piData.unlockAt - piData.serverNow) || 0, 0, 30000);
      const waitMs = delay + 300;
      update({ status: 'gate', phase: 'Gate iklan (iklan dilewati)…', gateEndsAt: Date.now() + waitMs });
      await abortableSleep(waitMs, signal);

      for (let attempt = 0; attempt < 30; attempt++) {
        const c = await api(origin, 'POST', '/api/watch/session/claim', { gateToken: piData.gateToken });
        const d = c.data;
        if (c.ok && d && d.kind === 'pentos') {
          pentos = d;
          break;
        }
        if (c.ok && d && (d.kind === 'pending' || d.kind === 'wait')) {
          const wait = clamp((Number(d.remainingMs) || 1000) + 250, 250, 5000);
          update({ gateEndsAt: Date.now() + wait });
          await abortableSleep(wait, signal);
          continue;
        }
        throw new JobError(mapApiError(d || c, c.status));
      }
      if (!pentos) throw new JobError('Gate iklan tidak kunjung terbuka. Coba lagi.');
    } else if (pi.ok && piData && piData.kind === 'pentos') {
      pentos = piData;
    } else {
      throw new JobError(mapApiError(piData || {}, pi.status));
    }

    const maxHeight = Number(pentos.maxHeight) || 1080;
    const quality = Math.min(Number(item.quality) || 1080, maxHeight);
    const redeemPath = '/api' + (pentos.redeemUrl || '/watch/session/redeem');
    const rd = await redeem(origin, redeemPath, pentos);
    if (!rd || !rd.url) throw new JobError(mapApiError(rd || {}, 200));

    const session = {
      origin,
      title: pentos.title || item.title,
      renewalToken: pentos.renewalToken,
      progressToken: pentos.progressToken,
      expiresAt: Number(rd.expiresAt) || 0,
      masterUrl: rd.url,
      quality,
      subtitles: Array.isArray(rd.subtitles) ? rd.subtitles : [],
      durationSec: Number(pentos.durationSec) || 0,
    };

    update({status:'resolving', gateEndsAt:null, phase:'Membaca daftar segmen…'});
    const streams = await loadStreams(session, quality, signal);
    const baseName = sanitizeBaseName(session.title, streams.height);
    const fileName = baseName + '.mp4';
    update({ serverTitle: session.title, fileName, quality, gateEndsAt: null, phase: 'Membaca daftar segmen…' });

    // ---- 2. Playlist ----
    const duration = streams.totalDuration || session.durationSec;
    const estInitial = estimateBytesFromBandwidth(streams.estimateBps, duration);
    update({
      estimate: {
        bytes: estInitial,
        durationSec: duration,
        segments: streams.segments.length,
        height: streams.height,
        label: streams.label,
      },
      phase: 'Menyiapkan unduhan…',
    });

    // ---- 3. Subtitle (kalau ada) ----
    let vttText = null;
    const sub = pickSubtitle(session.subtitles);
    if (sub) {
      try {
        let subUrl;
        try {
          subUrl = new URL(sub.path, session.masterUrl).href;
        } catch (e) {
          subUrl = sub.path;
        }
        const buf = await fetchBytes(subUrl, signal, { retries: 1 });
        vttText = decodeText(buf);
      } catch (e) {
        if (isAbort(e, signal)) throw e;
        vttText = null;
      }
    }

    // ---- 4. Manajer token (refresh sebelum kedaluwarsa) ----
    const tm = createTokenManager(session, update);
    try {
      await tm.ensureFresh();
    } catch (e) {
      if (isAbort(e, signal)) throw e;
      throw e instanceof JobError ? e : new JobError(errorMessage(e));
    }

    // ---- 5. Siapkan berkas sementara ----
    root = await navigator.storage.getDirectory();
    // Only one job runs at once. Sweep leftovers after a browser crash or upgrade.
    for await (const name of root.keys()) {
      if (!/^idlix-tmp-[a-f0-9-]{36}\.(mp4|vtt)$/i.test(name)) continue;
      try {
        await root.removeEntry(name);
      } catch (e) {
        /* belum ada */
      }
    }
    const fh = await root.getFileHandle(tmpVideo, { create: true });
    writer = await fh.createWritable();
    const mp4 = flatMp4(chunk => writer.write(chunk));
    const writeOut = mp4.push;

    const total = streams.segments.length;
    const progress = createProgress(update, total, estInitial, duration);

    // Ambil segmen pertama untuk memastikan format (TS vs fMP4).
    let firstBuf;
    try {
      firstBuf = await fetchSegmentBytes(streams.segments[0].url, tm, signal);
    } catch (e) {
      if (isAbort(e, signal)) throw e;
      throw e instanceof JobError ? e : new JobError(errorMessage(e));
    }
    let mode = streams.mode;
    if (mode === 'ts' && looksLikeFmp4(new Uint8Array(firstBuf))) mode = 'fmp4';

    update({ status: 'downloading', phase: 'Mengunduh segmen…', gateEndsAt: null, progress: progress.snapshot() });
    progress.tick(true);

    if (mode === 'ts') {
      await downloadTs({ streams, tm, signal, writeOut, progress, total, firstBuf });
    } else {
      await downloadFmp4({ streams, tm, signal, writeOut, progress, total, firstBuf });
    }

    // ---- 6. Tutup berkas & serahkan ke Chrome Downloads ----
    update({ phase: 'Menyelesaikan berkas MP4…', progress: progress.snapshot() });
    const embedded = await mp4.finish(vttText);
    signal.throwIfAborted();
    await writer.close();
    writer = null;

    const file = await fh.getFile();
    const videoUrl = URL.createObjectURL(file);
    saved.set(item.id, { videoUrl, tmpVideo });
    update({ phase: 'Menyerahkan berkas ke Chrome Downloads…' });

    let res;
    try {
      res = await chrome.runtime.sendMessage({
        target: 'background',
        type: 'SAVE_FILE',
        id: item.id,
        url: videoUrl,
        filename: fileName,
        subtitleNote: embedded ? 'Subtitle Indonesia tergabung' : sub ? 'Subtitle gagal dimuat' : 'Subtitle Indonesia tidak tersedia',
      });
    } catch (e) {
      throw new JobError('Gagal menghubungi latar belakang: ' + errorMessage(e));
    }
    if (!res || !res.ok) throw new JobError((res && res.error) || 'Chrome Downloads tidak dapat menyimpan berkas.');
    handedOff = true;
  } catch (err) {
    if (writer) {
      try {
        await writer.abort();
      } catch (e) {
        /* abaikan */
      }
      writer = null;
    }
    if (!handedOff) {
      if (saved.has(item.id)) {
        await cleanupSaved(item.id);
      } else if (root) {
        for (const name of [tmpVideo, tmpVtt]) {
          try {
            await root.removeEntry(name);
          } catch (e) {
            /* abaikan */
          }
        }
      }
    }
    if (isAbort(err, signal)) {
      postToBackground({ type: 'JOB_CANCELED', id: item.id });
    } else {
      const message = err.name === 'QuotaExceededError'
        ? 'Ruang penyimpanan sementara tidak cukup. Kosongkan ruang lalu coba lagi.'
        : errorMessage(err);
      postToBackground({ type: 'JOB_ERROR', id: item.id, error: message });
    }
  } finally {
    if (job === j) job = null;
  }
}
