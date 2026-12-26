// Parser playlist HLS yang dipakai server streaming IDLIX.
// Playlist di server ini memakai nama file menyamar (.json/.css/.png) tapi isinya HLS biasa.

/** Uraikan daftar atribut seperti `BANDWIDTH=123,NAME="1080p",CODECS="avc1,mp4a"`. */
export function parseAttributes(input) {
  const out = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/gi;
  let m;
  while ((m = re.exec(input))) {
    const key = m[1].toUpperCase();
    out[key] = m[3] !== undefined ? m[3] : m[2];
  }
  return out;
}

/** Tambahkan query token (mis. `?t=...&pm=browser`) kalau URL belum punya query. */
export function appendQuery(url, query) {
  if (!query || query === '?') return url;
  if (url.includes('?')) return url;
  return url + (query.startsWith('?') ? query : '?' + query);
}

/** Ganti seluruh query pada URL dengan query token terbaru. */
export function swapQuery(url, query) {
  const u = new URL(url);
  u.search = query && query !== '?' ? (query.startsWith('?') ? query.slice(1) : query) : '';
  return u.href;
}

/** Ambil tinggi (piksel) dari atribut RESOLUTION atau NAME (`720p`, `1080p`). */
export function heightOfAttributes(attrs) {
  if (attrs.RESOLUTION) {
    const m = /^(\d+)x(\d+)$/i.exec(String(attrs.RESOLUTION).trim());
    if (m) return Number(m[2]) || 0;
  }
  if (attrs.NAME) {
    const m = /(\d{3,4})p/i.exec(String(attrs.NAME));
    if (m) return Number(m[1]) || 0;
  }
  return 0;
}

/**
 * Uraikan master playlist.
 * @returns {{variants: Array, audio: Array}}
 */
export function parseMaster(text, masterUrl) {
  const master = new URL(masterUrl);
  const tokenQuery = master.search;
  const lines = String(text || '').split(/\r?\n/);
  const variants = [];
  const audio = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
      let uri = null;
      for (let j = i + 1; j < lines.length; j++) {
        const l = lines[j].trim();
        if (!l) continue;
        if (l.startsWith('#')) continue;
        uri = l;
        i = j;
        break;
      }
      if (!uri) continue;
      const abs = new URL(uri, masterUrl).href;
      const height = heightOfAttributes(attrs);
      variants.push({
        uri: abs,
        url: appendQuery(abs, tokenQuery),
        height,
        width: attrs.RESOLUTION ? Number(String(attrs.RESOLUTION).split('x')[0]) || 0 : 0,
        bandwidth: Number(attrs.BANDWIDTH) || 0,
        averageBandwidth: Number(attrs['AVERAGE-BANDWIDTH']) || 0,
        codecs: attrs.CODECS || '',
        name: attrs.NAME || '',
        audioGroup: attrs.AUDIO || '',
      });
    } else if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
      if (String(attrs.TYPE || '').toUpperCase() !== 'AUDIO') continue;
      const abs = attrs.URI ? new URL(attrs.URI, masterUrl).href : null;
      audio.push({
        uri: abs,
        url: abs ? appendQuery(abs, tokenQuery) : null,
        groupId: attrs['GROUP-ID'] || '',
        name: attrs.NAME || '',
        lang: attrs.LANGUAGE || '',
        isDefault: String(attrs.DEFAULT || '').toUpperCase() === 'YES',
      });
    }
  }
  return { variants, audio };
}

/**
 * Pilih varian sesuai tinggi yang diminta. Kalau tinggi tidak dikenal (mis. master film lama
 * tanpa RESOLUTION), pakai bandwidth sebagai perkiraan.
 */
export function chooseVariant(variants, wantedHeight) {
  if (!variants || !variants.length) return null;
  if (variants.length === 1) return variants[0];
  const cap = Number(wantedHeight) > 0 ? Number(wantedHeight) : 1080;
  const withHeight = variants.filter((v) => v.height > 0);

  if (!withHeight.length) {
    // Tidak ada info resolusi sama sekali: pilih bitrate tertinggi (atau terendah kalau cap kecil).
    const sorted = variants.slice().sort((a, b) => b.bandwidth - a.bandwidth);
    return cap >= 1000 ? sorted[0] : sorted[sorted.length - 1];
  }

  const eligible = withHeight.filter((v) => v.height <= cap);
  if (eligible.length) {
    const exact = eligible.find((v) => v.height === cap);
    if (exact) return exact;
    return eligible.slice().sort((a, b) => b.height - a.height)[0];
  }
  // Semua varian lebih tinggi dari cap: pilih yang paling rendah.
  return withHeight.slice().sort((a, b) => a.height - b.height)[0];
}

function resolveResource(raw, baseUrl, tokenQuery) {
  const abs = new URL(raw, baseUrl);
  if (abs.search) return abs.href;
  return appendQuery(abs.href, tokenQuery || new URL(baseUrl).search);
}

/**
 * Uraikan media playlist (varian atau audio).
 * @returns {{segments: Array<{url:string,duration:number,index:number}>, mapUrl: string|null, isFmp4: boolean, totalDuration: number}}
 */
export function parseMediaPlaylist(text, playlistUrl, tokenQuery) {
  const query = tokenQuery !== undefined ? tokenQuery : new URL(playlistUrl).search;
  const lines = String(text || '').split(/\r?\n/);
  const segments = [];
  let mapUrl = null;
  let totalDuration = 0;
  let pendingDuration = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-KEY:') && parseAttributes(line.slice(11)).METHOD !== 'NONE') {
      throw Error('Media terenkripsi tidak didukung.');
    }
    if (/^#EXT-X-(BYTERANGE|DISCONTINUITY|GAP)(:|$)/.test(line)) {
      throw Error('Format segmen ini belum didukung.');
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI) mapUrl = resolveResource(attrs.URI, playlistUrl, query);
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const dur = parseFloat(line.slice('#EXTINF:'.length).split(',')[0]);
      pendingDuration = Number.isFinite(dur) && dur > 0 ? dur : 0;
      continue;
    }
    if (line.startsWith('#')) continue;
    const duration = pendingDuration === null ? 0 : pendingDuration;
    pendingDuration = null;
    segments.push({
      url: resolveResource(line, playlistUrl, query),
      duration,
      index: segments.length,
    });
    totalDuration += duration;
  }

  return { segments, mapUrl, isFmp4: !!mapUrl, totalDuration };
}
