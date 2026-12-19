// Preferences accuracy: specific choices must actually prefer matching
// partners, "Any" must not outrank an exact match, and "Preference match"
// must only be claimed when a specific wish was really met. Matching stays
// instant/random otherwise (soft tie-break, never a wait).
import { readFileSync } from 'node:fs';
import { COUNTRY_REGION } from './src/content.js';

let pass = 0, fail = 0;
const check = (name, cond) => { cond ? pass++ : fail++; console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); };

const worker = readFileSync(new URL('./src/worker.js', import.meta.url), 'utf8');
const node = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

function loadCompat(src) {
  const bridges = src.match(/const LANG_BRIDGES = \[[\s\S]*?\];/)[0];
  const fns = src.match(/function langScore\(a, b\) \{[\s\S]*?\n\}\n(?=const randInt|function blockedPair)/)[0];
  return new Function('COUNTRY_REGION', bridges + fns + '; return compatScore;')(COUNTRY_REGION);
}
const C = (lang = 'Any', vibe = 'Any', tags = [], country = 'IN', region = 'anywhere') =>
  ({ prefs: { lang, vibe, tags, country, region } });

for (const [name, src] of [['worker', worker], ['node', node]]) {
  const compat = loadCompat(src);
  check(name + ': all-Any is anyone, not preference', compat(C(), C()).prefOk === false);
  check(name + ': same language is preference', compat(C('English'), C('English')).prefOk === true);
  const exact = compat(C('English', 'Funny'), C('English', 'Funny')).score;
  const oneAny = compat(C('English', 'Funny'), C('English', 'Any')).score;
  const mismatch = compat(C('English', 'Funny'), C('English', 'Deep talk')).score;
  check(name + ': exact vibe > one Any > vibe mismatch', exact > oneAny && oneAny > mismatch);
  check(name + ': Hindi/Hinglish bridge is preference',
    compat(C('Hindi', 'Casual'), C('Hinglish', 'Casual')).prefOk === true);
  check(name + ': language mismatch is not preference (random fallback)',
    compat(C('English', 'Funny'), C('Hindi', 'Funny')).prefOk === false);
  check(name + ': shared interest alone is preference',
    compat(C('Any', 'Any', ['music']), C('Any', 'Any', ['music', 'food'])).prefOk === true);
  check(name + ': same-region met (IN-PK)', compat(
    C('Any', 'Any', [], 'IN', 'same-region'), C('Any', 'Any', [], 'PK')).prefOk === true);
  check(name + ': same-region unmet (IN-US) not preference', compat(
    C('Any', 'Any', [], 'IN', 'same-region'), C('Any', 'Any', [], 'US')).prefOk === false);
  check(name + ': same-region unknown country not claimed', compat(
    C('Any', 'Any', [], 'IN', 'same-region'), C('Any', 'Any', [], 'XX')).prefOk === false);
  check(name + ': different-country met (IN-BR)', compat(
    C('Any', 'Any', [], 'IN', 'different-country'), C('Any', 'Any', [], 'BR')).prefOk === true);
  check(name + ': different-country unmet (IN-IN) not preference', compat(
    C('Any', 'Any', [], 'IN', 'different-country'), C('Any', 'Any', [], 'IN')).prefOk === false);
  // Pair choice among 3 waiting: Funny seeker prefers Funny over Any.
  const a = C('English', 'Funny'), b = C('English', 'Any'), c = C('English', 'Funny');
  check(name + ': best pair picks exact vibe partner',
    compat(a, c).score > compat(a, b).score);
}

check('client: active prefs summary on home', html.includes('id="prefSummary"') && html.includes('prefSummaryText'));
check('client: reset preferences button', html.includes('id="prefReset"') && html.includes('defaultPrefs()'));
check('client: PREF_STR covers 14 UI languages',
  (html.match(/const PREF_STR=\{([\s\S]*?)\};/)?.[1].match(/^\w+:\[/gm) || []).length === 14);
check('client: vibe labels localized (no hardcoded Any vibe)',
  !html.includes("v==='Any'?'Any vibe'") && html.includes('vibeLabel'));
check('client: saved prefs validated on load',
  html.includes("if(!VIBES.includes(prefs.vibe))") && html.includes("includes(prefs.region)"));
check('client: queue screen clean (no prefs pill/note clutter)', !html.includes('id="qPrefs"') && !html.includes('id="qNote"'));

console.log(`\nprefs-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
