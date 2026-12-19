// Build the Cloudflare client from the canonical ../public/index.html.
// The ONLY change is the transport: Node version = POST /api/action + SSE,
// Cloudflare version = one WebSocket to the Matchmaker Durable Object
// (hibernation-friendly). UI, languages, history, ads, games: identical.
// Run after any edit to ../public/index.html:  node scripts/build-client.mjs
import { readFileSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { transformSync } from 'esbuild';

const src = readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8');

const startMarker = "async function api(path,body)";
const endMarker = "reconnectDelay=Math.min(reconnectDelay*2,10000)}";
const start = src.indexOf(startMarker);
const end = src.indexOf(endMarker);
if (start < 0 || end < 0 || end < start) {
  console.error('transport block markers not found — index.html changed shape; update build-client.mjs');
  process.exit(1);
}

const transport = `/* Cloudflare transport: one WebSocket to the Matchmaker Durable Object.
   Same events/handlers as the SSE version; actions resolve on server ack. */
let wsAckSeq=0;const wsPending=new Map();let wsPing=null;
function wsSend(obj){if(es&&es.readyState===1)es.send(JSON.stringify(obj))}
function wsCall(obj){return new Promise(res=>{const id=++wsAckSeq;wsPending.set(id,res);
wsSend({...obj,id});setTimeout(()=>{if(wsPending.delete(id))res({ok:false,error:'timeout'})},10000)})}
const act=(type,extra={})=>wsCall({kind:'action',type,...extra});
let esGen=0,reconnectTimer=null,reconnectDelay=300,sessionReplaced=false;
let warmWs=null; /* socket pre-opened when human check passes; adopted by connect() so Start pays no handshake */
window.__warmWs=()=>{if(clientId||warmWs||(es&&es.readyState<2))return;
try{const proto=location.protocol==='https:'?'wss:':'ws:';
warmWs=new WebSocket(proto+'//'+location.host+'/api/ws');
warmWs.onclose=()=>{warmWs=null};warmWs.onerror=()=>{try{warmWs.close()}catch(e){}warmWs=null}}catch(e){warmWs=null}};
function addBusyNotice(msg){let el=document.getElementById('busyNote');if(!el){el=document.createElement('p');el.id='busyNote';el.className='note';const home=document.getElementById('s-home');if(home)home.appendChild(el)}el.textContent=msg}
let connectIntent=null; /* retry must remember WHY we connected (queue!) — losing it bounced users home forever */
window.__clearQueueIntent=()=>{connectIntent=null}; /* Cancel must also kill the reconnect intent, or a dead-socket cancel re-queues on reconnect */
async function connect(intent){
const gen=++esGen;sessionReplaced=false;if(intent)connectIntent=intent;intent=connectIntent;
if(es&&es.readyState===1&&clientId)return; /* already live */
if(es)try{es.close()}catch(e){}
if(warmWs&&warmWs.readyState<2){es=warmWs;warmWs=null} /* adopt pre-opened socket */
else{const proto=location.protocol==='https:'?'wss:':'ws:';
es=new WebSocket(proto+'//'+location.host+'/api/ws')}
const tokenP=clientId?Promise.resolve(tsToken):getTurnstileToken();const devP=deviceHash();const blockedP=blockedKeys(); /* resume of a verified session needs no fresh captcha (server enforces); new sessions wait for the solved landing check */
const opened=es.readyState===1?true:await new Promise(r=>{const t=setTimeout(()=>r(false),5000);
es.onopen=()=>{clearTimeout(t);r(true)};es.onerror=()=>{clearTimeout(t);r(false)}});
if(gen!==esGen)return;
if(!opened){scheduleReconnect(gen);return}
es.onmessage=e=>{
if(e.data==='pong')return;
let m;try{m=JSON.parse(e.data)}catch(err){return}
if(m.kind==='ack'){const res=wsPending.get(m.id);if(res){wsPending.delete(m.id);res(m.result||{})}return}
if(m.kind==='event'&&handlers[m.type])handlers[m.type](m.data||{})};
es.onclose=()=>{clearInterval(wsPing);for(const res of wsPending.values())res({ok:false,error:'disconnected'});wsPending.clear();
if(gen!==esGen||sessionReplaced)return;scheduleReconnect(gen)};
clearInterval(wsPing);wsPing=setInterval(()=>{if(es&&es.readyState===1)es.send('ping')},25000);
const turnstileToken=await tokenP;
const j=await wsCall({kind:'join',clientId,ageConfirmed:true,rulesAccepted:true,turnstileToken,prefs:sendPrefs(),deviceHash:await devP,blockedKeys:blockedP,tab:tabId,then:intent||null});
if(gen!==esGen)return;
if(!j.clientId){show('home');
if(j.error==='turnstile_required'||j.error==='turnstile_failed'){addBusyNotice('Human check did not pass. Solve the check above, then tap Start.');tsConsume();return} /* no auto-retry loop: user solves the visible check first */
else if(j.error==='rate_limited'){addBusyNotice('Too many tries from your network right now. Wait about a minute, then tap Start.');reconnectDelay=30000}
else if(j.error==='server_full'||j.error==='too_many_sessions'){addBusyNotice('It is very busy right now — we will keep trying to connect you. Hang tight.');reconnectDelay=30000}
else{addBusyNotice('Connection failed. We will keep trying — or tap Start to retry now.');reconnectDelay=Math.max(reconnectDelay,5000)}
scheduleReconnect(gen);return}
tsConsume(); /* single-use token spent; next Start needs a fresh solve */
const prevId=clientId;clientId=j.clientId;sessionStorage.setItem('ajnabi_client',clientId);
if(prevId&&prevId!==clientId&&!j.resumed){clearChat();hideEnded();show('home')} /* old session gone: reset; resumed=token rotated */
reconnectDelay=300;connectIntent=null;
}
function scheduleReconnect(gen){clearTimeout(reconnectTimer);
if(queueWanted&&!connectIntent)connectIntent='queue'; /* dropped while waiting: rejoin straight into queue */
reconnectTimer=setTimeout(()=>{if(gen===esGen)connect(connectIntent).catch(()=>scheduleReconnect(gen))},reconnectDelay+Math.random()*500);
reconnectDelay=Math.min(reconnectDelay*2,10000)}
/* tab back / network back: reconnect now, don't wait out the backoff */
const wakeReconnect=()=>{if(document.hidden)return;if(es&&es.readyState<2)return;
if(!queueWanted&&document.body.dataset.screen!=='chat'&&document.body.dataset.screen!=='queue')return;
clearTimeout(reconnectTimer);reconnectDelay=300;connect(queueWanted?'queue':connectIntent).catch(()=>{})};
document.addEventListener('visibilitychange',wakeReconnect);
window.addEventListener('online',wakeReconnect);`;

let out = src.slice(0, start) + transport + src.slice(end + endMarker.length);
/* join+queue in ONE round-trip (server queues right after join ack path) */
out = out.replace("async function startQueue(){hideNotice();await connect();queueScreen(t('queueNote'));await act('queue',{prefs:sendPrefs()})}",
"async function startQueue(){hideNotice();if(es&&es.readyState===1&&clientId){queueScreen(t('queueNote'));await act('queue',{prefs:sendPrefs()})}else if(!tsToken&&!clientId){show('home');addBusyNotice('Complete the human check first, then tap Start.')}else{queueScreen(t('queueNote'));await connect('queue')}}");
if (out.includes('EventSource') || out.includes('/api/action') || out.includes('/api/join')) {
  console.error('old transport references remain after patch');
  process.exit(1);
}
/* Optimization pass (2026-12-18): split CSS/JS into content-hashed,
   minified, immutable-cacheable assets. The HTML shell shrinks from ~178KB
   to ~15KB and repeat visits load JS/CSS from cache (service worker too),
   instead of re-downloading everything no-store on every visit. */
const pubDir = new URL('../public/', import.meta.url);
for (const f of readdirSync(pubDir)) if (/^app-[a-f0-9]+\.(js|css)$/.test(f)) unlinkSync(new URL(f, pubDir));
const hash = s => createHash('sha256').update(s).digest('hex').slice(0, 10);
const styleM = out.match(/<style>([\s\S]*?)<\/style>/);
const scriptM = out.match(/<script>([\s\S]*?)<\/script>/);
if (!styleM || !scriptM) { console.error('style/script blocks not found'); process.exit(1); }
const css = transformSync(styleM[1], { loader: 'css', minify: true }).code;
const js = transformSync(scriptM[1], { loader: 'js', minify: true, target: 'es2020', charset: 'utf8' }).code;
const cssName = `app-${hash(css)}.css`, jsName = `app-${hash(js)}.js`;
writeFileSync(new URL(cssName, pubDir), css);
writeFileSync(new URL(jsName, pubDir), js);
out = out.replace(styleM[0], `<link rel="stylesheet" href="/${cssName}">`)
         .replace(scriptM[0], `<script src="/${jsName}" defer></script>`);
/* Service worker with a cache name tied to this build's assets. */
const swSrc = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');
const sw = swSrc.replace('__CACHE__', 'sa-' + hash(css + js + swSrc));
writeFileSync(new URL('sw.js', pubDir), sw);
writeFileSync(new URL('../public/index.html', import.meta.url), out);
console.log('cloudflare/public/index.html written', out.length, 'bytes;',
  cssName, css.length, 'bytes;', jsName, js.length, 'bytes');
