import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeBaseName,
  estimateBytesFromBandwidth,
  formatBytes,
  formatEta,
  formatClock,
  mapApiError,
} from '../src/lib/util.js';

test('sanitizeBaseName: ekstensi server dibuang, resolusi disesuaikan, karakter ilegal diganti', () => {
  const movie = 'Dune.Part.Two.2024.1080p.AMZN.WEB-DL.DDP5.1.Atmos.H.264-FLUX.mkv';
  assert.equal(sanitizeBaseName(movie, 1080), 'Dune.Part.Two.2024.1080p.AMZN.WEB-DL.DDP5.1.Atmos.H.264-FLUX');
  assert.equal(sanitizeBaseName(movie, 720), 'Dune.Part.Two.2024.720p.AMZN.WEB-DL.DDP5.1.Atmos.H.264-FLUX');

  const episode = 'Tantara.2026.S01E01.Once.Upon.a.Time.in.Haju.1.1080p.NF.WEB-DL.DDP5.1.Atmos.H.264-EQRTZ';
  assert.equal(sanitizeBaseName(episode, 1080), episode);

  assert.equal(sanitizeBaseName('Film: Bagian <1> / "Uji"?', 1080), 'Film - Bagian _1_ _ _Uji__');
  assert.equal(sanitizeBaseName('  ', 1080), 'IDLIX Video');
  assert.equal(sanitizeBaseName('Judul.1080p.BluRay', 1080), 'Judul.1080p.BluRay');
  assert.equal(sanitizeBaseName('Judul 1920x1080p', 720), 'Judul 1920x1080p');
});

test('estimasi & format angka', () => {
  assert.equal(estimateBytesFromBandwidth(2796577, 2743), Math.round((2796577 / 8) * 2743));
  assert.equal(estimateBytesFromBandwidth(0, 100), 0);
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1,50 KB');
  assert.equal(formatBytes(1024 * 1024 * 1.25), '1,25 MB');
  assert.equal(formatBytes(1024 ** 3 * 2.35), '2,35 GB');
  assert.equal(formatEta(0), '0 dtk');
  assert.equal(formatEta(45), '45 dtk');
  assert.equal(formatEta(200), '3 m 20 dtk');
  assert.equal(formatEta(3720), '1 j 2 m');
  assert.equal(formatClock(65), '01:05');
});

test('mapApiError: pesan error server dimengerti pengguna', () => {
  assert.match(mapApiError({ error: 'Access token required' }, 401), /belum login/i);
  assert.match(mapApiError({ code: 'PLAYBACK_TITLE_LIMIT', scope: 'account_daily' }, 429), /harian/i);
  assert.match(mapApiError({ code: 'PLAYBACK_TITLE_LIMIT', scope: 'guest', retryAfter: 120 }, 429), /Batas tamu.*2 menit/);
  assert.match(mapApiError({ code: 'PLAYBACK_TITLE_LIMIT', scope: 'network' }, 429), /jaringan/i);
  assert.match(mapApiError({ code: 'PLAYBACK_TITLE_LIMIT', scope: 'title', retryAfter: 30 }, 429), /satu jam.*30 detik/);
  assert.match(mapApiError({ code: 'redeem_cap_exceeded' }, 409), /batas/i);
  assert.match(mapApiError({ code: 'redeem_rate_limited' }, 429), /Terlalu sering/i);
  assert.match(mapApiError({ code: 'claim_expired' }, 410), /kedaluwarsa/i);
  assert.equal(mapApiError({ message: 'Judul tidak ditemukan' }, 404), 'Judul tidak ditemukan');
  assert.equal(mapApiError(null, 500), 'Server membalas dengan kode 500.');
  assert.equal(mapApiError({}, 0), 'Terjadi kesalahan yang tidak diketahui.');
});
