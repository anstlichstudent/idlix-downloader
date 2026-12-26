// Content script: membaca info halaman IDLIX (film / episode / series) lewat API situs,
// memakai cookie login yang sama dengan halaman. Juga dipakai sebagai proxy API same-origin
// oleh service worker (supaya header Origin/Referer & cookie persis seperti halaman IDLIX).

(() => {
  const VERSION = chrome.runtime.getManifest().version;
  try {
    if (globalThis.__idlixDownloaderContentVersion === VERSION) return;
    globalThis.__idlixDownloaderContentVersion = VERSION;
  } catch (e) {
    /* lanjut */
  }

  async function api(path) {
    const res = await fetch(path, {
      signal: AbortSignal.timeout(20000),
      redirect: 'error',
      credentials: 'include',
      headers: { accept: 'application/json' },
      cache: 'no-store',
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (e) {
      /* bukan JSON */
    }
    return { ok: res.ok, status: res.status, data, text: text.slice(0, 500) };
  }

  function parseUrl() {
    const u = new URL(location.href);
    let m;
    if ((m = /^\/movie\/([^/]+)\/?$/.exec(u.pathname))) {
      return { type: 'movie', slug: decodeURIComponent(m[1]) };
    }
    if ((m = /^\/series\/([^/]+)\/season\/(\d+)\/episode\/(\d+)\/?$/.exec(u.pathname))) {
      return { type: 'episode', slug: decodeURIComponent(m[1]), season: Number(m[2]), episode: Number(m[3]) };
    }
    if ((m = /^\/series\/([^/]+)\/?$/.exec(u.pathname))) {
      return { type: 'series', slug: decodeURIComponent(m[1]) };
    }
    return { type: 'other' };
  }

  function errText(r, fallback) {
    if (r && r.status === 404) return fallback;
    if (r && r.data && (r.data.error || r.data.message)) return String(r.data.error || r.data.message);
    return fallback;
  }

  async function getPageInfo() {
    const p = parseUrl();
    const base = { origin: location.origin, url: location.href, slug: p.slug || null };

    if (p.type === 'movie') {
      const r = await api('/api/movies/' + encodeURIComponent(p.slug));
      if (!r.ok || !r.data || !r.data.id) {
        return { ...base, kind: 'movie', error: errText(r, 'Film tidak ditemukan.') };
      }
      const d = r.data;
      const year = d.releaseDate ? String(d.releaseDate).slice(0, 4) : '';
      return {
        ...base,
        kind: 'movie',
        artwork: d.backdropPath || d.posterPath,
        rating: d.voteAverage,
        contentType: 'movie',
        contentId: d.id,
        title: d.title || p.slug,
        year,
        runtime: Number(d.runtime) || 0,
        quality: d.quality || '',
        displayTitle: `${d.title || p.slug}${year ? ` (${year})` : ''}`,
      };
    }

    if (p.type === 'episode') {
      const r = await api(`/api/series/${encodeURIComponent(p.slug)}/season/${p.season}/episode/${p.episode}`);
      if (!r.ok || !r.data || !r.data.episode || !r.data.series) {
        return { ...base, kind: 'episode', error: errText(r, 'Episode tidak ditemukan.') };
      }
      const s = r.data.series;
      const e = r.data.episode;
      const se = r.data.season || {};
      const seasonNumber = Number(se.seasonNumber) || p.season;
      const episodeNumber = Number(e.episodeNumber) || p.episode;
      const seriesTitle = s.title || p.slug;
      return {
        ...base,
        kind: 'episode',
        artwork: e.stillPath || s.backdropPath || s.posterPath,
        rating: e.voteAverage,
        contentType: 'episode',
        contentId: e.id,
        seriesSlug: s.slug || p.slug,
        seriesTitle,
        seasonNumber,
        episodeNumber,
        episodeName: e.name || '',
        runtime: Number(e.runtime) || 0,
        quality: e.quality || '',
        displayTitle: `${seriesTitle} S${seasonNumber}E${episodeNumber}${e.name ? ': ' + e.name : ''}`,
      };
    }

    if (p.type === 'series') {
      const r = await api('/api/series/' + encodeURIComponent(p.slug));
      if (!r.ok || !r.data || !r.data.title) {
        return { ...base, kind: 'series', error: errText(r, 'Series tidak ditemukan.') };
      }
      const d = r.data;
      const rawSeasons = Array.isArray(d.seasons) ? d.seasons : [];
      const seasons = rawSeasons
        .map((s) => ({
          id: s.id || null,
          seasonNumber: Number(s.seasonNumber),
          name: s.name || `Season ${s.seasonNumber}`,
          episodeCount: Number(s.episodeCount) || 0,
        }))
        .filter((s) => Number.isFinite(s.seasonNumber))
        .sort((a, b) => a.seasonNumber - b.seasonNumber);
      const def = rawSeasons.find((s) => s.id === d.defaultSeason) || rawSeasons[0] || null;
      return {
        ...base,
        kind: 'series',
        artwork: d.backdropPath || d.posterPath,
        rating: d.voteAverage,
        contentType: 'episode',
        seriesSlug: d.slug || p.slug,
        seriesTitle: d.title,
        seasons,
        defaultSeasonNumber: def ? Number(def.seasonNumber) : seasons.length ? seasons[0].seasonNumber : 1,
        displayTitle: d.title,
      };
    }

    return { ...base, kind: 'other' };
  }

  async function getSeason(slug, seasonNumber) {
    const r = await api(`/api/series/${encodeURIComponent(slug)}/season/${Number(seasonNumber)}`);
    if (!r.ok || !r.data || !r.data.season) {
      return { ok: false, error: errText(r, 'Daftar episode tidak bisa dimuat.') };
    }
    const eps = (r.data.season.episodes || [])
      .map((e) => ({
        episodeNumber: Number(e.episodeNumber),
        id: e.id,
        name: e.name || '',
        runtime: Number(e.runtime) || 0,
      }))
      .filter((e) => Number.isFinite(e.episodeNumber))
      .sort((a, b) => a.episodeNumber - b.episodeNumber);
    return {
      ok: true,
      seasonNumber: Number(r.data.season.seasonNumber) || Number(seasonNumber),
      seriesTitle: (r.data.series && r.data.series.title) || '',
      episodes: eps,
    };
  }

  async function proxyFetch({ origin, path, method = 'GET', body }) {
    if (origin !== location.origin || !path.startsWith('/api/watch/') ||
        new URL(path,location.origin).origin !== origin) throw Error('Tujuan API tidak valid.');
    const res = await fetch(path, {
      signal: AbortSignal.timeout(20000),
      redirect: 'error',
      method,
      credentials: 'include',
      headers: {
        accept: '*/*',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (e) {
      /* bukan JSON */
    }
    return { ok: res.ok, status: res.status, data, text: text.slice(0, 1500) };
  }

  function handleContentMessage(msg) {
    if (msg.type === 'GET_PAGE') {
      return getPageInfo().catch((e) => ({
        kind: 'other',
        origin: location.origin,
        url: location.href,
        error: String((e && e.message) || e),
      }));
    }
    if (msg.type === 'GET_SEASON') {
      return getSeason(msg.slug, msg.seasonNumber).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
    }
    if (msg.type === 'API_PROXY') {
      return proxyFetch(msg).catch((e) => ({ ok: false, status: 0, networkError: true, text: String((e && e.message) || e) }));
    }
    return null;
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.target !== 'content' || sender.id !== chrome.runtime.id) return;
    const p = handleContentMessage(msg);
    if (!p) return;
    p.then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  });

})();
