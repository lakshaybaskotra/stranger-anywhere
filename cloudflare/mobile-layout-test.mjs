// Regression: 2026-12-18 mobile stuck chat — game panel pushed Skip/composer
// under the fixed bottom nav, page could not scroll (Lakshay screenshot).
import { readFileSync } from 'node:fs';
const s = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
let n = 0, fail = 0;
const t = (name, ok) => { n++; if (!ok) { fail++; console.log('FAIL', name); } else console.log('ok', name); };
t('header Skip button exists', s.includes('id="skipTopBtn"'));
t('header Skip wired to skip flow', s.includes("$('skipTopBtn').onclick"));
t('game panel close button', s.includes('id="gClose"') && s.includes("$('gClose').onclick"));
t('bottom nav hidden during chat', s.includes('body[data-screen="chat"] .bottomnav{display:none}'));
t('chat is 100dvh no page scroll', s.includes('body[data-screen="chat"]{height:100dvh;overflow:hidden}'));
t('game panel shrinks + scrolls internally', /\.chat>\.games\.on\{[^}]*max-height:42dvh[^}]*overflow-y:auto/.test(s));
t('messages flex shrink with floor', s.includes('.chat>.msgs{flex:1 1 auto;min-height:48px'));
t('composer pinned flex-none', /\.composer\{flex:none/.test(s));
t('attach sheet capped + scrolls', /\.chat>\.attachsheet\.on\{[^}]*max-height:36dvh[^}]*overflow-y:auto/.test(s));
t('panel stays open on propose (no close in startGame)', !/startGame[\s\S]{0,300}gPanel.*remove/.test(s.slice(s.indexOf('window.startGame'),s.indexOf('window.startGame')+400)));
t('consent rendered inside panel', s.includes('gProposal.role===\'recipient\'') && s.includes('data-act="acceptGame"'));
t('incoming proposal opens panel', s.includes("game_proposed:d=>{gProposal={game:d.game,role:'recipient'};curGame=d.game"));
console.log(`mobile-layout ${n - fail}/${n}`);
process.exit(fail ? 1 : 0);
