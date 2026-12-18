// 100 virtual users, same code local (wrangler dev). Prod Turnstile blocks bots.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
const PORT=8793, BASE=`http://127.0.0.1:${PORT}`, N=100;
const persistDir=mkdtempSync(join(tmpdir(),'msa100-'));
const child=spawn('npx',['wrangler','dev','--port',String(PORT),'--ip','127.0.0.1','--local','--var','MSA_DEV_COUNTRY:1','--var','MAX_PER_IP:100000','--var','JOIN_PER_MIN:100000','--persist-to',persistDir],{cwd:new URL('.',import.meta.url).pathname,stdio:['ignore','pipe','pipe'],detached:true});
let boot=''; child.stdout.on('data',d=>boot+=d); child.stderr.on('data',d=>boot+=d);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const countries=['IN','JP','BR','US','DE','ID','PK','ES','MX','TR','AZ','PT','FR','EG','NG','KR','IT','GB','CA','AU'];
const langs=['English','Hindi','Hinglish','Spanish','Portuguese','Turkish','Arabic','Any'];
const vibes=['Casual','Deep talk','Funny','Advice','Language practice','Any'];
const tagPool=['music','movies','cricket','travel','books','gaming','food','tech'];
let seed=42; const rnd=()=>{seed=(seed*1103515245+12345)%2147483648;return seed/2147483648};
const pick=a=>a[Math.floor(rnd()*a.length)];
const CANARY='CANARY100_'+Date.now();
class C{
 constructor(i){this.i=i;this.events=[];this.waiters=[];this.seq=0;this.pending=new Map();this.country=pick(countries);
  this.prefs={lang:pick(langs),vibe:pick(vibes),tags:[pick(tagPool),pick(tagPool)],country:this.country,region:'anywhere',uiLang:'en',tz:330};
  this.received=[];this.errors=0;this.msgLat=[];}
 connect(){return new Promise((res,rej)=>{this.ws=new WebSocket(`ws://127.0.0.1:${PORT}/api/ws?devCountry=${this.country}`);
  this.ws.on('open',res);this.ws.on('error',e=>{this.errors++;rej(e)});
  this.ws.on('message',raw=>{if(raw.toString()==='pong')return;let m;try{m=JSON.parse(raw)}catch{return}
   if(m.kind==='ack'){const p=this.pending.get(m.id);if(p){this.pending.delete(m.id);p(m.result)}return}
   if(m.kind==='event'){this.events.push(m);if(m.type==='message'){this.received.push(m.data);const t=parseInt((m.data.text||'').split('|')[1]);if(t)this.msgLat.push(Date.now()-t)}
    this.waiters=this.waiters.filter(w=>!(w.type===m.type&&(w.fn(m.data),true)))}});});}
 call(o){return new Promise(res=>{const id=++this.seq;this.pending.set(id,res);this.ws.send(JSON.stringify({...o,id}));
  setTimeout(()=>{if(this.pending.delete(id))res({ok:false,error:'timeout'})},15000)})}
 join(){return this.call({kind:'join',ageConfirmed:true,rulesAccepted:true,prefs:this.prefs}).then(r=>{this.clientId=r.clientId;return r})}
 act(type,extra={}){return this.call({kind:'action',type,...extra})}
 wait(type,ms=20000){const f=this.events.find(e=>e.type===type);if(f)return Promise.resolve(f.data);
  return new Promise((res,rej)=>{this.waiters.push({type,fn:res});setTimeout(()=>rej(new Error('timeout '+type+' u'+this.i)),ms)})}
 clear(){this.events=[]} close(){try{this.ws.close()}catch{}}
}
const pct=(a,q)=>a.length?a[Math.min(a.length-1,Math.floor(a.length*q))]:null;
const out={};
try{
 for(let i=0;i<120;i++){try{const r=await fetch(BASE+'/api/stats');if(r.ok)break}catch{} await sleep(500)}
 const clients=Array.from({length:N},(_,i)=>new C(i));
 const t0=Date.now(); await Promise.all(clients.map(c=>c.connect())); out.connectMs=Date.now()-t0;
 const joins=await Promise.all(clients.map(c=>c.join())); out.joined=joins.filter(r=>r.ok).length;
 const tq=Date.now();
 await Promise.all(clients.map(c=>c.act('queue',{prefs:c.prefs})));
 const matches=await Promise.allSettled(clients.map(c=>c.wait('matched',30000)));
 out.matched=matches.filter(m=>m.status==='fulfilled').length;
 out.matchAllMs=Date.now()-tq;
 // country both sides + icebreaker
 let countryOk=0,iceOk=0; const pairKey=new Map();
 clients.forEach((c,i)=>{const m=matches[i];if(m.status!=='fulfilled')return;const d=m.value;
  if(d.partner&&d.partner.country&&d.partner.country!=='XX')countryOk++;
  if(d.icebreaker)iceOk++;});
 out.countryShown=countryOk; out.icebreaker=iceOk;
 // messages: each sends 3 (one canary from user0)
 let sendOk=0,sendErr=0;
 await Promise.all(clients.map(async c=>{for(let k=0;k<3;k++){
   const text=(c.i===0&&k===0)?CANARY+'|'+Date.now():`hi from ${c.country} #${k}|${Date.now()}`;
   const r=await c.act('message',{text}); if(r.ok)sendOk++;else sendErr++;}}));
 await sleep(1500);
 out.sentOk=sendOk; out.sentErr=sendErr;
 out.received=clients.reduce((a,c)=>a+c.received.length,0);
 const lat=clients.flatMap(c=>c.msgLat).sort((a,b)=>a-b);
 out.msgLatencyMs={p50:pct(lat,.5),p95:pct(lat,.95),p99:pct(lat,.99),max:lat[lat.length-1]};
 // typing sample 20
 let typingOk=0;
 await Promise.all(clients.slice(0,20).map(async c=>{const r=await c.act('typing',{on:true});if(r.ok)typingOk++}));
 await sleep(500); out.typingSentOk=typingOk;
 out.typingReceived=clients.reduce((a,c)=>a+c.events.filter(e=>e.type==='typing').length,0);
 // find pairs via matched partner? use room grouping by mutual: sample first 10 clients game/media/skip/block attempts (partner may differ)
 // game sample: users 0..9 propose; partners accept if they got proposal
 let gameProposed=0,gameStarted=0;
 for(const c of clients.slice(0,10)){c.clear();const r=await c.act('game_propose',{game:'wyr'});if(r.ok)gameProposed++;}
 await sleep(800);
 for(const c of clients){if(c.events.some(e=>e.type==='game_proposed')){c.clear();await c.act('game_accept');}}
 await sleep(800);
 gameStarted=clients.reduce((a,c)=>a+c.events.filter(e=>e.type==='game_started').length,0);
 out.game={proposed:gameProposed,startedEvents:gameStarted};
 // media sample: 5 requesters photo, partners decline 2 accept rest handled generically
 const jpeg=Buffer.alloc(400,7);jpeg[0]=0xff;jpeg[1]=0xd8;jpeg[2]=0xff;
 let mediaReq=0;
 for(const c of clients.slice(20,25)){const r=await c.act('media_request',{mime:'image/jpeg',name:'pic.jpg',size:400});if(r.ok)mediaReq++;}
 await sleep(800);
 let mediaDeclined=0,mediaAccepted=0;
 for(const c of clients){if(c.events.some(e=>e.type==='media_requested')){c.clear();
   if(mediaDeclined<2){await c.act('media_decline');mediaDeclined++}else{await c.act('media_accept');mediaAccepted++}}}
 await sleep(500);
 out.media={requested:mediaReq,declined:mediaDeclined,accepted:mediaAccepted};
 // skip sample 10, block sample 5 (disjoint-ish)
 let skipOk=0; for(const c of clients.slice(40,50)){c.clear();const r=await c.act('skip');if(r.ok!==false)skipOk++;}
 await sleep(800); out.skip={acted:skipOk,endedEvents:clients.reduce((a,c)=>a+c.events.filter(e=>e.type==='chat_ended').length,0)};
 let blockOk=0; for(const c of clients.slice(60,65)){const r=await c.act('block');if(r.ok!==false)blockOk++;}
 await sleep(500); out.block={acted:blockOk};
 const stats=await (await fetch(BASE+'/api/stats')).json(); out.statsAfter=stats;
 out.wsErrors=clients.reduce((a,c)=>a+c.errors,0);
 clients.forEach(c=>c.close()); await sleep(1000);
 // canary check in boot/server log
 out.canaryInServerLog=boot.includes(CANARY);
 console.log(JSON.stringify(out,null,2));
}catch(e){console.log(JSON.stringify({...out,error:e.message,bootTail:boot.slice(-1000)},null,2));}
finally{try{process.kill(-child.pid,'SIGTERM')}catch{} await sleep(800);try{process.kill(-child.pid,'SIGKILL')}catch{} process.exit(0)}
