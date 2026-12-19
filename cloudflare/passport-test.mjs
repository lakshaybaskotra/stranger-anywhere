/* Passport flags + stamp animation regression checks (static, no server). */
import { readFileSync } from 'node:fs';
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const t = (name, ok) => { ok ? pass++ : fail++; console.log((ok ? 'ok  ' : 'FAIL') + ' ' + name); };

t('passport count + progress bar', html.includes('id="ppCount"') && html.includes('id="ppBar"'));
t('collected flag cards use real flag images', html.includes("flagTag(c,'flag-stamp',1)") && html.includes('.stampcard img.flag-stamp'));
t('uncollected greyed grid', html.includes('id="stillGrid"') && html.includes('filter:grayscale(1)') && html.includes("flagTag(c,'flag-still',1)"));
t('uncollected built only when panel open (no 190-flag load)', html.includes("panel.classList.contains('on')"));
t('stamp toast with flag + country + count', html.includes('id="stampToast"') && html.includes('showStampToast') && html.includes("flagTag(code,'flag-pop')"));
t('stamp-in animation + confetti-lite', html.includes('@keyframes stampIn') && html.includes('@keyframes confFall'));
t('reduced motion: no confetti, no pop animation', html.includes('prefers-reduced-motion:reduce){.stamp-pop{animation:none}') && html.includes("matchMedia('(prefers-reduced-motion: reduce)')"));
t('earned only after both sides spoke', html.includes('chatTalk.me<1||chatTalk.them<1') && html.includes('noteTalk(cls)'));
t('no stamp on mere match', !html.includes("show('chat');stamp(") && html.includes('chatTalk={me:0,them:0,earned:false}'));
t('new-country detection', html.includes('const isNew=!!valid&&!p[valid]') && html.includes('if(r.isNew)showStampToast'));
t('local only storage', html.includes("localStorage.setItem('ajnabi_passport'") && !/fetch\([^)]*passport/.test(html));
t('unknown country earns no flag', html.includes('const valid=flagCode(code)'));
console.log(`passport: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
