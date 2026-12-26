// Utilitas kotak MP4 (ISO BMFF) untuk menggabungkan video + audio fMP4 dari server.
// Server episode mengirim video dan audio sebagai dua fragmented-MP4 terpisah (masing-masing
// trackId=1). Di sini init segment keduanya digabung jadi satu moov (track 1 = video, 2 = audio)
// dan trackId di tiap fragmen audio dipetakan ulang ke 2.

export function readU32(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

export function writeU32(b, o, v) {
  b[o] = (v >>> 24) & 0xff;
  b[o + 1] = (v >>> 16) & 0xff;
  b[o + 2] = (v >>> 8) & 0xff;
  b[o + 3] = v & 0xff;
}

export function fourcc(b, o) {
  return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
}

/** Baca header kotak pada offset `o`. Mengembalikan null bila tidak valid. */
export function readBox(b, o, end) {
  if (o + 8 > end) return null;
  let size = readU32(b, o);
  const type = fourcc(b, o + 4);
  let headerSize = 8;
  if (size === 1) {
    if (o + 16 > end) return null;
    size = Number((BigInt(readU32(b, o + 8)) << 32n) | BigInt(readU32(b, o + 12)));
    headerSize = 16;
  } else if (size === 0) {
    size = end - o;
  }
  if (size < headerSize || o + size > end) return null;
  return { type, start: o, size, headerSize, dataStart: o + headerSize, end: o + size };
}

/** Daftar kotak bersaudara di dalam [start, end). */
export function listBoxes(b, start = 0, end = b.length) {
  const boxes = [];
  let o = start;
  while (o + 8 <= end) {
    const box = readBox(b, o, end);
    if (!box) break;
    boxes.push(box);
    o = box.end;
  }
  return boxes;
}

/** Cari kotak pertama bertipe `type` di antara saudara langsung. */
export function findBox(b, start, end, type) {
  for (const box of listBoxes(b, start, end)) {
    if (box.type === type) return box;
  }
  return null;
}

/** Cari jalur kotak bertipe berurutan, mis. ['mdia','minf','stbl']. */
export function findBoxPath(b, start, end, path) {
  let boxes = listBoxes(b, start, end);
  let found = null;
  for (const type of path) {
    found = boxes.find((x) => x.type === type) || null;
    if (!found) return null;
    boxes = listBoxes(b, found.dataStart, found.end);
  }
  return found;
}

export function concatBytes(chunks) {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c instanceof Uint8Array ? c : new Uint8Array(c), off);
    off += c.byteLength;
  }
  return out;
}

/** Offset field track_ID di dalam kotak tkhd (versi 0 atau 1). */
export function tkhdTrackIdOffset(b, box) {
  const version = b[box.dataStart];
  return box.dataStart + 4 + (version === 1 ? 16 : 8);
}

/** Offset field track_ID di dalam kotak trex. */
export function trexTrackIdOffset(box) {
  return box.dataStart + 4;
}

/** Offset field track_ID di dalam kotak tfhd. */
export function tfhdTrackIdOffset(box) {
  return box.dataStart + 4;
}

/** Offset field sequence_number di dalam kotak mfhd. */
export function mfhdSeqOffset(box) {
  return box.dataStart + 4;
}

/** Offset field reference_ID di dalam kotak sidx. */
export function sidxReferenceIdOffset(box) {
  return box.dataStart + 4;
}

/** Buat kotak MP4 sederhana dari payload. */
export function makeBox(type, payload) {
  const out = new Uint8Array(8 + payload.byteLength);
  writeU32(out, 0, out.byteLength);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function copyBytes(b, box) {
  return b.slice(box.start, box.end);
}

function patchAudioTrak(trakBytes) {
  const boxes = listBoxes(trakBytes, 0, trakBytes.length);
  const trak = boxes.find((x) => x.type === 'trak');
  if (!trak) return trakBytes;
  for (const child of listBoxes(trakBytes, trak.dataStart, trak.end)) {
    if (child.type === 'tkhd') writeU32(trakBytes, tkhdTrackIdOffset(trakBytes, child), 2);
  }
  return trakBytes;
}

/**
 * Gabungkan init segment video + audio (masing-masing ftyp+moov) jadi satu init fMP4.
 * Track video tetap id 1; track audio dipindah ke id 2.
 * @param {Uint8Array} videoInit
 * @param {Uint8Array|null} audioInit
 * @returns {Uint8Array}
 */
export function buildFmp4Init(videoInit, audioInit) {
  const v = videoInit instanceof Uint8Array ? videoInit : new Uint8Array(videoInit);
  if (!audioInit) return v.slice();
  const a = audioInit instanceof Uint8Array ? audioInit : new Uint8Array(audioInit);

  const vBoxes = listBoxes(v, 0, v.length);
  const aBoxes = listBoxes(a, 0, a.length);
  const vFtyp = vBoxes.find((x) => x.type === 'ftyp') || aBoxes.find((x) => x.type === 'ftyp');
  const vMoov = vBoxes.find((x) => x.type === 'moov');
  const aMoov = aBoxes.find((x) => x.type === 'moov');
  if (!vMoov || !aMoov) throw new Error('Init fMP4 tidak lengkap (moov tidak ditemukan).');

  const vChildren = listBoxes(v, vMoov.dataStart, vMoov.end);
  const aChildren = listBoxes(a, aMoov.dataStart, aMoov.end);

  const vMvhd = vChildren.find((x) => x.type === 'mvhd') || aChildren.find((x) => x.type === 'mvhd');
  const vTrak = vChildren.find((x) => x.type === 'trak');
  const aTrak = aChildren.find((x) => x.type === 'trak');
  const vMvex = vChildren.find((x) => x.type === 'mvex');
  const aMvex = aChildren.find((x) => x.type === 'mvex');
  if (!vTrak || !aTrak) throw new Error('Init fMP4 tidak memuat trak video/audio.');

  const moovParts = [];
  if (vMvhd) moovParts.push(copyBytes(v, vMvhd));
  moovParts.push(copyBytes(v, vTrak));
  moovParts.push(patchAudioTrak(copyBytes(a, aTrak)));

  const mvexParts = [];
  const pushMvex = (b, mvex, patchTrack) => {
    if (!mvex) return;
    for (const child of listBoxes(b, mvex.dataStart, mvex.end)) {
      if (child.type === 'trex') {
        const copy = copyBytes(b, child);
        if (patchTrack) writeU32(copy, trexTrackIdOffset({ dataStart: 8 }), 2);
        mvexParts.push(copy);
      } else if (child.type === 'mehd') {
        // mehd hanya perlu satu; ambil dari video.
        if (b === v) mvexParts.push(copyBytes(b, child));
      }
    }
  };
  pushMvex(v, vMvex, false);
  pushMvex(a, aMvex, true);
  if (mvexParts.length) moovParts.push(makeBox('mvex', concatBytes(mvexParts)));

  const moov = makeBox('moov', concatBytes(moovParts));
  const parts = [];
  if (vFtyp) parts.push(copyBytes(v, vFtyp));
  parts.push(moov);
  return concatBytes(parts);
}

/**
 * Petakan ulang trackId (dan nomor urut mfhd) pada satu fragmen fMP4.
 * @param {Uint8Array} buf
 * @param {{trackId?: number, seq?: number}} opts seq = nomor urut mfhd berikutnya (akan bertambah)
 * @returns {{bytes: Uint8Array, seq: number}}
 */
export function patchFragment(buf, opts = {}) {
  const bytes = buf instanceof Uint8Array ? buf.slice() : new Uint8Array(buf).slice();
  let seq = Number.isInteger(opts.seq) ? opts.seq : 0;
  const trackId = opts.trackId || 0;

  for (const box of listBoxes(bytes, 0, bytes.length)) {
    if (box.type === 'sidx' && trackId) {
      writeU32(bytes, sidxReferenceIdOffset(box), trackId);
    } else if (box.type === 'moof') {
      for (const child of listBoxes(bytes, box.dataStart, box.end)) {
        if (child.type === 'mfhd') {
          writeU32(bytes, mfhdSeqOffset(child), seq++);
        } else if (child.type === 'traf') {
          for (const tc of listBoxes(bytes, child.dataStart, child.end)) {
            if (tc.type === 'tfhd' && trackId) {
              writeU32(bytes, tfhdTrackIdOffset(tc), trackId);
            }
          }
        }
      }
    }
  }
  return { bytes, seq };
}

// ---------------------------------------------------------------------------
// Durasi total pada init segment
// ---------------------------------------------------------------------------

function readU64(b, o) {
  return Number((BigInt(readU32(b, o)) << 32n) | BigInt(readU32(b, o + 4)));
}

function writeU64(b, o, v) {
  const big = BigInt(Math.max(0, Math.round(v)));
  writeU32(b, o, Number((big >> 32n) & 0xffffffffn));
  writeU32(b, o + 4, Number(big & 0xffffffffn));
}

function mvhdFields(b, box) {
  const v = b[box.dataStart];
  if (v === 1) {
    return { timescale: readU32(b, box.dataStart + 20), durationOffset: box.dataStart + 24, wide: true };
  }
  return { timescale: readU32(b, box.dataStart + 12), durationOffset: box.dataStart + 16, wide: false };
}

function mdhdFields(b, box) {
  const v = b[box.dataStart];
  if (v === 1) {
    return { timescale: readU32(b, box.dataStart + 20), durationOffset: box.dataStart + 24, wide: true };
  }
  return { timescale: readU32(b, box.dataStart + 12), durationOffset: box.dataStart + 16, wide: false };
}

function tkhdDurationOffset(b, box) {
  const v = b[box.dataStart];
  return { offset: box.dataStart + (v === 1 ? 28 : 20), wide: v === 1 };
}

function mehdDurationOffset(b, box) {
  const v = b[box.dataStart];
  return { offset: box.dataStart + 4, wide: v === 1 };
}

/**
 * Tulis durasi total ke init segment (mvhd, tkhd, mdhd, mehd) supaya pemutar menampilkan
 * durasi & progres seek dengan benar. Init dari packager/mux.js umumnya berdurasi 0/unknown.
 * @param {Uint8Array} initBytes
 * @param {number} durationSec
 * @returns {Uint8Array} salinan init dengan durasi terisi
 */
export function patchInitDuration(initBytes, durationSec) {
  const out = initBytes instanceof Uint8Array ? initBytes.slice() : new Uint8Array(initBytes).slice();
  const dur = Number(durationSec);
  if (!(dur > 0)) return out;

  for (const top of listBoxes(out, 0, out.length)) {
    if (top.type !== 'moov') continue;
    const kids = listBoxes(out, top.dataStart, top.end);
    const mvhd = kids.find((k) => k.type === 'mvhd');
    const movie = mvhd ? mvhdFields(out, mvhd) : null;
    const movieTimescale = movie ? movie.timescale : 0;

    if (movie && movieTimescale) {
      const val = Math.round(dur * movieTimescale);
      if (movie.wide) writeU64(out, movie.durationOffset, val);
      else writeU32(out, movie.durationOffset, Math.min(val, 0xffffffff));
    }

    for (const trak of kids.filter((k) => k.type === 'trak')) {
      const tkhd = findBoxPath(out, trak.dataStart, trak.end, ['tkhd']);
      if (tkhd && movieTimescale) {
        const f = tkhdDurationOffset(out, tkhd);
        const val = Math.round(dur * movieTimescale);
        if (f.wide) writeU64(out, f.offset, val);
        else writeU32(out, f.offset, Math.min(val, 0xffffffff));
      }
      const mdhd = findBoxPath(out, trak.dataStart, trak.end, ['mdia', 'mdhd']);
      if (mdhd) {
        const f = mdhdFields(out, mdhd);
        if (f.timescale) {
          const val = Math.round(dur * f.timescale);
          if (f.wide) writeU64(out, f.durationOffset, val);
          else writeU32(out, f.durationOffset, Math.min(val, 0xffffffff));
        }
      }
    }

    const mvex = kids.find((k) => k.type === 'mvex');
    if (mvex) {
      for (const mehd of listBoxes(out, mvex.dataStart, mvex.end).filter((k) => k.type === 'mehd')) {
        const f = mehdDurationOffset(out, mehd);
        const ts = movieTimescale || 1000;
        const val = Math.round(dur * ts);
        if (f.wide) writeU64(out, f.offset, val);
        else writeU32(out, f.offset, Math.min(val, 0xffffffff));
      }
    }
  }
  return out;
}

/** Apakah buffer terlihat seperti fragmen fMP4 (styp/moof) bukan MPEG-TS (0x47)? */
export function looksLikeFmp4(buf) {
  if (!buf || buf.byteLength < 8) return false;
  if (buf[0] === 0x47) return false;
  const t = fourcc(buf, 4);
  return t === 'styp' || t === 'moof' || t === 'ftyp' || t === 'sidx' || t === 'free' || t === 'mdat';
}
