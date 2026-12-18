package com.meetastrangeranywhere.app;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * The web UI's own 14-language strings, extracted from public/index.html into
 * assets/strings.json. Nothing here was retranslated, so the app and the site
 * say the same thing in every language. Strings that exist only in the app
 * (offline, retry, server setup) live in EXTRA below; languages that don't
 * have them yet fall back to English rather than showing a key.
 */
public final class Strings {
    public final JSONObject root;
    public String lang = "en";
    private final List<String> keys = new ArrayList<>();

    public Strings(Context c) throws Exception {
        try (InputStream in = c.getAssets().open("strings.json")) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[8192]; int n;
            while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
            root = new JSONObject(new String(b.toByteArray(), StandardCharsets.UTF_8));
        }
        JSONArray k = root.getJSONArray("K");
        for (int i = 0; i < k.length(); i++) keys.add(k.getString(i));
    }

    public List<String[]> uiLangs() {
        List<String[]> out = new ArrayList<>();
        JSONArray a = root.optJSONArray("UI_LANGS");
        for (int i = 0; a != null && i < a.length(); i++) {
            JSONArray p = a.optJSONArray(i);
            if (p != null) out.add(new String[]{p.optString(0), p.optString(1).trim()});
        }
        return out;
    }

    public List<String> list(String name) {
        List<String> out = new ArrayList<>();
        JSONArray a = root.optJSONArray(name);
        for (int i = 0; a != null && i < a.length(); i++) out.add(a.optString(i));
        return out;
    }

    public String t(String key) {
        JSONObject i = root.optJSONObject("I");
        String row = i == null ? "" : i.optString(lang, i.optString("en"));
        String[] parts = row.split("\\|", -1);
        int idx = keys.indexOf(key);
        if (idx < 0 || idx >= parts.length || parts[idx].isEmpty()) {
            String en = i == null ? "" : i.optString("en");
            String[] e = en.split("\\|", -1);
            return idx >= 0 && idx < e.length ? e[idx] : key;
        }
        return parts[idx];
    }

    /** Indexed banks: FROM, GAME_STR, HIST_STR, NOTICE_STR. */
    public String bank(String name, int idx) {
        JSONObject o = root.optJSONObject(name);
        if (o == null) return "";
        JSONArray a = o.optJSONArray(lang);
        if (a == null || idx >= a.length() || a.optString(idx).isEmpty()) a = o.optJSONArray("en");
        return a == null ? "" : a.optString(idx);
    }

    public String gameName(String g) {
        JSONObject o = root.optJSONObject("GNAME");
        return o == null ? g : o.optString(g, g);
    }

    public Map<String, List<String>> regions() {
        Map<String, List<String>> out = new java.util.LinkedHashMap<>();
        JSONObject o = root.optJSONObject("REGIONS");
        if (o == null) return out;
        JSONArray names = o.names();
        for (int i = 0; names != null && i < names.length(); i++) {
            String r = names.optString(i);
            List<String> codes = new ArrayList<>();
            for (String c : o.optString(r).split(" ")) if (!c.isEmpty()) codes.add(c);
            out.put(r, codes);
        }
        return out;
    }

    public String countryName(String code) {
        if (code == null || code.equals("XX")) return bank("FROM", 1);
        Locale ui = "hinglish".equals(lang) ? Locale.ENGLISH : new Locale(lang);
        String n = new Locale("", code).getDisplayCountry(ui);
        return n == null || n.isEmpty() ? code : n;
    }

    public String x(String key) {
        Map<String, String> m = EXTRA.get(lang);
        if (m != null && m.containsKey(key)) return m.get(key);
        String v = EXTRA.get("en").get(key);
        return v == null ? key : v;
    }

    private static final Map<String, Map<String, String>> EXTRA = new HashMap<>();
    private static void put(String lang, String... kv) {
        Map<String, String> m = new HashMap<>();
        for (int i = 0; i + 1 < kv.length; i += 2) m.put(kv[i], kv[i + 1]);
        EXTRA.put(lang, m);
    }
    static {
        put("en",
            "settings", "Settings", "server", "Server address", "serverWhy", "The backend isn't deployed yet, so the app needs an address to connect to. On a computer on the same Wi-Fi run HOST=0.0.0.0 node server.js, then enter its address, like 192.168.1.5:3000.",
            "connect", "Connect", "connecting", "Connecting…", "offline", "No connection. Retrying…", "reconnecting", "Reconnecting…",
            "cantReach", "Couldn't reach that server. Check the address and that it's running.", "send", "Send",
            "retry", "Not sent — tap to retry", "sending", "Sending", "sentTick", "Sent",
            "typing", "typing…", "today", "Today", "yesterday", "Yesterday",
            "youLeft", "You ended this chat.", "theyLeft", "The stranger left.", "skipped", "Chat skipped.",
            "blockedMsg", "Blocked. You won't be matched with them again this session.", "reportedMsg", "Reported and blocked. Thank you.",
            "newIce", "New question", "more", "More", "history", "History", "appLang", "App language",
            "save", "Save", "inviteCode", "Invite code", "joinCode", "Join with a code", "createInvite", "Create invite link",
            "waitingInvite", "Waiting for them to open the link…", "share", "Share", "copied", "Copied",
            "deleteAll", "Delete all history", "sureDelete", "Delete every saved chat on this phone? This can't be undone.",
            "export", "Export .txt", "back", "Back", "localTime", "their time", "shared", "Shared interests",
            "chatLost", "The connection dropped for too long and this chat ended. Messages weren't stored, so it can't be resumed.",
            "searchingNote", "Trying your preferences first. No match in about 15 seconds and we'll match you with anyone who's waiting.",
            "alone", "Nobody else is waiting right now. Stay here and we'll match you the moment someone arrives.",
            "rules", "Rules", "privacy", "Privacy", "notShared", "Country not shared",
            "pickCountry", "Your country", "optional", "Optional", "done", "Done",
            "wyrOr", "or", "youPicked", "You picked", "theyPicked", "They picked", "samePick", "You picked the same thing.",
            "score", "Score", "secretWas", "The number was", "locked", "Locked in. Waiting for them…",
            "socialLocked", "Social swap unlocks after 10 messages or one finished game.",
            "queueWait", "Waiting", "gateTitle", "Before you start",
            "next", "Next", "skipIntro", "Skip", "getStarted", "Get started",
            "ob1t", "Someone is awake, somewhere", "ob1b", "One tap matches you with one real person in a random country. You see their flag and country. They see yours.",
            "ob2t", "No names. No profiles.", "ob2b", "Anonymous text chat. No sign-up, no followers, no AI — just a stranger, and a question to break the ice.",
            "ob3t", "Yours stays yours", "ob3b", "Chats are saved only on this phone, never on a server. Speak freely — Skip, Block or Report anytime. 18+ only.",
            "notif", "Notifications", "notifWhy", "Know when a stranger arrives or replies, even with the app in the background.",
            "sounds", "Sounds", "haptics", "Vibration", "replayIntro", "Welcome tour", "about", "About",
            "notifMatch", "A stranger is here", "notifMatchB", "Someone from {c} wants to talk.",
            "notifMsg", "New message", "allowNotif", "Allow notifications");
        put("hinglish",
            "settings", "Settings", "server", "Server address", "serverWhy", "Backend abhi deploy nahi hai, isliye app ko connect karne ke liye address chahiye. Same Wi-Fi par computer me HOST=0.0.0.0 node server.js chalao, phir uska address daalo, jaise 192.168.1.5:3000.",
            "connect", "Connect karo", "connecting", "Connect ho raha hai…", "offline", "Connection nahi hai. Dobara try kar rahe hain…", "reconnecting", "Dobara connect ho raha hai…",
            "cantReach", "Us server tak nahi pahunche. Address check karo aur dekho server chal raha hai ya nahi.", "send", "Bhejo",
            "retry", "Nahi gaya — dobara bhejne ke liye tap karo", "typing", "likh rahe hain…", "today", "Aaj", "yesterday", "Kal",
            "theyLeft", "Ajnabi chala gaya.", "newIce", "Naya sawal", "more", "Aur", "back", "Wapas", "done", "Ho gaya",
            "alone", "Abhi koi aur wait nahi kar raha. Yahi ruko, koi aate hi match kar denge.",
            "chatLost", "Connection zyada der gaya raha aur ye chat khatam ho gayi. Messages store nahi hote, isliye wapas nahi aayegi.",
            "gateTitle", "Shuru karne se pehle", "share", "Share karo", "copied", "Copy ho gaya");
        put("hi",
            "settings", "सेटिंग्स", "server", "सर्वर पता", "connect", "कनेक्ट करें", "connecting", "कनेक्ट हो रहा है…",
            "offline", "कनेक्शन नहीं है। फिर कोशिश कर रहे हैं…", "typing", "लिख रहे हैं…", "today", "आज", "yesterday", "कल",
            "send", "भेजें", "retry", "नहीं गया — फिर भेजने के लिए टैप करें", "back", "वापस", "done", "हो गया",
            "theyLeft", "अजनबी चला गया।", "newIce", "नया सवाल", "more", "और", "gateTitle", "शुरू करने से पहले");
    }
}
