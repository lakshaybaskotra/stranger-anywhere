// 1000 virtual users, same code local (wrangler dev). Prod Turnstile blocks bots.
// Local-only vars MAX_PER_IP/JOIN_PER_MIN raised: all 1000 test clients share
// one test IP; real users on distinct IPs face prod caps (25/IP, 120 join/min/IP).
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
const PORT=8794, BASE=`http://127.0.0.1:${PORT}`, N=1000;
const persistDir=mkdtempSync(join(tmpdir(),'msa1000-'));
const child=spawn('npx',['wrangler','dev','--port',String(PORT),'--ip','127.0.0.1','--local','--var','MSA_DEV_COUNTRY:1','--var','MAX_PER_IP:100000','--var','JOIN_PER_MIN:100000','--persist-to',persistDir],{cwd:new URL('.',import.meta.url).pathname,stdio:['ignore','pipe','pipe'],detached:true});
let boot=''; const cap=d=>{boot=(boot+d).slice(-200000)};
child.stdout.on('data',cap); child.stderr.on('data',cap);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const countries=['IN','JP','BR','US','DE','ID','PK','ES','MX','TR','AZ','PT','FR','EG','NG','KR','IT','GB','CA','AU'];
const langs=['English','Hindi','Hinglish','Spanish','Portuguese','Turkish','Arabic','Any'];
const vibes=['Casual','Deep talk','Funny','Advice','Language practice','Any'];
const tagPool=['music','movies','cricket','travel','books','gaming','food','tech'];
let seed=1234567; const rnd=()=>{seed=(seed*1103515245+12345)%2147483648;return seed/2147483648};
const pick=a=>a[Math.floor(rnd()*a.length)];
const CANARY='CANARY1000_'+Date.now();
class C{
 constructor(i){this.i=i;this.seq=0;this.pending=new Map();this.country=pick(countries);
  this.prefs={lang:pick(langs),vibe:pick(vibes),tags:[pick(tagPool),pick(tagPool)],country:this.country,region:'anywhere',uiLang:'en',tz:330};
  this.received=0;this.errors=0;this.msgLat=[];this.matched=[];this.ended=0;this.typingRecv=0;this.waiters=[];}
 connect(){return new Promise((res,rej)=>{this.ws=new WebSocket(`ws://127.0.0.1:${PORT}/api/ws?devCountry=${this.country}`);
  this.ws.on('open',res);this.ws.on('error',e=>{this.errors++;rej(e)});
  this.ws.on('message',raw=>{const s=raw.toString();if(s==='pong')return;let m;try{m=JSON.parse(s)}catch{return}
   if(m.kind==='ack'){const p=this.pending.get(m.id);if(p){this.pending.delete(m.id);p(m.result)}return}
   if(m.kind!=='event')return;
   if(m.type==='message'){this.received++;const t=parseInt((m.data.text||'').split('|')[1]);if(t)this.msgLat.push(Date.now()-t)}
   else if(m.type==='matched')this.matched.push(m.data);
   else if(m.type==='chat_ended')this.ended++;
   else if(m.type==='typing')this.typingRecv++;
   this.waiters=this.waiters.filter(w=>!(w.check()&&(w.fn(),true)));});});}
 call(o){return new Promise(res=>{const id=++this.seq;this.pending.set(id,res);this.ws.send(JSON.stringify({...o,id}));
  setTimeout(()=>{if(this.pending.delete(id))res({ok:false,error:'timeout'})},60000)})}
 join(){return this.call({kind:'join',ageConfirmed:true,rulesAccepted:true,prefs:this.prefs}).then(r=>{this.clientId=r.clientId;return r})}
 act(type,extra={}){return this.call({kind:'action',type,...extra})}
 waitMatched(n,ms=60000){if(this.matched.length>=n)return Promise.resolve(true);
  return new Promise(res=>{this.waiters.push({check:()=>this.matched.length>=n,fn:()=>res(true)});
   setTimeout(()=>res(this.matched.length>=n),ms)})}
 close(){try{this.ws.close()}catch{}}
}
const pct=(a,q)=>a.length?a[Math.min(a.length-1,Math.floor(a.length*q))]:null;
const out={n:N};
try{
 let up=false;
 for(let i=0;i<180;i++){try{const r=await fetch(BASE+'/api/stats');if(r.ok){up=true;break}}catch{} await sleep(500)}
 if(!up)throw new Error('server did not start: '+boot.slice(-500));
 const clients=Array.from({length:N},(_,i)=>new C(i));
 const t0=Date.now();
 const conn=await Promise.allSettled(clients.map(c=>c.connect()));
 out.connected=conn.filter(r=>r.status==='fulfilled').length; out.connectMs=Date.now()-t0;
 const t1=Date.now();
 const joins=await Promise.all(clients.map(c=>c.join()));
 out.joined=joins.filter(r=>r.ok).length; out.joinMs=Date.now()-t1;
 out.joinErrors=[...new Set(joins.filter(r=>!r.ok).map(r=>r.error))];
 const tq=Date.now();
 await Promise.all(clients.map(c=>c.act('queue',{prefs:c.prefs})));
 const m1=await Promise.all(clients.map(c=>c.waitMatched(1)));
 out.matched=m1.filter(Boolean).length; out.matchAllMs=Date.now()-tq;
 let countryOk=0,iceOk=0;
 for(const c of clients){const d=c.matched[0];if(!d)continue;
  if(d.partner&&d.partner.country&&d.partner.country!=='XX')countryOk++;
  if(d.icebreaker)iceOk++;}
 out.countryShown=countryOk; out.icebreaker=iceOk;
 // messages: each sends 2
 let sendOk=0,sendErr=0; const sendErrs={};
 const tm=Date.now();
 for(let w=0;w<10;w++){await Promise.all(clients.slice(w*100,w*100+100).map(async c=>{for(let k=0;k<2;k++){
   const text=(c.i===0&&k===0)?CANARY+'|'+Date.now():`hi from ${c.country} #${k}|${Date.now()}`;
   const r=await c.act('message',{text});
   if(r.ok)sendOk++;else{sendErr++;sendErrs[r.error]=(sendErrs[r.error]||0)+1}}})); await sleep(200);}
 out.messagePhaseMs=Date.now()-tm;
 await sleep(3000);
 out.sentOk=sendOk; out.sentErr=sendErr; out.sendErrors=sendErrs;
 out.received=clients.reduce((a,c)=>a+c.received,0);
 const lat=clients.flatMap(c=>c.msgLat).sort((a,b)=>a-b);
 out.msgLatencyMs={p50:pct(lat,.5),p95:pct(lat,.95),p99:pct(lat,.99),max:lat[lat.length-1]??null,samples:lat.length};
 // typing sample 100
 let typingOk=0;
 await Promise.all(clients.slice(0,100).map(async c=>{const r=await c.act('typing',{on:true});if(r.ok)typingOk++}));
 await sleep(800); out.typingSentOk=typingOk;
 out.typingReceived=clients.reduce((a,c)=>a+c.typingRecv,0);
 out.statsMid=await (await fetch(BASE+'/api/stats')).json();
 // skip sample: 100 skip, then everyone whose chat ended requeues -> rematch
 let skipOk=0;
 await Promise.all(clients.filter((_,i)=>i%10===0).map(async c=>{const r=await c.act('skip');if(r.ok!==false)skipOk++}));
 await sleep(1500);
 const endedClients=clients.filter(c=>c.ended>0);
 out.skip={acted:skipOk,endedClients:endedClients.length};
 const tr=Date.now();
 await Promise.all(endedClients.map(c=>c.act('queue',{prefs:c.prefs})));
 const m2=await Promise.all(endedClients.map(c=>c.waitMatched(2,30000)));
 out.rematch={requeued:endedClients.length,rematched:m2.filter(Boolean).length,ms:Date.now()-tr};
 out.statsAfter=await (await fetch(BASE+'/api/stats')).json();
 out.wsErrors=clients.reduce((a,c)=>a+c.errors,0);
 clients.forEach(c=>c.close()); await sleep(8000);
 out.canaryInServerLog=boot.includes(CANARY);
 try{out.statsFinal=await (await fetch(BASE+'/api/stats')).json()}catch(e){out.statsFinal='unreachable'}
 console.log(JSON.stringify(out,null,2));
}catch(e){console.log(JSON.stringify({...out,error:e.message,bootTail:boot.slice(-1000)},null,2));}
finally{try{process.kill(-child.pid,'SIGTERM')}catch{} await sleep(800);try{process.kill(-child.pid,'SIGKILL')}catch{} process.exit(0)}
