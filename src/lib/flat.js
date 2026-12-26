// Build a regular MP4 sample index while streaming intact media payloads to disk.
import {listBoxes, findBoxPath, makeBox, concatBytes, readU32, writeU32, fourcc, tkhdTrackIdOffset} from './boxes.js';

const utf = s => new TextEncoder().encode(s);
const box = (name,...parts) => makeBox(name,concatBytes(parts));
const words = values => {
  const out = new Uint8Array(values.length*4);
  values.forEach((v,i)=>writeU32(out,i*4,v));
  return out;
};
const u = (...values)=>words(values);
const children = (b,parent)=>listBoxes(b,parent.dataStart,parent.end);
const find = (b,parent,...path)=>findBoxPath(b,parent.dataStart,parent.end,path);
const raw = (b,node)=>b.subarray(node.start,node.end);
const track = ()=>({sizes:[],times:[],composition:[],keys:[],chunks:[],offsets:[],duration:0});
function run(table,value) {
  if(table.at(-1)===value) table[table.length-2]++;
  else table.push(1,value);
}
function chunk(t,count,offset) {
  if(t.chunks.at(-2)!==count) t.chunks.push(t.offsets.length/2+1,count,1);
  t.offsets.push(Math.floor(offset/2**32),offset);
}
function index(t,description) {
  if(!t.sizes.length) throw Error('Trek MP4 kosong.');
  const tables=[description,box('stts',u(0,t.times.length/2),words(t.times))];
  if(t.composition.some((v,i)=>i%2 && v)) tables.push(box('ctts',u(t.signed?0x1000000:0,t.composition.length/2),words(t.composition)));
  if(t.video) {
    if(!t.keys.length) throw Error('Keyframe video tidak ditemukan.');
    tables.push(box('stss',u(0,t.keys.length),words(t.keys)));
  }
  return box('stbl',...tables,box('stsc',u(0,t.chunks.length/3),words(t.chunks)),
    box('stsz',u(0,0,t.sizes.length),words(t.sizes)),box('co64',u(0,t.offsets.length/2),words(t.offsets)));
}

// The two packagers used here supply one traf/trun per moof and a following mdat.
function samples(b,moof,mdat,tracks,position) {
  const tf=find(b,moof,'traf','tfhd'), tr=find(b,moof,'traf','trun');
  const view=new DataView(b.buffer,b.byteOffset,b.length);
  let p=tf.dataStart;
  const next=()=>view.getUint32((p+=4)-4);
  const flags=next(), t=tracks.get(next());
  if(!t || flags&1 || mdat?.type!=='mdat') throw Error('Struktur fragmen MP4 tidak didukung.');
  if(flags&2) next();
  const duration=flags&8?next():t.defaultDuration;
  const size=flags&16?next():t.defaultSize;
  const defaults=flags&32?next():t.defaultFlags;
  p=tr.dataStart;
  const mask=next(), count=next();
  const start=mask&1?moof.start+next():mdat.dataStart;
  const first=mask&4?next():defaults;
  if(start!==mdat.dataStart || !count || count>mdat.size) throw Error('Posisi data MP4 tidak valid.');
  chunk(t,count,position+mdat.headerSize);
  let end=start;
  for(let i=0;i<count;i++) {
    const d=mask&256?next():duration, n=mask&512?next():size;
    const f=mask&1024?next():i===0?first:defaults;
    let c=mask&2048?next():0;
    if(mask>>>24) { c|=0; t.signed=true; }
    if(!d || !n || p>tr.end) throw Error('Sampel MP4 rusak.');
    t.sizes.push(n);
    t.duration+=d;
    run(t.times,d);
    run(t.composition,c);
    if(t.video && !(f&65536)) t.keys.push(t.sizes.length);
    end+=n;
  }
  if(end!==mdat.end) throw Error('Ukuran fragmen MP4 tidak cocok.');
}

export function captions(text) {
  const ms=s=>Math.round(s.split(':').reduce((v,x)=>v*60+Number(x),0)*1000);
  const events=[];
  for(const block of text.replace(/\r/g,'').split(/\n[ \t]*\n+/)) {
    const m=block.match(/^(?:\d+:)?\d\d:\d\d\.\d{3}[ \t]+-->[ \t]+((?:\d+:)?\d\d:\d\d\.\d{3}).*\n([\s\S]+)/m);
    if(!m) continue;
    const start=ms(m[0].split(/\s/)[0]), end=ms(m[1]);
    const line=m[2].replace(/<[^>]*>/g,'').replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&nbsp;',' ').replaceAll('&amp;','&').trim();
    if(line && end>start) {
      const cue={line};
      events.push({time:start,cue,add:true},{time:end,cue,add:false});
    }
  }
  const active=new Set(), result=[];
  let last=0;
  for(const {time,cue,add} of events.sort((a,b)=>a.time-b.time)) {
    if(time>last) result.push([time-last,[...active].map(c=>c.line).join('\n')]);
    if(add) active.add(cue); else active.delete(cue);
    last=time;
  }
  return result;
}

function subtitle(cues,id,scale,position) {
  const t=track(), parts=[];
  chunk(t,cues.length,position+8);
  for(const [duration,line] of cues) {
    const bytes=utf(line);
    if(bytes.length>65535) throw Error('Teks subtitle terlalu panjang.');
    parts.push(new Uint8Array([bytes.length>>8,bytes.length]),bytes);
    t.sizes.push(bytes.length+2);
    run(t.times,duration);
    t.duration+=duration;
  }
  const font=box('ftab',new Uint8Array([0,1,0,1,5]),utf('Arial'));
  const tx=box('tx3g',u(0,1,0),new Uint8Array([1,255]),u(0,0,0,0,0x10012,0xffffffff),font);
  const stbl=index(t,box('stsd',u(0,1),tx));
  const dinf=box('dinf',box('dref',u(0,1),box('url ',u(1))));
  const minf=box('minf',box('nmhd',u(0)),dinf,stbl);
  const lang=(9<<10)|(14<<5)|4; // ind
  const mdhd=box('mdhd',u(0,0,0,1000,t.duration,lang<<16));
  const handler=box('hdlr',u(0,0),utf('sbtl'),u(0,0,0),utf('Indonesia\0'));
  const tkhd=box('tkhd',u(3,0,0,id,0,Math.round(t.duration*scale/1000),0,0,0,0,
    65536,0,0,0,65536,0,0,0,0x40000000,0,0));
  return {data:box('mdat',...parts),trak:box('trak',tkhd,box('mdia',mdhd,handler,minf))};
}

export function flatMp4(write) {
  const tracks=new Map();
  let init, movie, position=0;
  async function emit(bytes) { await write(bytes); position+=bytes.length; }
  async function push(b) {
    const nodes=listBoxes(b);
    if(nodes.at(-1)?.end!==b.length) throw Error('Fragmen MP4 tidak lengkap.');
    for(const [i,node] of nodes.entries()) {
      if(node.type==='moov') {
        init=b; movie=node;
        await emit(box('ftyp',utf('isom'),u(512),utf('isomiso2avc1mp41')));
        for(const trak of children(b,node).filter(x=>x.type==='trak')) {
          const id=readU32(b,tkhdTrackIdOffset(b,find(b,trak,'tkhd')));
          const handler=fourcc(b,find(b,trak,'mdia','hdlr').dataStart+8);
          tracks.set(id,{...track(),trak,video:handler==='vide',audio:handler==='soun'});
        }
        for(const x of children(b,find(b,node,'mvex')).filter(x=>x.type==='trex')) {
          const o=x.dataStart;
          Object.assign(tracks.get(readU32(b,o+4)),{defaultDuration:readU32(b,o+12),defaultSize:readU32(b,o+16),defaultFlags:readU32(b,o+20)});
        }
      } else if(node.type==='moof') {
        const data=nodes[i+1];
        samples(b,node,data,tracks,position);
        await emit(raw(b,data));
      }
    }
  }
  async function finish(text) {
    const list=[...tracks.values()];
    if(!list.some(t=>t.audio) || !list.some(t=>t.video)) throw Error('Trek audio atau video tidak ditemukan.');
    const mvhd=raw(init,find(init,movie,'mvhd')).slice();
    const scale=readU32(mvhd,mvhd[8]?28:20);
    const id=Math.max(...tracks.keys())+1;
    const cues=captions(text||'');
    writeU32(mvhd,mvhd.length-4,id+Number(!!cues.length));
    const traks=list.map(t=>{
      function rebuild(node) {
        if(node.type==='stbl') return index(t,raw(init,find(init,node,'stsd')));
        if(['trak','mdia','minf'].includes(node.type)) return box(node.type,...children(init,node).map(rebuild));
        const data=raw(init,node).slice();
        if(node.type==='edts') {
          const edit=find(data,listBoxes(data)[0],'elst');
          if(edit && !data[edit.dataStart] && readU32(data,edit.dataStart+4)===1)
            writeU32(data,edit.dataStart+8,readU32(mvhd,mvhd[8]?32:24));
        }
        return data;
      }
      return rebuild(t.trak);
    });
    if(cues.length) {
      const sub=subtitle(cues,id,scale,position);
      await emit(sub.data);
      traks.push(sub.trak);
    }
    await emit(box('moov',mvhd,...traks));
    return !!cues.length;
  }
  return {push,finish};
}
