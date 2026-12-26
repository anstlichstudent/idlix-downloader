import test from 'node:test';
import assert from 'node:assert/strict';
import {validItem,validRequest,allowedSender} from '../src/lib/policy.js';
import {parseMediaPlaylist} from '../src/lib/playlist.js';

const origin='https://z4.idlixku.com';
const item={origin,apiType:'movie',contentType:'movie',contentId:crypto.randomUUID(),quality:720};
test('Validasi domain, ID, tipe dan kualitas',()=>{
  assert.ok(validItem(item));
  for (const patch of [{origin:origin+'.invalid'},{origin:'http://idlixku.com'},{contentId:'bad'},{quality:2160},{apiType:'other'}])
    assert.equal(validItem({...item,...patch}),false);
});
test('Permintaan API terbatas pada judul aktif dan endpoint sesi',()=>{
  const get={origin,method:'GET',path:'/api/watch/play-info/movie/'+item.contentId};
  assert.ok(validRequest(item,get));
  assert.ok(!validRequest({...item,contentId:crypto.randomUUID()},get));
  const post={origin,method:'POST',path:'/api/watch/session/redeem'};
  assert.ok(validRequest(item,post));
  for (const path of ['//example.org','/api/watch/session/../admin','/api/watch/session/redeem?x=1'])
    assert.ok(!validRequest(item,{...post,path}));
});
test('Tugas popup dan mesin terpisah',()=>{
  const base='chrome-extension://test/';
  assert.ok(allowedSender(base,base+'src/popup/popup.html','ENQUEUE'));
  assert.ok(!allowedSender(base,origin,'GET_STATE'));
  assert.ok(!allowedSender(base,base+'src/popup/popup.html','SAVE_FILE'));
  assert.ok(allowedSender(base,base+'src/offscreen/offscreen.html','SAVE_FILE'));
});
test('Hentikan playlist yang tidak didukung sebelum menulis data',()=>{
  for(const tag of ['KEY:METHOD=AES-128','BYTERANGE:100','DISCONTINUITY','GAP'])
    assert.throws(()=>parseMediaPlaylist(`#EXTM3U\n#EXT-X-${tag}\nmedia`,origin),/tidak didukung|belum didukung/);
});
