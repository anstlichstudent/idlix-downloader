import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  buildFmp4Init,
  patchFragment,
  listBoxes,
  findBoxPath,
  readU32,
  writeU32,
  makeBox,
  tkhdTrackIdOffset,
  tfhdTrackIdOffset,
  mfhdSeqOffset,
  sidxReferenceIdOffset,
  patchInitDuration,
  looksLikeFmp4,
} from '../src/lib/boxes.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const read = (name) => new Uint8Array(readFileSync(join(dir, name)));

test('buildFmp4Init: dua init (video+audio) digabung, track audio jadi id 2', () => {
  const videoInit = read('videoInit');
  const audioInit = read('audioInit');
  const out = buildFmp4Init(videoInit, audioInit);

  const top = listBoxes(out, 0, out.length);
  assert.deepEqual(top.map((b) => b.type), ['ftyp', 'moov']);
  assert.equal(top[0].size, 40, 'ftyp diambil dari init video');

  const moov = top[1];
  const kids = listBoxes(out, moov.dataStart, moov.end);
  const traks = kids.filter((k) => k.type === 'trak');
  assert.equal(traks.length, 2);

  const ids = traks.map((trak) => {
    const tkhd = findBoxPath(out, trak.dataStart, trak.end, ['tkhd']);
    return readU32(out, tkhdTrackIdOffset(out, tkhd));
  });
  assert.deepEqual(ids, [1, 2]);

  const hdlrs = traks.map((trak) => {
    const hdlr = findBoxPath(out, trak.dataStart, trak.end, ['mdia', 'hdlr']);
    return String.fromCharCode(out[hdlr.dataStart + 8], out[hdlr.dataStart + 9], out[hdlr.dataStart + 10], out[hdlr.dataStart + 11]);
  });
  assert.deepEqual(hdlrs, ['vide', 'soun']);

  const mvex = kids.find((k) => k.type === 'mvex');
  const trexIds = listBoxes(out, mvex.dataStart, mvex.end)
    .filter((k) => k.type === 'trex')
    .map((k) => readU32(out, k.dataStart + 4));
  assert.deepEqual(trexIds, [1, 2]);

  // Tanpa audio: init video dikembalikan apa adanya (salinan).
  const single = buildFmp4Init(videoInit, null);
  assert.equal(single.length, videoInit.length);
  assert.notEqual(single, videoInit);
});

test('patchFragment: tfhd/mfhd/sidx fragmen audio sintetis dipetakan ke track 2 & seq berlanjut', () => {
  const original = read('audioSeg0');
  const before = original.slice();
  const res = patchFragment(original, { trackId: 2, seq: 5 });

  // Buffer asli tidak diubah.
  assert.deepEqual(original, before);

  let seq = 5;
  let moofCount = 0;
  for (const box of listBoxes(res.bytes, 0, res.bytes.length)) {
    if (box.type === 'sidx') {
      assert.equal(readU32(res.bytes, sidxReferenceIdOffset(box)), 2);
      assert.equal(readU32(res.bytes, box.dataStart + 8), 44100, 'timescale tidak berubah');
    } else if (box.type === 'moof') {
      for (const child of listBoxes(res.bytes, box.dataStart, box.end)) {
        if (child.type === 'mfhd') {
          assert.equal(readU32(res.bytes, mfhdSeqOffset(child)), seq);
        } else if (child.type === 'traf') {
          for (const tc of listBoxes(res.bytes, child.dataStart, child.end)) {
            if (tc.type === 'tfhd') assert.equal(readU32(res.bytes, tfhdTrackIdOffset(tc)), 2);
          }
        }
      }
      seq++;
      moofCount++;
    }
  }
  assert.equal(moofCount, 7);
  assert.equal(res.seq, 5 + 7);
  assert.equal(res.bytes.length, original.length);
});

test('patchFragment: fragmen video tetap track 1 dengan nomor urut baru', () => {
  const videoSeg = read('videoSeg0');
  const res = patchFragment(videoSeg, { trackId: 1, seq: 12 });
  assert.equal(res.seq, 13);
  const moof = res.bytes && listBoxes(res.bytes, 0, res.bytes.length).find((b) => b.type === 'moof');
  assert.ok(moof);
  const mfhd = listBoxes(res.bytes, moof.dataStart, moof.end).find((b) => b.type === 'mfhd');
  assert.ok(mfhd);
  assert.equal(readU32(res.bytes, mfhdSeqOffset(mfhd)), 12);
  const traf = listBoxes(res.bytes, moof.dataStart, moof.end).find((b) => b.type === 'traf');
  const tfhd = listBoxes(res.bytes, traf.dataStart, traf.end).find((b) => b.type === 'tfhd');
  assert.equal(readU32(res.bytes, tfhdTrackIdOffset(tfhd)), 1);
});

test('patchInitDuration mengisi durasi mvhd, tkhd, mdhd, dan mehd', () => {
  const combined = buildFmp4Init(read('videoInit'), read('audioInit'));
  const out = patchInitDuration(combined, 2743);
  const moov = listBoxes(out, 0, out.length).find((b) => b.type === 'moov');
  const kids = listBoxes(out, moov.dataStart, moov.end);
  const mvhd = kids.find((k) => k.type === 'mvhd');
  assert.equal(readU32(out, mvhd.dataStart + 12), 11988, 'movie timescale');
  assert.equal(readU32(out, mvhd.dataStart + 16), Math.round(2743 * 11988));

  const traks = kids.filter((k) => k.type === 'trak');
  const expected = [
    { handler: 'vide', ts: 11988 },
    { handler: 'soun', ts: 44100 },
  ];
  traks.forEach((trak, i) => {
    const tkhd = findBoxPath(out, trak.dataStart, trak.end, ['tkhd']);
    assert.equal(readU32(out, tkhd.dataStart + 20), Math.round(2743 * 11988));
    const mdhd = findBoxPath(out, trak.dataStart, trak.end, ['mdia', 'mdhd']);
    assert.equal(readU32(out, mdhd.dataStart + 12), expected[i].ts);
    assert.equal(readU32(out, mdhd.dataStart + 16), Math.round(2743 * expected[i].ts));
  });

  const mvex = kids.find((k) => k.type === 'mvex');
  const mehd = listBoxes(out, mvex.dataStart, mvex.end).find((k) => k.type === 'mehd');
  assert.equal(readU32(out, mehd.dataStart + 4), Math.round(2743 * 11988));

  // Durasi 0 tidak mengubah apa pun.
  assert.deepEqual(patchInitDuration(combined, 0), combined);
});

test('looksLikeFmp4 membedakan TS (0x47) dan fMP4', () => {
  assert.equal(looksLikeFmp4(read('videoSeg0')), true);
  assert.equal(looksLikeFmp4(read('audioSeg0')), true);
  const ts = new Uint8Array(16);
  ts[0] = 0x47;
  ts[4] = 0x73;
  assert.equal(looksLikeFmp4(ts), false);
});

test('makeBox & writeU32 menulis kotak sederhana dengan benar', () => {
  const payload = new Uint8Array(4);
  writeU32(payload, 0, 0x12345678);
  const box = makeBox('free', payload);
  assert.equal(box.length, 12);
  const [parsed] = listBoxes(box, 0, box.length);
  assert.equal(parsed.type, 'free');
  assert.equal(readU32(box, parsed.dataStart), 0x12345678);
});
