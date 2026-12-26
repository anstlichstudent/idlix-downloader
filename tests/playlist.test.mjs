import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMaster, parseMediaPlaylist, chooseVariant, swapQuery, parseAttributes, appendQuery } from '../src/lib/playlist.js';

const MASTER_EPISODE = `#EXTM3U
## Generated with shaka-packager
#EXT-X-INDEPENDENT-SEGMENTS

#EXT-X-MEDIA:TYPE=AUDIO,URI="/v/z7/7v3Qp1pECFWK/p/vmxixmcoc/data-648733.json",GROUP-ID="audio",NAME="audio",DEFAULT=NO,AUTOSELECT=YES,CHANNELS="2"

#EXT-X-STREAM-INF:BANDWIDTH=5852713,AVERAGE-BANDWIDTH=2796577,CODECS="avc1.640029,mp4a.40.2",RESOLUTION=1920x1080,FRAME-RATE=23.976,VIDEO-RANGE=SDR,AUDIO="audio",CLOSED-CAPTIONS=NONE
/v/z7/7v3Qp1pECFWK/p/vmxixmcoc/data-526948.json
#EXT-X-STREAM-INF:BANDWIDTH=2644283,AVERAGE-BANDWIDTH=1510316,CODECS="avc1.640029,mp4a.40.2",RESOLUTION=1280x720,FRAME-RATE=23.976,VIDEO-RANGE=SDR,AUDIO="audio",CLOSED-CAPTIONS=NONE
/v/z7/7v3Qp1pECFWK/p/vmxixmcoc/data-227688.json
`;

const MASTER_MOVIE = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=3500000,NAME="720p"
data-525754.json
#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=5800000,NAME="1080p",CODECS="avc1.640028,mp4a.40.2"
data-738430.json
`;

const EP_MASTER_URL = 'https://e2e.majorplay.net/v/z7/7v3Qp1pECFWK/config-189113.json?t=c2_4%2Fv%2Fz7%2Fabc&pm=browser';
const MOVIE_MASTER_URL = 'https://e2e.majorplay.net/v/56e4/config-236015.json?t=c2_4%2Fv%2F56e4&pm=browser';

test('parseAttributes membaca nilai ber-quote dan tanpa quote', () => {
  const a = parseAttributes('BANDWIDTH=5852713,CODECS="avc1.640029,mp4a.40.2",RESOLUTION=1920x1080,NAME="1080p"');
  assert.equal(a.BANDWIDTH, '5852713');
  assert.equal(a.CODECS, 'avc1.640029,mp4a.40.2');
  assert.equal(a.RESOLUTION, '1920x1080');
  assert.equal(a.NAME, '1080p');
});

test('parseMaster episode: 2 varian, audio rendition, query token dipertahankan', () => {
  const m = parseMaster(MASTER_EPISODE, EP_MASTER_URL);
  assert.equal(m.variants.length, 2);
  assert.equal(m.variants[0].height, 1080);
  assert.equal(m.variants[1].height, 720);
  assert.equal(m.variants[0].averageBandwidth, 2796577);
  assert.equal(m.variants[0].audioGroup, 'audio');
  assert.ok(m.variants[0].url.startsWith('https://e2e.majorplay.net/v/z7/7v3Qp1pECFWK/p/vmxixmcoc/data-526948.json?t='));
  assert.ok(m.variants[0].url.endsWith('&pm=browser'));
  assert.equal(m.audio.length, 1);
  assert.ok(m.audio[0].url.includes('data-648733.json?t='));
  assert.equal(m.audio[0].isDefault, false);
});

test('parseMaster film: NAME dipakai saat RESOLUTION tidak ada, URI relatif diselesaikan', () => {
  const m = parseMaster(MASTER_MOVIE, MOVIE_MASTER_URL);
  assert.equal(m.variants.length, 2);
  assert.equal(m.variants[0].height, 720);
  assert.equal(m.variants[1].height, 1080);
  assert.equal(m.variants[1].url, 'https://e2e.majorplay.net/v/56e4/data-738430.json?t=c2_4%2Fv%2F56e4&pm=browser');
  assert.equal(m.audio.length, 0);
});

test('chooseVariant memilih sesuai tinggi dan menghormati batas', () => {
  const ep = parseMaster(MASTER_EPISODE, EP_MASTER_URL);
  assert.equal(chooseVariant(ep.variants, 1080).height, 1080);
  assert.equal(chooseVariant(ep.variants, 720).height, 720);
  assert.equal(chooseVariant(ep.variants, 2160).height, 1080);
  assert.equal(chooseVariant(ep.variants, 480).height, 720);
  const movie = parseMaster(MASTER_MOVIE, MOVIE_MASTER_URL);
  assert.equal(chooseVariant(movie.variants, 1080).height, 1080);
  assert.equal(chooseVariant(movie.variants, 720).height, 720);
});

test('parseMediaPlaylist fMP4: EXT-X-MAP, segmen absolut, total durasi, token ditempel', () => {
  const url = 'https://e2e.majorplay.net/v/z7/7v3Qp1pECFWK/p/vmxixmcoc/data-526948.json?t=TOKEN&pm=browser';
  const text = `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-TARGETDURATION:7
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-MAP:URI="https://g7.akademivo.website/v/z7/7v3Qp1pECFWK/p/vmxixmcoc/files/intro.html"
#EXTINF:6.006,
https://g7.aspireheightsacademy.digital/v/z7/7v3Qp1pECFWK/p/vmxixmcoc/files/icon-1.png
#EXTINF:5.994,
https://g7.edubambu.store/v/z7/7v3Qp1pECFWK/p/vmxixmcoc/files/photo-2.jpg
`;
  const pl = parseMediaPlaylist(text, url, '?t=TOKEN&pm=browser');
  assert.equal(pl.isFmp4, true);
  assert.equal(pl.mapUrl, 'https://g7.akademivo.website/v/z7/7v3Qp1pECFWK/p/vmxixmcoc/files/intro.html?t=TOKEN&pm=browser');
  assert.equal(pl.segments.length, 2);
  assert.equal(pl.segments[0].url, 'https://g7.aspireheightsacademy.digital/v/z7/7v3Qp1pECFWK/p/vmxixmcoc/files/icon-1.png?t=TOKEN&pm=browser');
  assert.ok(Math.abs(pl.totalDuration - 12.0) < 1e-6);
  assert.equal(pl.segments[1].index, 1);
});

test('parseMediaPlaylist TS (film): tanpa MAP, URL sudah ber-query tidak ditempeli lagi', () => {
  const url = 'https://e2e.majorplay.net/v/56e4/data-738430.json?t=TOKEN&pm=browser';
  const text = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:3
#EXTINF:2.002133,
https://g4.akademivo.website/v/56e4/files/style-0.css
#EXTINF:2.002133,
https://z4.aspireheightsacademy.digital/v/56e4/files/icon-1.png?already=1
#EXTINF:2.000000,
files/relative-2.png
`;
  const pl = parseMediaPlaylist(text, url, '?t=TOKEN&pm=browser');
  assert.equal(pl.isFmp4, false);
  assert.equal(pl.mapUrl, null);
  assert.equal(pl.segments.length, 3);
  assert.equal(pl.segments[0].url, 'https://g4.akademivo.website/v/56e4/files/style-0.css?t=TOKEN&pm=browser');
  assert.equal(pl.segments[1].url, 'https://z4.aspireheightsacademy.digital/v/56e4/files/icon-1.png?already=1');
  assert.equal(pl.segments[2].url, 'https://e2e.majorplay.net/v/56e4/files/relative-2.png?t=TOKEN&pm=browser');
  assert.ok(Math.abs(pl.totalDuration - 6.004266) < 1e-6);
});

test('swapQuery mengganti token lama dengan token baru', () => {
  const oldUrl = 'https://g4.akademivo.website/v/56e4/files/style-0.css?t=LAMA&pm=browser';
  assert.equal(swapQuery(oldUrl, '?t=BARU&pm=browser'), 'https://g4.akademivo.website/v/56e4/files/style-0.css?t=BARU&pm=browser');
  assert.equal(appendQuery('https://x/y', '?t=1'), 'https://x/y?t=1');
  assert.equal(appendQuery('https://x/y?a=1', '?t=2'), 'https://x/y?a=1');
});
