import test from 'node:test';
import assert from 'node:assert/strict';

const base='chrome-extension://test/';
const popup='src/popup/popup.html';
const engine='src/offscreen/offscreen.html';
const item={origin:'https://z4.idlixku.com',quality:1080,contentId:crypto.randomUUID(),apiType:'movie',contentType:'movie'};

async function worker(initial=[]) {
  let receive, stored=initial, saves=0;
  const event={addListener(){}};
  globalThis.chrome={
    runtime:{id:'test',getURL:path=>base+path,getContexts:async()=>[{}],
      onMessage:{addListener(fn){receive=fn;}},onStartup:event,onInstalled:event,
      sendMessage:async msg=>({ok:true,runningId:null})},
    storage:{local:{async setAccessLevel(){},get:async()=>({idlixQueue:stored}),async set(data){stored=structuredClone(data.idlixQueue);}}},
    action:{setBadgeText(){},setBadgeBackgroundColor(){}},
    downloads:{onChanged:event,download:async()=>++saves,search:async()=>[{state:'complete'}]}
  };
  await import(`../src/background.js?test=${crypto.randomUUID()}`);
  const send=(msg,from=popup)=>new Promise(resolve=>{
    const accepted=receive({target:'background',...msg},{id:'test',url:base+from},resolve);
    if(!accepted) resolve(null);
  });
  return {send,state:()=>send({type:'GET_STATE'}),saves:()=>saves};
}

test('Pemulihan setelah restart: mesin hilang dan berkas selesai',async()=>{
  const lost=await worker([{...item,id:'a',status:'downloading'}]);
  assert.equal((await lost.state()).queue[0].status,'error');
  const saved=await worker([{...item,id:'b',status:'saving',downloadId:2}]);
  assert.equal((await saved.state()).queue[0].status,'done');
  assert.equal(saved.saves(),0);
});

test('Antrean menolak duplikat dan pesan terlambat, menyimpan MP4 tepat sekali',async()=>{
  const {send,state,saves}=await worker();
  const {id}=await send({type:'ENQUEUE',item});
  assert.equal((await send({type:'ENQUEUE',item})).duplicate,true);
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal((await state()).activeId,id);
  const save={type:'SAVE_FILE',id,url:'blob:'+base+crypto.randomUUID(),filename:'Film.mp4'};
  assert.equal(await send(save),null);
  assert.equal((await send({...save,url:'https://example.org/'},engine)).ok,false);
  assert.equal((await send(save,engine)).ok,true);
  assert.equal((await send(save,engine)).ok,false);
  await send({type:'JOB_UPDATE',id,patch:{status:'downloading'}},engine);
  assert.equal((await state()).queue[0].status,'done');
  assert.equal(saves(),1);
});
