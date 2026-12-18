// Content banks + country/region tables, extracted verbatim from ../server.js
// (same icebreakers, Would-You-Rather questions, regions). Regenerate by
// re-extracting if server.js content changes.
// ---------------------------------------------------------------- content banks
const ICEBREAKERS_EN = [
  "What's a small thing that made you smile this week?",
  "If you could teleport anywhere for one hour, where would you go?",
  "What's the best meal you've ever had, and who were you with?",
  "Which song have you had on repeat lately?",
  "What's a skill you wish you'd learned as a kid?",
  "Beach sunrise or mountain sunset — and why?",
  "What's the weirdest compliment you've ever received?",
  "If your life had a movie title today, what would it be?",
  "What's one thing you're quietly proud of?",
  "Tea, coffee, or something else entirely?",
  "What's a place in your city that tourists never find?",
  "If you won a free weekend anywhere, who would you take?",
  "What's the last thing you learned from a stranger?",
  "Which fictional world would you live in for a month?",
  "What's your most-used emoji, honestly?",
  "What's a childhood snack you still crave?",
  "If you could ask your future self one question, what would it be?",
  "What's the kindest thing someone did for you recently?",
  "Morning person or night owl — and has it changed over time?",
  "What's a hobby you'd try if money and time didn't matter?",
  "Which language do you dream in?",
  "What's one unpopular opinion you'll defend?",
];
const ICEBREAKERS_HINGLISH = [
  "Aaj ka din kaisa gaya, sach me?",
  "Chai ya coffee — aur din me kitni baar?",
  "Tumhare sheher ki sabse best jagah kaunsi hai jo bahar walo ko nahi pata?",
  "Last time kab bina wajah hasse the?",
  "Agar ek din ke liye kahin bhi ja sakte, kahan jaate?",
  "Ghar ka khana ya bahar ka — aur favourite dish?",
  "Kaunsa gaana aajkal loop par chal raha hai?",
  "Bachpan ki kaunsi cheez sabse zyada miss karte ho?",
  "Agar lottery lag jaye to pehli cheez kya kharidoge?",
  "Tumhari life par film bane to title kya hoga?",
  "Subah jaldi uthne wale ho ya raat ke ullu?",
  "Ek aisi skill jo seekhna chahte ho par time nahi milta?",
  "Sabse ajeeb compliment jo kabhi mila ho?",
  "Pahad ya samundar — dil kahan khichta hai?",
  "Aakhri baar kisi ajnabi ne tumhari madad kab ki thi?",
  "Tumhara sabse zyada use hone wala emoji kaunsa hai?",
  "Agar ek superpower mile to kaunsi loge?",
  "School ke din ya college ke — kaun se better the?",
  "Ek chhoti si cheez jo tumhe khush kar deti hai?",
  "Barish me bheegna ya khidki se dekhna?",
  "Apne future self se ek sawal pooch sakte to kya poochte?",
  "Koi aisi baat jo tumne kabhi kisi ko nahi batayi — halki si wali?",
];

const ICEBREAKERS_ES = [
  "¿Qué cosa pequeña te hizo sonreír esta semana?",
  "Si pudieras teletransportarte a cualquier lugar por una hora, ¿a dónde irías?",
  "¿Cuál es la mejor comida que has probado y con quién estabas?",
  "¿Qué canción tienes en repetición últimamente?",
  "¿Amanecer en la playa o atardecer en la montaña? ¿Por qué?",
  "¿Té, café u otra cosa?",
  "¿Qué dulce de tu infancia todavía se te antoja?",
  "Si tuvieras un superpoder, ¿cuál elegirías?",
];
const ICEBREAKERS_AR = [
  "ما الشيء الصغير الذي جعلك تبتسم هذا الأسبوع؟",
  "إذا استطعت الانتقال فوراً إلى أي مكان لساعة واحدة، إلى أين ستذهب؟",
  "ما ألذ وجبة تناولتها في حياتك، ومع من كنت؟",
  "ما الأغنية التي تكرر سماعها هذه الأيام؟",
  "شروق الشمس على الشاطئ أم غروبها في الجبال؟ ولماذا؟",
  "شاي أم قهوة أم شيء آخر تماماً؟",
  "ما حلوى طفولتك التي ما زلت تشتهيها؟",
  "لو حصلت على قوة خارقة، ماذا ستختار؟",
];
const ICEBREAKERS_TR = [
  "Bu hafta seni gülümseten küçük şey neydi?",
  "Bir saatliğine istediğin yere ışınlanabilsen nereye giderdin?",
  "Yediğin en güzel yemek neydi ve kiminleydin?",
  "Son zamanlarda hangi şarkıyı tekrar tekrar dinliyorsun?",
  "Sahilde gün doğumu mu, dağda gün batımı mı? Neden?",
  "Çay mı, kahve mi, yoksa bambaşka bir şey mi?",
  "Çocukluğundan hâlâ canının çektiği atıştırmalık nedir?",
  "Bir süper gücün olsa hangisini seçerdin?",
];
const ICEBREAKERS_ID = [
  "Hal kecil apa yang membuatmu tersenyum minggu ini?",
  "Kalau bisa teleportasi ke mana saja selama satu jam, kamu mau ke mana?",
  "Makanan terenak yang pernah kamu coba apa, dan bersama siapa?",
  "Lagu apa yang lagi kamu putar berulang-ulang?",
  "Sunrise di pantai atau sunset di gunung? Kenapa?",
  "Teh, kopi, atau yang lain?",
  "Jajanan masa kecil apa yang masih kamu kangenin?",
  "Kalau dapat satu kekuatan super, kamu pilih apa?",
];
const ICEBREAKERS_HI = [
  "इस हफ़्ते किस छोटी-सी बात ने तुम्हें मुस्कुराया?",
  "एक घंटे के लिए कहीं भी जा सको तो कहाँ जाओगे?",
  "सबसे स्वादिष्ट खाना कौन-सा खाया है, और किसके साथ थे?",
  "आजकल कौन-सा गाना बार-बार सुन रहे हो?",
  "समुद्र किनारे सुबह या पहाड़ों में शाम? क्यों?",
  "चाय, कॉफ़ी, या कुछ और?",
  "बचपन की कौन-सी चीज़ आज भी खाने का मन करता है?",
  "एक सुपरपावर मिले तो कौन-सी चुनोगे?",
];
const ICE_BANKS = { English: ICEBREAKERS_EN, Hinglish: ICEBREAKERS_HINGLISH, Hindi: ICEBREAKERS_HI,
  Spanish: ICEBREAKERS_ES, Arabic: ICEBREAKERS_AR, Turkish: ICEBREAKERS_TR, Indonesian: ICEBREAKERS_ID };
const UI_TO_BANK = { en:'English', hi:'Hindi', hinglish:'Hinglish', es:'Spanish', ar:'Arabic', tr:'Turkish', id:'Indonesian', ms:'Indonesian' };
function iceBankFor(client) {
  const byUi = UI_TO_BANK[client.prefs.uiLang];
  if (byUi) return ICE_BANKS[byUi];
  return ICE_BANKS[client.prefs.lang] || ICEBREAKERS_EN;
}
const WYR = [
  ["Always speak in rhymes", "Always sing instead of speaking"],
  ["Live without music for a month", "Live without movies/shows for a month"],
  ["Know every language", "Play every instrument"],
  ["Travel to the past once", "Travel to the future once"],
  ["Always be 10 minutes early", "Always be exactly on time"],
  ["Have unlimited chai/coffee", "Have unlimited snacks"],
  ["Fly like a bird", "Swim like a fish"],
  ["Live in the mountains", "Live by the sea"],
  ["Always whisper", "Always speak loudly"],
  ["Give up your phone for a week", "Give up TV/streaming for a month"],
  ["Know how every magic trick works", "Never be fooled by a lie"],
  ["Eat the same favourite meal daily", "Never eat the same meal twice"],
  ["Be able to pause time", "Be able to rewind 10 seconds"],
  ["Always know the time", "Always know the way"],
  ["Have a personal chef", "Have a personal driver"],
  ["Read minds for a day", "Be invisible for a day"],
  ["Live without internet for a month", "Live without AC/fan for a month"],
  ["Only whisper your secrets", "Only shout your opinions"],
  ["Travel every country slowly", "Visit one favourite place every year"],
  ["Always win at games", "Always win at arguments"],
];


// ---------------------------------------------------------------- regions (worldwide)
const REGION_CODES = {
  'South Asia': 'AF BD BT IN MV NP PK LK',
  'Southeast Asia': 'BN KH ID LA MM MY PH SG TH TL VN',
  'East Asia': 'CN HK JP KP KR MN MO TW',
  'Middle East': 'AE BH CY IL IQ IR JO KW LB OM PS QA SA SY TR YE',
  'Europe': 'AD AL AM AT AZ BA BE BG BY CH CZ DE DK EE ES FI FR GB GE GR HR HU IE IS IT LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SK SM UA VA XK',
  'North America': 'CA US',
  'Latin America': 'AG AR BB BO BR BS BZ CL CO CR CU DM DO EC GD GT GY HN HT JM KN LC MX NI PA PE PY SR SV TT UY VC VE',
  'Africa': 'AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG ER ET GA GH GM GN GQ GW KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RW SC SD SL SN SO SS ST SZ TD TG TN TZ UG ZA ZM ZW',
  'Oceania': 'AU FJ KI MH FM NR NZ PG PW SB TO TV VU WS',
};
const COUNTRY_REGION = {};
for (const [region, codes] of Object.entries(REGION_CODES))
  for (const c of codes.split(' ')) COUNTRY_REGION[c] = region;
const CHAT_LANGS = ['Any','English','Hindi','Hinglish','Spanish','Portuguese','French','Arabic','Turkish','Russian','Indonesian','Malay','Chinese','Bengali','Urdu','German','Japanese','Korean'];
const UI_LANGS = ['en','hi','hinglish','es','pt','fr','ar','tr','ru','id','ms','zh','bn','ur'];

export { ICEBREAKERS_EN, ICE_BANKS, UI_TO_BANK, iceBankFor, WYR, REGION_CODES, COUNTRY_REGION, CHAT_LANGS, UI_LANGS };
