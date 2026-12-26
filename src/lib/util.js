// Utilitas umum: nama berkas, format angka, dan pesan kesalahan server.

/**
 * Ubah judul dari server (mis. `Dune.Part.Two.2024.1080p...FLUX.mkv`) jadi nama dasar berkas.
 * - Ekstensi asli dibuang (hasil akhirnya selalu .mp4).
 * - Penanda resolusi (1080p/720p) disesuaikan dengan kualitas yang dipilih.
 * - Karakter yang ilegal di Windows diganti.
 */
export function sanitizeBaseName(title, height) {
  let s = String(title || '').trim();
  s = s.replace(/\.(mkv|mp4|m4v|ts|mov|avi)$/i, '');
  if (height) {
    s = s.replace(/(^|[^A-Za-z0-9])(\d{3,4})p(?=$|[^A-Za-z0-9])/i, (m, pre) => `${pre}${height}p`);
  }
  s = s.replace(/[\u0000-\u001f\u007f]/g, '');
  s = s.replace(/\s*:\s*/g, ' - ');
  s = s.replace(/[<>:"/\\|?*]/g, '_');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/[. ]+$/g, '');
  if (s.length > 160) s = s.slice(0, 160).replace(/[. ]+$/g, '');
  return s || 'IDLIX Video';
}

export function estimateBytesFromBandwidth(bitsPerSecond, seconds) {
  const bps = Number(bitsPerSecond) || 0;
  const dur = Number(seconds) || 0;
  if (bps <= 0 || dur <= 0) return 0;
  return Math.round((bps / 8) * dur);
}

/** Format ukuran berkas, mis. `1,25 GB`. */
export function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  const digits = i === 0 ? 0 : v >= 100 ? 0 : v >= 10 ? 1 : 2;
  return v.toFixed(digits).replace('.', ',') + ' ' + units[i];
}

/** Format durasi/ETA, mis. `1 j 12 m` atau `3 m 20 dtk`. */
export function formatEta(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s >= 3600) {
    const h = Math.floor(s / 3600);
    const m = Math.round((s % 3600) / 60);
    return `${h} j ${m} m`;
  }
  if (s >= 60) {
    const m = Math.floor(s / 60);
    return `${m} m ${s % 60} dtk`;
  }
  return `${s} dtk`;
}

export function formatClock(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

/**
 * Ubah respons error API IDLIX menjadi pesan berbahasa Indonesia yang bisa dimengerti.
 * @param {any} payload isi JSON (atau {code,error,message,scope,retryAfter})
 * @param {number} status status HTTP
 */
export function mapApiError(payload, status) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const code = String(p.code || p.errorCode || '').toUpperCase();
  const msg = String(p.error || p.message || (typeof payload === 'string' ? payload : '') || '');
  const all = `${code} ${msg}`.toUpperCase();
  const scope = String(p.scope || '').toLowerCase();
  const retry = Number(p.retryAfter || p.retry_after || 0);

  let suffix = '';
  if (retry > 0) {
    suffix = retry >= 60 ? ` Coba lagi dalam ${Math.ceil(retry / 60)} menit.` : ` Coba lagi dalam ${Math.ceil(retry)} detik.`;
  }

  if (/ACCESS TOKEN|TOKEN REQUIRED|UNAUTH|NOT LOGGED|LOGIN REQUIRED/.test(all)) {
    return 'Kamu belum login di IDLIX (atau sesi login sudah habis). Buka IDLIX, login dulu, lalu coba lagi.';
  }

  if (/TITLE[_ ]?LIMIT|BATAS|LIMIT/.test(all) && /(TITLE|JUDUL|GUEST|TAMU|DAILY|HARIAN|NETWORK|JARINGAN|HOUR|JAM)/.test(all + ' ' + scope)) {
    let base = 'Batas judul tercapai.';
    if (scope === 'guest' || /GUEST|TAMU/.test(all)) base = 'Batas tamu tercapai. Login ke IDLIX agar batasnya lebih besar.';
    else if (scope === 'network' || /NETWORK|JARINGAN/.test(all)) base = 'Terlalu banyak judul dibuka dari jaringan ini.';
    else if (scope === 'account_daily' || /DAILY|HARIAN/.test(all)) base = 'Batas judul harian akunmu tercapai.';
    else if (scope === 'title' || /HOUR|JAM/.test(all)) base = 'Kamu sudah membuka banyak judul dalam satu jam ini.';
    return base + suffix;
  }

  if (/REDEEM_CAP|CAP_EXCEEDED/.test(all)) return 'Sesi pemutaran sudah mencapai batas. Tutup pemutar di IDLIX lalu coba lagi.';
  if (/REDEEM_RATE|RATE_LIMITED/.test(all)) return 'Terlalu sering memulai pemutaran. Tunggu sebentar lalu coba lagi.';
  if (/CLAIM_EXPIRED|EXPIRED/.test(all)) return 'Sesi pemutaran kedaluwarsa. Coba lagi.';

  if (msg) return msg + suffix;
  if (status) return `Server membalas dengan kode ${status}.` + suffix;
  return 'Terjadi kesalahan yang tidak diketahui.' + suffix;
}

/** Ambil teks kesalahan dari error apa pun. */
export function errorMessage(err) {
  if (!err) return 'Terjadi kesalahan yang tidak diketahui.';
  if (typeof err === 'string') return err;
  if (err.message) return err.message;
  return String(err);
}
