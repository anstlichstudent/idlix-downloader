import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {flatMp4,captions} from '../src/lib/flat.js';
import {buildFmp4Init,patchFragment,listBoxes,concatBytes,findBoxPath,readU32} from '../src/lib/boxes.js';
const read=name=>new Uint8Array(readFileSync(new URL(`fixtures/${name}`,import.meta.url)));
const vtt='WEBVTT\r\n\r\n00:00:01.000 --> 00:00:03.000\r\n<i>A</i>\r\n\r\n00:02.000 --> 00:04.000\r\nB';
test('Subtitle tumpang tindih dan jeda awal',()=>{
  assert.deepEqual(captions(vtt),[[1000,''],[1000,'A'],[1000,'A\nB'],[1000,'B']]);
});
test('MP4 standar dengan indeks video, audio dan tx3g',async()=>{
  const parts=[];
  const mux=flatMp4(b=>parts.push(b));
  await mux.push(buildFmp4Init(read('videoInit'),read('audioInit')));
  await mux.push(patchFragment(read('videoSeg0'),{trackId:1,seq:1}).bytes);
  await mux.push(patchFragment(read('audioSeg0'),{trackId:2,seq:2}).bytes);
  assert.equal(await mux.finish(vtt),true);
  const b=concatBytes(parts), nodes=listBoxes(b), movie=nodes.at(-1);
  assert.equal(movie.type,'moov');
  assert.ok(!nodes.some(n=>n.type==='moof'));
  const tracks=listBoxes(b,movie.dataStart,movie.end).filter(n=>n.type==='trak');
  assert.equal(tracks.length,3);
  for(const t of tracks){
    const offsets=findBoxPath(b,t.dataStart,t.end,['mdia','minf','stbl','co64']);
    assert.ok(nodes.some(n=>n.type==='mdat' && n.dataStart===readU32(b,offsets.dataStart+12)));
  }
  assert.ok(Buffer.from(b).includes('tx3g'));
});
