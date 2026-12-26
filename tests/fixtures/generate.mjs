// Minimal synthetic ISO BMFF boxes for parser tests. No playable media.
import {writeFileSync} from 'node:fs';
import {makeBox, concatBytes, writeU32} from '../../src/lib/boxes.js';

function words(...values) {
  const bytes = new Uint8Array(values.length * 4);
  values.forEach((v,i)=>writeU32(bytes,4*i,v));
  return bytes;
}
const box = (type,...parts)=>makeBox(type,concatBytes(parts));
const save = (name,bytes)=>writeFileSync(new URL(name,import.meta.url),bytes);
for (const kind of ['video','audio']) {
  const audio = kind==='audio';
  const scale = audio ? 44100 : 11988;
  const duration = audio ? 1024 : 500;
  const handler = new TextEncoder().encode(audio ? 'soun' : 'vide');
  const header = words(0,0,0,scale,0);
  const mdia = box('mdia',box('mdhd',header),box('hdlr',words(0,0),handler),
    box('minf',box('stbl',box('stsd',words(0,0)))));
  const trak = box('trak',box('tkhd',words(0,0,0,1,0,0)),mdia);
  const mvex = box('mvex',box('mehd',words(0,0)),box('trex',words(0,1,1,duration,4,0)));
  save(kind+'Init',concatBytes([box('ftyp',new Uint8Array(32)),box('moov',box('mvhd',header,words(2)),trak,mvex)]));
  const parts = [box('styp',words(0,0)),box('sidx',words(0,1,scale,0,0,0))];
  for (let i=0;i<(audio?7:1);i++) {
    const traf = box('traf',box('tfhd',words(0x20008,1,duration)),box('trun',words(0x200,1,4)));
    parts.push(box('moof',box('mfhd',words(0,i+1)),traf),box('mdat',words(i)));
  }
  save(kind+'Seg0',concatBytes(parts));
}
