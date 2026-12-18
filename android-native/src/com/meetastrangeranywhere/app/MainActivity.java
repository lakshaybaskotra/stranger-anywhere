package com.meetastrangeranywhere.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.TextWatcher;
import android.text.method.LinkMovementMethod;
import android.text.style.ClickableSpan;
import android.text.style.ForegroundColorSpan;
import android.text.style.UnderlineSpan;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.*;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.pm.PackageManager;
import android.media.MediaPlayer;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Stranger Anywhere, native. The whole interface lives on the phone;
 * only matching and chat traffic go to the server. Real humans only — there
 * is no AI anywhere in this app, no demo chat and no invented activity.
 */
public class MainActivity extends Activity implements Api.Listener {
    /** Set this to the deployed HTTPS address and the setup screen disappears. */
    static final String DEFAULT_SERVER = "";

    Ui ui; Strings S; Store store; Api api;
    final Handler h = new Handler(Looper.getMainLooper());
    String screen = "home";
    int online = -1, inQueue = 0, queuePos = 0;
    boolean connected = false, pendingQueue = false, pendingInviteJoin = false, pendingInviteCreate = false;
    String inviteToJoin = null, myInvite = null;

    static class Msg {
        String text; boolean mine; long at; int state; String system;
        Msg(String t, boolean m, long a, int s) { text=t; mine=m; at=a; state=s; }
    }
    final List<Msg> msgs = new ArrayList<>();
    JSONObject partner, matched;
    String icebreaker = "", sessionId = "", endReason = null;
    long chatStarted = 0, lastTypingSent = 0;
    boolean partnerTyping = false, chatAgainWaiting = false, chatAgainAsked = false;
    boolean foreground = true; int obPage = 0;
    String gameBanner = null; JSONObject activeGame = null, gameResult = null;
    boolean gameLocked = false;
    ListView list; BaseAdapter adapter; TextView statusBar, headerSub, onlineView, queueInfo;
    LinearLayout typingSlot;
    LinearLayout gameSlot, footerSlot;
    EditText input;

    boolean rtl() { return Logic.isRtl(S.lang); }
    String t(String k) { return S.t(k); }
    String x(String k) { return S.x(k); }

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        ui = new Ui(this); store = new Store(this);
        try { S = new Strings(this); } catch (Exception e) { throw new RuntimeException(e); }
        S.lang = store.prefs.getString("uiLang", defaultLang());
        api = new Api(this);
        api.base = store.prefs.getString("server", DEFAULT_SERVER);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        readInvite(getIntent());
        if (!store.prefs.getBoolean("onboarded", false)) showOnboarding(0);
        else if (api.base.isEmpty()) showServerSetup(true); else showHome();
    }

    @Override protected void onResume() { super.onResume(); foreground = true;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) nm.cancelAll(); }
    @Override protected void onPause() { super.onPause(); foreground = false; }

    // ------------------------------------------------------------ sound, haptics, notifications
    void sound(int res) {
        if (!store.prefs.getBoolean("sounds", true)) return;
        try { MediaPlayer mp = MediaPlayer.create(this, res);
            if (mp != null) { mp.setOnCompletionListener(MediaPlayer::release); mp.start(); } }
        catch (Exception ignored) {}
    }
    void buzz(long ms) {
        if (!store.prefs.getBoolean("haptics", true)) return;
        try { Vibrator v = (Vibrator) getSystemService(VIBRATOR_SERVICE);
            if (v != null) v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE)); }
        catch (Exception ignored) {}
    }
    boolean notifAllowed() {
        return Build.VERSION.SDK_INT < 33
            || checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED;
    }
    void notifyUser(String title, String body) {
        if (foreground || !store.prefs.getBoolean("notif", true) || !notifAllowed()) return;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;
        nm.createNotificationChannel(new NotificationChannel("chat", "Chat", NotificationManager.IMPORTANCE_HIGH));
        PendingIntent pi = PendingIntent.getActivity(this, 1,
            new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        // No message content in the notification: anonymous means anonymous,
        // even on a lock screen.
        Notification n = new Notification.Builder(this, "chat")
            .setSmallIcon(R.drawable.ic_stat_dots).setContentTitle(title).setContentText(body)
            .setContentIntent(pi).setAutoCancel(true).build();
        nm.notify(7, n);
    }

    // ------------------------------------------------------------ onboarding
    void showOnboarding(int page) {
        screen = "onboarding"; obPage = page;
        int[] art = {R.drawable.onboard_world, R.drawable.onboard_chat, R.drawable.onboard_shield};
        String[] titles = {x("ob1t"), x("ob2t"), x("ob3t")};
        String[] bodies = {x("ob1b"), x("ob2b"), x("ob3b")};
        LinearLayout r = root(ui.bg);
        LinearLayout body = ui.col();
        body.setPadding(ui.dp(28), ui.dp(36), ui.dp(28), ui.dp(28));
        body.setGravity(Gravity.CENTER_HORIZONTAL);
        ImageView iv = new ImageView(this);
        iv.setImageResource(art[page]);
        iv.setContentDescription(titles[page]);
        body.addView(iv, new LinearLayout.LayoutParams(ui.dp(260), ui.dp(195)));
        TextView title = ui.serif(titles[page], 30); title.setGravity(Gravity.CENTER);
        body.addView(title, ui.match(24));
        TextView sub = ui.text(bodies[page], 16, ui.mut); sub.setGravity(Gravity.CENTER);
        body.addView(sub, ui.match(14));
        LinearLayout dots = ui.row(); dots.setGravity(Gravity.CENTER);
        for (int i = 0; i < 3; i++) {
            TextView d = ui.text("●", 11, i == page ? ui.acc : ui.line);
            d.setPadding(ui.dp(4), 0, ui.dp(4), 0); dots.addView(d);
        }
        body.addView(dots, ui.match(30));
        Button next = ui.button(page == 2 ? x("getStarted") : x("next"), true);
        next.setMinHeight(ui.dp(58));
        next.setOnClickListener(v -> {
            buzz(12);
            if (page < 2) showOnboarding(page + 1);
            else {
                store.prefs.edit().putBoolean("onboarded", true).apply();
                if (Build.VERSION.SDK_INT >= 33 && !notifAllowed())
                    requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 5);
                if (api.base.isEmpty()) showServerSetup(true); else showHome();
            }
        });
        body.addView(next, ui.match(22));
        if (page < 2) {
            Button skip = ui.button(x("skipIntro"), false);
            skip.setOnClickListener(v -> showOnboarding(2));
            body.addView(skip, ui.match(8));
        }
        r.addView(scroll(body), new LinearLayout.LayoutParams(-1, 0, 1f));
        setContentView(r); ui.animateIn(body);
    }

    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); readInvite(i); if (inviteToJoin != null) showHome(); }
    void readInvite(Intent i) {
        if (i != null && i.getData() != null) {
            String c = i.getData().getQueryParameter("invite");
            if (c != null && !c.trim().isEmpty()) inviteToJoin = c.trim().toUpperCase(Locale.ROOT);
        }
    }
    String defaultLang() {
        String l = Locale.getDefault().getLanguage();
        for (String[] p : S.uiLangs()) if (p[0].equals(l)) return l;
        return "en";
    }
    void applyDir(View v) { v.setLayoutDirection(rtl() ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR); }

    JSONObject prefsJson() {
        JSONObject p = new JSONObject();
        try {
            p.put("lang", store.prefs.getString("chatLang", "Any"));
            p.put("uiLang", S.lang);
            p.put("vibe", store.prefs.getString("vibe", "Any"));
            JSONArray tags = new JSONArray();
            for (String s : store.prefs.getString("tags", "").split(",")) if (!s.isEmpty()) tags.put(s);
            p.put("tags", tags);
            p.put("country", store.prefs.getString("country", Logic.guessCountry(Locale.getDefault().getCountry(), TimeZone.getDefault().getID())));
            p.put("region", store.prefs.getString("region", "anywhere"));
            p.put("tz", TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60000);
        } catch (Exception ignored) {}
        return p;
    }

    // ------------------------------------------------------------ connection
    @Override public void onConnection(boolean up, boolean sessionLost) {
        connected = up;
        if (statusBar != null) {
            statusBar.setVisibility(up ? View.GONE : View.VISIBLE);
            statusBar.setText(x("reconnecting"));
        }
        if (!up) return;
        if (sessionLost && ("chat".equals(screen) || "searching".equals(screen))) {
            // The server dropped us during the grace window. The chat is really
            // gone, so say that instead of leaving a live-looking dead screen.
            if ("chat".equals(screen)) { endReason = "lost"; saveChat(); renderChatFooter(); toast(x("chatLost")); }
            else showHome();
            return;
        }
        if (pendingQueue) { pendingQueue = false; sendQueue(); }
        if (pendingInviteJoin) { pendingInviteJoin = false; joinInvite(); }
        if (pendingInviteCreate) { pendingInviteCreate = false; api.action("create_invite"); }
    }

    void ensureConnected() { api.setPrefs(prefsJson()); api.connect(); }

    @Override public void onEvent(String name, JSONObject d) {
        switch (name) {
            case "hello": case "stats":
                online = d.optInt("online", online); inQueue = d.optInt("inQueue", inQueue);
                if (d.has("position") && !d.isNull("position")) queuePos = d.optInt("position");
                refreshOnline(); break;
            case "queued":
                queuePos = d.optInt("position", queuePos); online = d.optInt("online", online);
                if (!"searching".equals(screen)) showSearching(); else refreshOnline();
                break;
            case "matched": onMatched(d); break;
            case "message":
                msgs.add(new Msg(d.optString("text"), false, d.optLong("at", System.currentTimeMillis()), Logic.RECEIVED));
                partnerTyping = false; refreshTyping(); refreshList(true); saveChat();
                if (!foreground) notifyUser(x("notifMsg"), partnerTitle());
                else sound(R.raw.pop);
                break;
            case "typing": partnerTyping = d.optBoolean("on"); refreshTyping();
                h.removeCallbacks(clearTyping); if (partnerTyping) h.postDelayed(clearTyping, 4000); break;
            case "icebreaker": icebreaker = d.optString("text"); if ("chat".equals(screen)) showChat(); break;
            case "notice": toast(d.optString("text")); break;
            case "chat_ended":
                endReason = d.optString("reason", "left"); partnerTyping = false;
                chatAgainWaiting = false; saveChat();
                if ("chat".equals(screen)) renderChatFooter(); else showHome();
                break;
            case "chat_again_requested": chatAgainAsked = true; renderChatFooter(); break;
            case "chat_again_unavailable": case "chat_again_expired":
                chatAgainWaiting = false; chatAgainAsked = false; renderChatFooter(); break;
            case "invite_created": myInvite = d.optString("code"); showInviteWait(); break;
            case "game_proposed": gameBanner = "proposed:" + d.optString("game"); renderGame(); break;
            case "game_proposal_sent": gameBanner = "sent:" + d.optString("game"); renderGame(); break;
            case "game_declined":
                gameBanner = null; toast(S.bank("GAME_STR", "timeout".equals(d.optString("reason")) ? 5 : 4)); renderGame(); break;
            case "game_proposal_expired": case "game_proposal_cancelled":
                gameBanner = null; renderGame(); break;
            case "game_started": activeGame = d; gameResult = null; gameBanner = null; gameLocked = false; renderGame(); break;
            case "game_pick_locked": gameLocked = true; renderGame(); break;
            case "game_partner_picked": break;
            case "game_result": gameResult = d; activeGame = null; gameLocked = false; buzz(25); sound(R.raw.pop); renderGame(); break;
            case "social_requested": toast(t("social").trim() + " — " + d.optString("platform")); break;
            case "social_revealed":
                new AlertDialog.Builder(this).setTitle(t("social").trim())
                        .setMessage(d.optString("platform") + ": " + d.optString("handle"))
                        .setPositiveButton(x("done"), null).show(); break;
            case "social_waiting": toast(S.bank("NOTICE_STR", 4)); break;
            case "session_replaced": api.disconnect(); toast(S.bank("NOTICE_STR", 2)); showHome(); break;
        }
    }
    final Runnable clearTyping = () -> { partnerTyping = false; refreshTyping(); };

    void onMatched(JSONObject d) {
        matched = d; partner = d.optJSONObject("partner");
        icebreaker = d.optString("icebreaker");
        msgs.clear(); endReason = null; activeGame = null; gameResult = null; gameBanner = null;
        chatAgainWaiting = false; chatAgainAsked = false; myInvite = null; inviteToJoin = null;
        sessionId = UUID.randomUUID().toString(); chatStarted = System.currentTimeMillis();
        sound(R.raw.match); buzz(35);
        if (!foreground) notifyUser(x("notifMatch"),
            x("notifMatchB").replace("{c}", partner == null ? "" : S.countryName(partner.optString("country", "XX"))));
        showChat();
    }

    void toast(String s) { if (s != null && !s.isEmpty()) Toast.makeText(this, s, Toast.LENGTH_LONG).show(); }

    // ------------------------------------------------------------ shared bits
    LinearLayout root(int bg) {
        LinearLayout r = ui.col();
        r.setBackgroundColor(bg); applyDir(r);
        statusBar = ui.text(x("reconnecting"), 13, Color.WHITE);
        statusBar.setBackgroundColor(ui.acc); statusBar.setGravity(Gravity.CENTER);
        statusBar.setPadding(ui.dp(12), ui.dp(8), ui.dp(12), ui.dp(8));
        statusBar.setVisibility(connected || api.base.isEmpty() ? View.GONE : View.VISIBLE);
        r.addView(statusBar, new LinearLayout.LayoutParams(-1, -2));
        return r;
    }

    LinearLayout topBar(String title, Runnable back) {
        LinearLayout bar = ui.row();
        bar.setPadding(ui.dp(8), ui.dp(10), ui.dp(12), ui.dp(10));
        bar.setBackgroundColor(ui.bg);
        if (back != null) {
            Button b = ui.chip(rtl() ? "›" : "‹", false);
            b.setTextSize(22); b.setContentDescription(x("back"));
            b.setOnClickListener(v -> back.run());
            bar.addView(b, new LinearLayout.LayoutParams(ui.dp(52), ui.dp(48)));
        } else bar.addView(ui.logo(34));
        TextView tv = ui.text(title, 18, ui.txt);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setPadding(ui.dp(10), 0, ui.dp(10), 0);
        bar.addView(tv, new LinearLayout.LayoutParams(0, -2, 1f));
        return bar;
    }

    ScrollView scroll(View inner) {
        ScrollView s = new ScrollView(this);
        s.setFillViewport(true); s.addView(inner);
        return s;
    }

    void refreshOnline() {
        if (onlineView != null) onlineView.setText(online < 0 ? "" : "● " + t("online").replace("{n}", String.valueOf(online)));
        if (queueInfo != null && "searching".equals(screen)) {
            queueInfo.setText(inQueue <= 1 ? x("alone")
                    : t("position") + " " + queuePos + " · " + t("online").replace("{n}", String.valueOf(Math.max(online, 0))));
        }
    }

    // ------------------------------------------------------------ server setup
    void showServerSetup(boolean first) {
        screen = "server";
        LinearLayout r = root(ui.bg);
        LinearLayout body = ui.col(); body.setPadding(ui.dp(24), ui.dp(40), ui.dp(24), ui.dp(24));
        body.addView(ui.logo(56));
        body.addView(ui.serif("Stranger\nAnywhere", 34), ui.match(16));
        body.addView(ui.text(S.bank("HIST_STR", 9), 16, ui.mut), ui.match(12));
        body.addView(ui.text(x("server"), 15, ui.txt), ui.match(28));
        EditText e = new EditText(this);
        e.setHint("192.168.1.5:3000"); e.setText(api.base);
        e.setSingleLine(true); e.setMinHeight(ui.dp(56)); e.setTextColor(ui.txt);
        e.setHintTextColor(ui.mut); e.setBackground(ui.round(ui.panel, 13, ui.line));
        e.setPadding(ui.dp(16), ui.dp(12), ui.dp(16), ui.dp(12));
        e.setInputType(android.text.InputType.TYPE_TEXT_VARIATION_URI);
        body.addView(e, ui.match(8));
        body.addView(ui.text(x("serverWhy"), 14, ui.mut), ui.match(12));
        Button go = ui.button(x("connect"), true);
        TextView err = ui.text("", 14, ui.bad);
        go.setOnClickListener(v -> {
            String url = Logic.normalizeServer(e.getText().toString());
            if (url.isEmpty()) { err.setText(x("cantReach")); return; }
            go.setEnabled(false); go.setText(x("connecting"));
            api.disconnect(); api.base = url; api.clientId = null;
            api.stats((j, ex) -> {
                go.setEnabled(true); go.setText(x("connect"));
                if (ex != null || j == null || j.optInt("_status") != 200) { err.setText(x("cantReach")); return; }
                online = j.optInt("online", -1);
                store.prefs.edit().putString("server", url).apply();
                showHome();
            });
        });
        body.addView(go, ui.match(20));
        body.addView(err, ui.match(10));
        if (!first) {
            Button back = ui.button(x("back"), false);
            back.setOnClickListener(v -> showSettings());
            body.addView(back, ui.match(8));
        }
        r.addView(scroll(body), new LinearLayout.LayoutParams(-1, 0, 1f));
        setContentView(r);
    }

    // ------------------------------------------------------------ home
    void showHome() {
        screen = "home"; queueInfo = null;
        LinearLayout r = root(ui.bg);
        LinearLayout bar = topBar("Stranger Anywhere", null);
        onlineView = ui.text("", 13, ui.mut);
        onlineView.setBackground(ui.round(ui.panel, 999, ui.line));
        onlineView.setPadding(ui.dp(12), ui.dp(8), ui.dp(12), ui.dp(8));
        bar.addView(onlineView);
        Button set = ui.chip("⚙", false); set.setContentDescription(x("settings"));
        set.setOnClickListener(v -> showSettings());
        LinearLayout.LayoutParams sp = new LinearLayout.LayoutParams(ui.dp(52), ui.dp(48));
        sp.setMarginStart(ui.dp(8)); bar.addView(set, sp);
        r.addView(bar);

        LinearLayout body = ui.col(); body.setPadding(ui.dp(24), ui.dp(26), ui.dp(24), ui.dp(30));
        body.addView(ui.serif(t("headline"), 40), ui.match(0));
        body.addView(ui.text(t("sub"), 16.5f, ui.mut), ui.match(14));

        LinearLayout card = ui.col();
        card.setBackground(ui.round(ui.panel, 18, ui.line));
        card.setPadding(ui.dp(20), ui.dp(20), ui.dp(20), ui.dp(20));
        card.setElevation(ui.dp(2));

        if (inviteToJoin != null) {
            TextView inv = ui.text(t("inviteBanner").trim(), 14.5f, ui.txt);
            inv.setBackground(ui.round(ui.accSoft, 12, 0));
            inv.setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(12));
            card.addView(inv, ui.match(0));
        }

        CheckBox gate = new CheckBox(this);
        gate.setText(S.bank("HIST_STR", 10));
        gate.setTextColor(ui.txt); gate.setTextSize(14.5f);
        gate.setMinHeight(ui.dp(56)); gate.setPadding(ui.dp(4), ui.dp(8), ui.dp(4), ui.dp(8));
        gate.setChecked(store.prefs.getBoolean("gate", false));
        gate.setButtonTintList(android.content.res.ColorStateList.valueOf(ui.acc));
        card.addView(gate, ui.match(inviteToJoin != null ? 14 : 0));
        TextView gateErr = ui.text("", 14, ui.bad);
        card.addView(gateErr, ui.match(2));

        Button start = ui.button(inviteToJoin != null ? t("joinPrivate") : t("start"), true);
        start.setTextSize(17); start.setMinHeight(ui.dp(58));
        start.setOnClickListener(v -> {
            if (!gate.isChecked()) { gateErr.setText(S.bank("NOTICE_STR", 0)); gate.requestFocus(); return; }
            store.prefs.edit().putBoolean("gate", true).apply();
            ensureConnected();
            if (inviteToJoin != null) { if (connected) joinInvite(); else pendingInviteJoin = true; showSearching(); }
            else { showSearching(); if (connected) sendQueue(); else pendingQueue = true; }
        });
        card.addView(start, ui.match(12));

        Button prefs = ui.button(t("prefs") + "  ·  " + prefsSummary(), false);
        prefs.setOnClickListener(v -> showPrefs());
        card.addView(prefs, ui.match(10));
        card.addView(ui.text(t("prefNote"), 13.5f, ui.mut), ui.match(12));
        body.addView(card, ui.match(26));

        LinearLayout row = ui.row();
        Button inv = ui.button(t("invite"), false);
        inv.setOnClickListener(v -> inviteMenu(gate, gateErr));
        Button hist = ui.button(S.bank("HIST_STR", 0), false);
        hist.setOnClickListener(v -> showHistory());
        row.addView(inv, new LinearLayout.LayoutParams(0, -2, 1f));
        LinearLayout.LayoutParams hp = new LinearLayout.LayoutParams(0, -2, 1f); hp.setMarginStart(ui.dp(10));
        row.addView(hist, hp);
        body.addView(row, ui.match(16));

        TextView note = ui.text(S.bank("HIST_STR", 9), 13.5f, ui.mut);
        note.setGravity(Gravity.CENTER);
        body.addView(note, ui.match(26));
        r.addView(scroll(body), new LinearLayout.LayoutParams(-1, 0, 1f));
        setContentView(r); ui.animateIn(body);
        refreshOnline();
        api.stats((j, e) -> { if (j != null && j.optInt("_status") == 200) { online = j.optInt("online"); inQueue = j.optInt("inQueue"); refreshOnline(); } });
    }

    String prefsSummary() {
        String l = store.prefs.getString("chatLang", "Any");
        String v = store.prefs.getString("vibe", "Any");
        String c = store.prefs.getString("country", Logic.guessCountry(Locale.getDefault().getCountry(), TimeZone.getDefault().getID()));
        return ("Any".equals(l) ? "Any language" : l) + ("Any".equals(v) ? "" : " · " + v)
                + (c == null || c.equals("XX") ? "" : " · " + S.countryName(c));
    }

    void sendQueue() {
        try { api.action(new JSONObject().put("type", "queue").put("prefs", prefsJson()), null); }
        catch (Exception ignored) {}
    }
    void joinInvite() {
        try {
            api.action(new JSONObject().put("type", "join_invite").put("code", inviteToJoin).put("prefs", prefsJson()), (j, e) -> {
                if (j == null || !j.optBoolean("ok")) { inviteToJoin = null; toast(S.bank("NOTICE_STR", 1)); showHome(); }
            });
        } catch (Exception ignored) {}
    }

    void inviteMenu(CheckBox gate, TextView gateErr) {
        String[] items = {x("createInvite"), x("joinCode")};
        new AlertDialog.Builder(this).setTitle(t("invite")).setItems(items, (d, w) -> {
            if (!gate.isChecked()) { gateErr.setText(S.bank("NOTICE_STR", 0)); return; }
            store.prefs.edit().putBoolean("gate", true).apply();
            ensureConnected();
            if (w == 0) {
                if (connected) api.action("create_invite"); else pendingInviteCreate = true;
                showSearching();
            } else {
                EditText e = new EditText(this); e.setHint(x("inviteCode")); e.setSingleLine(true);
                e.setPadding(ui.dp(20), ui.dp(16), ui.dp(20), ui.dp(16));
                new AlertDialog.Builder(this).setTitle(x("joinCode")).setView(e)
                        .setPositiveButton(t("joinPrivate"), (dd, ww) -> {
                            inviteToJoin = e.getText().toString().trim().toUpperCase(Locale.ROOT);
                            showSearching();
                            if (connected) joinInvite(); else pendingInviteJoin = true;
                        }).setNegativeButton(t("cancel"), null).show();
            }
        }).show();
    }

    void showInviteWait() {
        screen = "invite";
        LinearLayout r = root(ui.bg);
        r.addView(topBar(t("invite"), () -> { api.action("cancel_invite"); showHome(); }));
        LinearLayout body = ui.col(); body.setPadding(ui.dp(24), ui.dp(30), ui.dp(24), ui.dp(24));
        body.setGravity(Gravity.CENTER_HORIZONTAL);
        body.addView(ui.pulse());
        TextView code = ui.text(myInvite == null ? "" : myInvite, 30, ui.txt);
        code.setTypeface(Typeface.MONOSPACE, Typeface.BOLD); code.setGravity(Gravity.CENTER);
        code.setLetterSpacing(0.12f);
        body.addView(code, ui.match(18));
        body.addView(ui.text(x("waitingInvite"), 15, ui.mut), ui.match(10));
        String link = api.base + "/?invite=" + myInvite;
        Button share = ui.button(x("share"), true);
        share.setOnClickListener(v -> {
            Intent i = new Intent(Intent.ACTION_SEND).setType("text/plain")
                    .putExtra(Intent.EXTRA_TEXT, "Talk to a stranger, anywhere in the world — just us two: " + link);
            startActivity(Intent.createChooser(i, t("invite")));
        });
        body.addView(share, ui.match(22));
        Button copy = ui.button(t("copy"), false);
        copy.setOnClickListener(v -> {
            ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE))
                    .setPrimaryClip(ClipData.newPlainText("invite", link));
            toast(x("copied"));
        });
        body.addView(copy, ui.match(10));
        Button cancel = ui.button(t("cancel"), false);
        cancel.setOnClickListener(v -> { api.action("cancel_invite"); showHome(); });
        body.addView(cancel, ui.match(10));
        r.addView(scroll(body), new LinearLayout.LayoutParams(-1, 0, 1f));
        setContentView(r);
    }

    // ------------------------------------------------------------ preferences
    void pickList(String title, List<String> items, List<String> labels, String current, java.util.function.Consumer<String> done) {
        int sel = Math.max(0, items.indexOf(current));
        new AlertDialog.Builder(this).setTitle(title)
                .setSingleChoiceItems(labels.toArray(new String[0]), sel, (d, w) -> { d.dismiss(); done.accept(items.get(w)); })
                .setNegativeButton(t("cancel"), null).show();
    }

    LinearLayout settingRow(LinearLayout parent, String label, String value, Runnable tap) {
        LinearLayout row = ui.row();
        row.setMinimumHeight(ui.dp(64));
        row.setPadding(ui.dp(16), ui.dp(10), ui.dp(16), ui.dp(10));
        row.setBackground(ui.round(ui.panel, 14, ui.line));
        row.setClickable(true); row.setFocusable(true);
        row.setContentDescription(label + ": " + value);
        TextView l = ui.text(label, 15.5f, ui.txt);
        row.addView(l, new LinearLayout.LayoutParams(0, -2, 1f));
        TextView v = ui.text(value + "  ›", 15, ui.mut);
        v.setGravity(Gravity.END);
        row.addView(v);
        row.setOnClickListener(x -> tap.run());
        parent.addView(row, ui.match(10));
        return row;
    }

    void showPrefs() {
        screen = "prefs";
        LinearLayout r = root(ui.bg);
        r.addView(topBar(t("prefs"), this::showHome));
        LinearLayout body = ui.col(); body.setPadding(ui.dp(20), ui.dp(10), ui.dp(20), ui.dp(30));

        List<String> langs = S.list("CHAT_LANGS");
        List<String> langLabels = new ArrayList<>();
        for (String l : langs) langLabels.add("Any".equals(l) ? "Any language" : l);
        settingRow(body, t("language"), store.prefs.getString("chatLang", "Any"), () ->
                pickList(t("language"), langs, langLabels, store.prefs.getString("chatLang", "Any"),
                        v -> { store.prefs.edit().putString("chatLang", v).apply(); showPrefs(); }));

        List<String> vibes = S.list("VIBES");
        settingRow(body, t("vibe"), store.prefs.getString("vibe", "Any"), () ->
                pickList(t("vibe"), vibes, vibes, store.prefs.getString("vibe", "Any"),
                        v -> { store.prefs.edit().putString("vibe", v).apply(); showPrefs(); }));

        List<String> codes = new ArrayList<>(); codes.add("XX");
        List<String> names = new ArrayList<>(); names.add(x("notShared"));
        List<String[]> cs = new ArrayList<>();
        for (List<String> g : S.regions().values()) for (String c : g) cs.add(new String[]{c, S.countryName(c)});
        cs.sort(Comparator.comparing(a -> a[1]));
        for (String[] c : cs) { codes.add(c[0]); names.add(c[1]); }
        String cur = store.prefs.getString("country", Logic.guessCountry(Locale.getDefault().getCountry(), TimeZone.getDefault().getID()));
        settingRow(body, t("country"), "XX".equals(cur) ? x("notShared") : S.countryName(cur), () ->
                pickList(t("country"), codes, names, cur,
                        v -> { store.prefs.edit().putString("country", v).apply(); showPrefs(); }));

        List<String> reg = Arrays.asList("anywhere", "same-region", "different-country");
        List<String> regL = Arrays.asList(t("rAny"), t("rSame"), t("rDiff"));
        String curR = store.prefs.getString("region", "anywhere");
        settingRow(body, t("region"), regL.get(Math.max(0, reg.indexOf(curR))), () ->
                pickList(t("region"), reg, regL, curR,
                        v -> { store.prefs.edit().putString("region", v).apply(); showPrefs(); }));

        body.addView(ui.text(t("interests"), 15.5f, ui.txt), ui.match(22));
        final List<String> chosen = new ArrayList<>();
        for (String s : store.prefs.getString("tags", "").split(",")) if (!s.isEmpty()) chosen.add(s);
        LinearLayout chips = ui.col();
        List<String> tags = S.list("TAGS");
        for (int i = 0; i < tags.size(); i += 3) {
            LinearLayout row = ui.row();
            for (int j = i; j < Math.min(i + 3, tags.size()); j++) {
                final String tag = tags.get(j);
                Button b = ui.chip(tag, chosen.contains(tag));
                b.setOnClickListener(v -> {
                    if (chosen.contains(tag)) chosen.remove(tag);
                    else if (chosen.size() < 3) chosen.add(tag);
                    store.prefs.edit().putString("tags", String.join(",", chosen)).apply();
                    showPrefs();
                });
                LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-2, ui.dp(48));
                p.setMarginEnd(ui.dp(8)); p.topMargin = ui.dp(8);
                row.addView(b, p);
            }
            chips.addView(row);
        }
        body.addView(chips, ui.match(4));
        body.addView(ui.text(t("prefNote"), 13.5f, ui.mut), ui.match(18));
        Button done = ui.button(x("done"), true);
        done.setOnClickListener(v -> showHome());
        body.addView(done, ui.match(18));
        r.addView(scroll(body), new LinearLayout.LayoutParams(-1, 0, 1f));
        setContentView(r);
    }

    // ------------------------------------------------------------ searching
    void showSearching() {
        screen = "searching";
        LinearLayout r = root(ui.bg);
        LinearLayout body = ui.col();
        body.setGravity(Gravity.CENTER);
        body.setPadding(ui.dp(32), ui.dp(24), ui.dp(32), ui.dp(24));
        body.addView(ui.pulse());
        TextView title = ui.serif(t("queueTitle"), 30); title.setGravity(Gravity.CENTER);
        body.addView(title, ui.match(20));
        TextView note = ui.text(t("queueNote").isEmpty() ? x("searchingNote") : t("queueNote"), 15, ui.mut);
        note.setGravity(Gravity.CENTER);
        body.addView(note, ui.match(12));
        queueInfo = ui.text("", 14, ui.mut); queueInfo.setGravity(Gravity.CENTER);
        body.addView(queueInfo, ui.match(14));
        onlineView = ui.text("", 13, ui.mut); onlineView.setGravity(Gravity.CENTER);
        body.addView(onlineView, ui.match(6));
        Button cancel = ui.button(t("cancel"), false);
        cancel.setOnClickListener(v -> { pendingQueue = false; pendingInviteJoin = false; api.action("cancel_queue"); showHome(); });
        body.addView(cancel, ui.match(30));
        r.addView(body, new LinearLayout.LayoutParams(-1, 0, 1f));
        setContentView(r);
        refreshOnline();
    }

    // ------------------------------------------------------------ chat
    String partnerTitle() {
        if (partner == null) return t("anon");
        String c = partner.optString("country", "XX");
        return "XX".equals(c) ? t("anon") : S.countryName(c);
    }
    String partnerSub() {
        if (partnerTyping) return x("typing");
        if (partner == null) return "";
        List<String> bits = new ArrayList<>();
        String c = partner.optString("country", "XX");
        bits.add("XX".equals(c) ? x("notShared") : S.countryName(c));
        String l = partner.optString("lang"); if (!l.isEmpty() && !"Any".equals(l)) bits.add(l);
        if (partner.has("tz") && !partner.isNull("tz"))
            bits.add(Logic.partnerTime(partner.optInt("tz"), System.currentTimeMillis()) + " " + x("localTime"));
        return String.join(" · ", bits);
    }

    void showChat() {
        screen = "chat";
        LinearLayout r = root(ui.chatBg);

        LinearLayout bar = ui.row();
        bar.setBackgroundColor(ui.panel);
        bar.setPadding(ui.dp(6), ui.dp(8), ui.dp(8), ui.dp(8));
        bar.setElevation(ui.dp(2));
        Button back = ui.chip(rtl() ? "›" : "‹", false);
        back.setTextSize(22); back.setContentDescription(x("back"));
        back.setOnClickListener(v -> confirmLeave());
        bar.addView(back, new LinearLayout.LayoutParams(ui.dp(50), ui.dp(48)));
        // avatar: Two Dots Hello mark, no invented face
        FrameLayout av = new FrameLayout(this);
        av.setBackground(ui.round(ui.accSoft, 999, 0));
        View lg = ui.logo(30);
        FrameLayout.LayoutParams lgp = new FrameLayout.LayoutParams(ui.dp(30), ui.dp(30), Gravity.CENTER);
        av.addView(lg, lgp);
        LinearLayout.LayoutParams avp = new LinearLayout.LayoutParams(ui.dp(46), ui.dp(46));
        avp.setMarginEnd(ui.dp(10));
        bar.addView(av, avp);
        String pc = partner == null ? "XX" : partner.optString("country", "XX");
        ImageView flagIv = ui.flagView(pc, 40, 30, partnerTitle());
        if (flagIv != null) {
            LinearLayout.LayoutParams fp = new LinearLayout.LayoutParams(ui.dp(40), ui.dp(30));
            fp.setMarginEnd(ui.dp(10)); bar.addView(flagIv, fp);
        }
        LinearLayout names = ui.col();
        TextView title = ui.text(partnerTitle(), 17, ui.txt);
        title.setTypeface(Typeface.DEFAULT_BOLD); title.setSingleLine(true);
        headerSub = ui.text(partnerSub(), 13, ui.mut); headerSub.setSingleLine(true);
        names.addView(title); names.addView(headerSub);
        bar.addView(names, new LinearLayout.LayoutParams(0, -2, 1f));
        Button skip = ui.chip(t("skip"), false);
        skip.setOnClickListener(v -> api.action("skip"));
        bar.addView(skip);
        Button menu = ui.chip("⋮", false); menu.setContentDescription(x("more")); menu.setTextSize(20);
        menu.setOnClickListener(v -> chatMenu());
        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(ui.dp(50), ui.dp(48)); mp.setMarginStart(ui.dp(6));
        bar.addView(menu, mp);
        r.addView(bar);

        if (matched != null) {
            String c = partner == null ? "XX" : partner.optString("country", "XX");
            String line = "XX".equals(c) ? S.bank("FROM", 1)
                    : S.bank("FROM", 0).replace("{c}", S.countryName(c));
            JSONArray shared = matched.optJSONArray("sharedTags");
            if (shared != null && shared.length() > 0) {
                List<String> ss = new ArrayList<>();
                for (int i = 0; i < shared.length(); i++) ss.add(shared.optString(i));
                line += "  ·  " + x("shared") + ": " + String.join(", ", ss);
            }
            LinearLayout sysRow = ui.row(); sysRow.setGravity(Gravity.CENTER);
            sysRow.setPadding(ui.dp(16), ui.dp(10), ui.dp(16), ui.dp(2));
            ImageView sf = ui.flagView(c, 26, 20, S.countryName(c));
            if (sf != null) {
                LinearLayout.LayoutParams sfp = new LinearLayout.LayoutParams(ui.dp(26), ui.dp(20));
                sfp.setMarginEnd(ui.dp(8)); sysRow.addView(sf, sfp);
            }
            TextView m = ui.text(line, 13, ui.mut);
            m.setGravity(Gravity.CENTER);
            sysRow.addView(m);
            r.addView(sysRow);
        }
        if (!icebreaker.isEmpty() && endReason == null) {
            LinearLayout ice = ui.col();
            ice.setBackground(ui.round(ui.panel, 16, ui.line));
            ice.setPadding(ui.dp(16), ui.dp(12), ui.dp(16), ui.dp(12));
            TextView lbl = ui.text(t("ice"), 12, ui.acc);
            lbl.setTypeface(Typeface.DEFAULT_BOLD);
            ice.addView(lbl);
            ice.addView(ui.text(icebreaker, 16, ui.txt), ui.match(4));
            LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(-1, -2);
            ip.setMargins(ui.dp(14), ui.dp(10), ui.dp(14), ui.dp(4));
            r.addView(ice, ip);
        }

        list = new ListView(this);
        list.setDivider(null); list.setDividerHeight(0);
        list.setBackgroundColor(ui.chatBg);
        list.setStackFromBottom(true);
        list.setTranscriptMode(ListView.TRANSCRIPT_MODE_ALWAYS_SCROLL);
        list.setPadding(ui.dp(10), ui.dp(8), ui.dp(10), ui.dp(8));
        list.setClipToPadding(false);
        adapter = new ChatAdapter();
        list.setAdapter(adapter);
        r.addView(list, new LinearLayout.LayoutParams(-1, 0, 1f));

        typingSlot = ui.row();
        typingSlot.setPadding(ui.dp(16), ui.dp(2), ui.dp(16), ui.dp(2));
        r.addView(typingSlot);

        gameSlot = ui.col(); r.addView(gameSlot);
        footerSlot = ui.col(); r.addView(footerSlot);
        setContentView(r);
        renderGame();
        renderChatFooter();
        refreshList(true);
    }

    void refreshTyping() {
        if (typingSlot != null) {
            typingSlot.removeAllViews();
            if (partnerTyping) {
                LinearLayout pill = ui.row();
                pill.setBackground(ui.round(ui.theirs, 16, ui.line));
                pill.setPadding(ui.dp(12), ui.dp(4), ui.dp(8), ui.dp(4));
                pill.addView(ui.typingDots());
                typingSlot.addView(pill);
            }
        }
        if (headerSub != null) headerSub.setText(partnerSub());
    }

    void renderChatFooter() {
        if (footerSlot == null || !"chat".equals(screen)) return;
        footerSlot.removeAllViews();
        if (endReason != null) { footerSlot.addView(endedPanel()); return; }
        LinearLayout bar = ui.row();
        bar.setGravity(Gravity.BOTTOM);
        bar.setPadding(ui.dp(8), ui.dp(6), ui.dp(8), ui.dp(10));
        Button games = ui.chip("🎲", false);
        games.setContentDescription(t("games").trim());
        games.setOnClickListener(v -> proposeGame());
        bar.addView(games, new LinearLayout.LayoutParams(ui.dp(52), ui.dp(52)));

        input = new EditText(this);
        input.setHint(t("placeholder"));
        input.setHintTextColor(ui.mut); input.setTextColor(ui.txt); input.setTextSize(16.5f);
        input.setBackground(ui.round(ui.panel, 26, ui.line));
        input.setPadding(ui.dp(18), ui.dp(13), ui.dp(18), ui.dp(13));
        input.setMaxLines(5); input.setMinHeight(ui.dp(52));
        input.setGravity(Gravity.CENTER_VERTICAL);
        input.setInputType(android.text.InputType.TYPE_CLASS_TEXT
                | android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE
                | android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            public void onTextChanged(CharSequence s, int a, int b, int c) {}
            public void afterTextChanged(Editable e) {
                long now = System.currentTimeMillis();
                if (e.length() > 0 && now - lastTypingSent > 900) {
                    lastTypingSent = now;
                    try { api.action(new JSONObject().put("type", "typing").put("on", true), null); } catch (Exception ignored) {}
                }
                h.removeCallbacks(stopTyping); h.postDelayed(stopTyping, 2500);
            }
        });
        LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(0, -2, 1f);
        ip.setMarginStart(ui.dp(8)); ip.setMarginEnd(ui.dp(8));
        bar.addView(input, ip);

        Button send = new Button(this);
        send.setText(rtl() ? "◀" : "➤"); send.setTextSize(19);
        send.setTextColor(ui.dark ? 0xFF1D1008 : Color.WHITE);
        send.setBackground(ui.round(ui.acc, 999, 0));
        send.setContentDescription(x("send"));
        send.setStateListAnimator(null);
        send.setPadding(0, 0, 0, 0);
        send.setOnClickListener(v -> {
            String text = input.getText().toString();
            if (text.trim().isEmpty()) return;
            input.setText("");
            Msg m = new Msg(Logic.clampMessage(text, 10000), true, System.currentTimeMillis(), Logic.SENDING);
            msgs.add(m); refreshList(true); sound(R.raw.send); buzz(10);
            deliver(m);
        });
        bar.addView(send, new LinearLayout.LayoutParams(ui.dp(54), ui.dp(54)));
        footerSlot.addView(bar);
    }
    final Runnable stopTyping = () -> {
        try { api.action(new JSONObject().put("type", "typing").put("on", false), null); } catch (Exception ignored) {}
    };

    void deliver(Msg m) {
        m.state = Logic.SENDING; refreshList(false);
        try {
            api.action(new JSONObject().put("type", "message").put("text", m.text), (j, e) -> {
                // Only the server saying ok earns a tick. Anything else stays
                // visibly unsent, in place, tappable — never silently lost.
                m.state = (e == null && j != null && j.optBoolean("ok")) ? Logic.SENT : Logic.FAILED;
                refreshList(false); saveChat();
            });
        } catch (Exception e) { m.state = Logic.FAILED; refreshList(false); }
    }

    View endedPanel() {
        LinearLayout p = ui.col();
        p.setBackground(ui.round(ui.panel, 18, ui.line));
        p.setPadding(ui.dp(20), ui.dp(18), ui.dp(20), ui.dp(18));
        LinearLayout.LayoutParams pp = new LinearLayout.LayoutParams(-1, -2);
        pp.setMargins(ui.dp(14), ui.dp(6), ui.dp(14), ui.dp(14));
        p.setLayoutParams(pp);
        TextView title = ui.serif(t("ended"), 24); p.addView(title);
        String why = "lost".equals(endReason) ? x("chatLost")
                : "blocked".equals(endReason) ? x("blockedMsg")
                : "reported".equals(endReason) ? x("reportedMsg")
                : S.bank("HIST_STR", 11);
        p.addView(ui.text(why, 14.5f, ui.mut), ui.match(8));
        boolean canAgain = !"blocked".equals(endReason) && !"reported".equals(endReason) && !"lost".equals(endReason);
        if (canAgain) {
            Button again = ui.button(chatAgainWaiting ? S.bank("NOTICE_STR", 4)
                    : t("again").trim() + (chatAgainAsked ? "  ●" : ""), true);
            again.setEnabled(!chatAgainWaiting);
            again.setOnClickListener(v -> { chatAgainWaiting = true; api.action("chat_again"); renderChatFooter(); });
            p.addView(again, ui.match(14));
            p.addView(ui.text(t("againHint"), 12.5f, ui.mut), ui.match(8));
        }
        Button next = ui.button(t("next"), !canAgain);
        next.setOnClickListener(v -> { showSearching(); sendQueue(); });
        p.addView(next, ui.match(10));
        Button home = ui.button(t("home"), false);
        home.setOnClickListener(v -> showHome());
        p.addView(home, ui.match(8));
        return p;
    }

    void confirmLeave() {
        if (endReason != null) { showHome(); return; }
        new AlertDialog.Builder(this).setTitle(t("ended"))
                .setMessage(S.bank("HIST_STR", 11))
                .setPositiveButton(t("skip"), (d, w) -> api.action("skip"))
                .setNegativeButton(t("cancel"), null).show();
    }

    void chatMenu() {
        String[] items = {t("games").trim(), x("newIce"), t("social").trim(), t("report").trim(), t("block").trim()};
        new AlertDialog.Builder(this).setTitle(partnerTitle()).setItems(items, (d, w) -> {
            if (w == 0) proposeGame();
            else if (w == 1) api.action("icebreaker_new");
            else if (w == 2) socialSwap();
            else if (w == 3) confirmAction("report", t("report").trim());
            else confirmAction("block", t("block").trim());
        }).show();
    }
    void confirmAction(String type, String label) {
        new AlertDialog.Builder(this).setTitle(label)
                .setMessage("report".equals(type) ? x("reportedMsg") : x("blockedMsg"))
                .setPositiveButton(label, (d, w) -> api.action(type))
                .setNegativeButton(t("cancel"), null).show();
    }
    void socialSwap() {
        LinearLayout body = ui.col(); body.setPadding(ui.dp(22), ui.dp(10), ui.dp(22), ui.dp(6));
        EditText platform = new EditText(this); platform.setText("Instagram"); platform.setSingleLine(true);
        EditText handle = new EditText(this); handle.setHint("@handle"); handle.setSingleLine(true);
        body.addView(platform); body.addView(handle, ui.match(8));
        new AlertDialog.Builder(this).setTitle(t("social").trim()).setView(body)
                .setMessage(x("socialLocked"))
                .setPositiveButton(x("share"), (d, w) -> {
                    try { api.action(new JSONObject().put("type", "social_offer")
                            .put("platform", platform.getText().toString())
                            .put("handle", handle.getText().toString()), null); } catch (Exception ignored) {}
                }).setNegativeButton(t("cancel"), null).show();
    }

    // ------------------------------------------------------------ bubbles
    void refreshList(boolean scroll) {
        if (adapter != null) adapter.notifyDataSetChanged();
        if (list != null && scroll && !msgs.isEmpty()) list.post(() -> list.smoothScrollToPosition(msgs.size() - 1));
    }

    static final Pattern URLS = Pattern.compile("(?i)\\b(https?://[^\\s]+|www\\.[^\\s]+)");
    CharSequence linkify(String text) {
        SpannableString s = new SpannableString(text);
        Matcher m = URLS.matcher(text);
        while (m.find()) {
            final String raw = m.group();
            s.setSpan(new ClickableSpan() {
                @Override public void onClick(View v) {
                    // A stranger's link opens in the real browser, where the
                    // address can be inspected. Never inside this app.
                    String u = raw.toLowerCase(Locale.ROOT).startsWith("www.") ? "https://" + raw : raw;
                    try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(u))); } catch (Exception ignored) {}
                }
            }, m.start(), m.end(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            s.setSpan(new UnderlineSpan(), m.start(), m.end(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            s.setSpan(new ForegroundColorSpan(ui.acc), m.start(), m.end(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        return s;
    }

    String timeOf(long at) { return new SimpleDateFormat("h:mm a", Locale.getDefault()).format(new Date(at)).toLowerCase(Locale.ROOT); }
    String dayLabel(long at) {
        long now = System.currentTimeMillis();
        if (Logic.isToday(at, now)) return x("today");
        if (Logic.isYesterday(at, now)) return x("yesterday");
        return new SimpleDateFormat("d MMMM yyyy", Locale.getDefault()).format(new Date(at));
    }

    class ChatAdapter extends BaseAdapter {
        public int getCount() { return msgs.size(); }
        public Object getItem(int i) { return msgs.get(i); }
        public long getItemId(int i) { return i; }
        public boolean areAllItemsEnabled() { return false; }
        public boolean isEnabled(int i) { return false; }
        public View getView(int i, View convert, ViewGroup parent) {
            Msg m = msgs.get(i);
            LinearLayout wrap = ui.col(); applyDir(wrap);
            if (i == 0 || !Logic.sameDay(msgs.get(i - 1).at, m.at)) {
                TextView day = ui.text(dayLabel(m.at), 12, ui.mut);
                day.setTypeface(Typeface.DEFAULT_BOLD);
                day.setBackground(ui.round(ui.panel, 999, ui.line));
                day.setPadding(ui.dp(14), ui.dp(6), ui.dp(14), ui.dp(6));
                LinearLayout c = ui.row(); c.setGravity(Gravity.CENTER);
                c.addView(day);
                c.setPadding(0, ui.dp(14), 0, ui.dp(10));
                wrap.addView(c);
            }
            boolean first = i == 0 || !Logic.grouped(msgs.get(i - 1).mine, msgs.get(i - 1).at, m.mine, m.at);
            boolean last = i == msgs.size() - 1 || !Logic.grouped(m.mine, m.at, msgs.get(i + 1).mine, msgs.get(i + 1).at);

            LinearLayout bubble = ui.col();
            bubble.setBackground(ui.bubble(m.mine ? ui.mine : ui.theirs, m.mine, first, last, rtl()));
            bubble.setPadding(ui.dp(13), ui.dp(8), ui.dp(13), ui.dp(6));
            bubble.setElevation(ui.dp(1));
            TextView body = ui.text("", 16.5f, ui.txt);
            body.setText(linkify(m.text));
            body.setMovementMethod(LinkMovementMethod.getInstance());
            body.setTextIsSelectable(true);
            body.setMaxWidth((int) (getResources().getDisplayMetrics().widthPixels * 0.76f));
            bubble.addView(body);

            LinearLayout meta = ui.row(); meta.setGravity(Gravity.END);
            TextView time = ui.text(timeOf(m.at), 11.5f, ui.mut);
            meta.addView(time);
            if (m.mine) {
                TextView tick = ui.text("  " + Logic.tickFor(m.state), 12.5f,
                        m.state == Logic.FAILED ? ui.bad : ui.acc);
                tick.setContentDescription(m.state == Logic.FAILED ? x("retry") : x("sentTick"));
                meta.addView(tick);
            }
            bubble.addView(meta, ui.match(2));
            if (m.state == Logic.FAILED) {
                TextView err = ui.text(x("retry"), 12.5f, ui.bad);
                bubble.addView(err, ui.match(3));
                bubble.setClickable(true);
                bubble.setMinimumHeight(ui.dp(48));
                bubble.setOnClickListener(v -> deliver(m));
            }
            LinearLayout row = ui.row();
            if (i == msgs.size() - 1 && convert == null) {
                row.setAlpha(0f); row.setTranslationY(ui.dp(8));
                row.animate().alpha(1f).translationY(0).setDuration(180).start();
            }
            row.setGravity(m.mine ? Gravity.END : Gravity.START);
            row.setPadding(ui.dp(2), ui.dp(first ? 8 : 2), ui.dp(2), ui.dp(last ? 4 : 0));
            row.addView(bubble, new LinearLayout.LayoutParams(-2, -2));
            wrap.addView(row);
            return wrap;
        }
    }

    // ------------------------------------------------------------ games
    void proposeGame() {
        if (endReason != null) return;
        String[] games = {"wyr", "rps", "number"};
        String[] labels = {S.gameName("wyr"), S.gameName("rps"), S.gameName("number")};
        new AlertDialog.Builder(this).setTitle(S.bank("GAME_STR", 6))
                .setMessage(S.bank("GAME_STR", 7))
                .setItems(labels, (d, w) -> {
                    try {
                        api.action(new JSONObject().put("type", "game_propose").put("game", games[w]), (j, e) -> {
                            if (j != null && !j.optBoolean("ok")) toast(S.bank("GAME_STR", 9));
                        });
                    } catch (Exception ignored) {}
                }).show();
    }

    void gamePick(String game, Object choice) {
        try { api.action(new JSONObject().put("type", "game_pick").put("game", game).put("choice", choice), null); }
        catch (Exception ignored) {}
    }

    void renderGame() {
        if (gameSlot == null) return;
        gameSlot.removeAllViews();
        if (gameBanner == null && activeGame == null && gameResult == null) return;
        LinearLayout card = ui.col();
        card.setBackground(ui.round(ui.panel, 18, ui.line));
        card.setPadding(ui.dp(18), ui.dp(16), ui.dp(18), ui.dp(16));
        card.setElevation(ui.dp(3));
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(-1, -2);
        cp.setMargins(ui.dp(14), ui.dp(8), ui.dp(14), ui.dp(6));
        card.setLayoutParams(cp);

        if (gameBanner != null) {
            boolean incoming = gameBanner.startsWith("proposed:");
            String g = gameBanner.substring(gameBanner.indexOf(':') + 1);
            card.addView(ui.text(S.bank("GAME_STR", incoming ? 0 : 3).replace("{g}", S.gameName(g)), 16.5f, ui.txt));
            LinearLayout row = ui.row();
            if (incoming) {
                Button yes = ui.button(S.bank("GAME_STR", 1), true);
                yes.setOnClickListener(v -> api.action("game_accept"));
                Button no = ui.button(S.bank("GAME_STR", 2), false);
                no.setOnClickListener(v -> { api.action("game_decline"); gameBanner = null; renderGame(); });
                row.addView(yes, new LinearLayout.LayoutParams(0, -2, 1f));
                LinearLayout.LayoutParams np = new LinearLayout.LayoutParams(0, -2, 1f); np.setMarginStart(ui.dp(10));
                row.addView(no, np);
            } else {
                Button cancel = ui.button(t("cancel"), false);
                cancel.setOnClickListener(v -> { api.action("game_cancel"); gameBanner = null; renderGame(); });
                row.addView(cancel, new LinearLayout.LayoutParams(0, -2, 1f));
            }
            card.addView(row, ui.match(14));
        } else if (activeGame != null) {
            String g = activeGame.optString("game");
            TextView title = ui.text(S.gameName(g), 17, ui.txt); title.setTypeface(Typeface.DEFAULT_BOLD);
            card.addView(title);
            if (gameLocked) {
                card.addView(ui.text(x("locked"), 15, ui.mut), ui.match(10));
            } else if ("wyr".equals(g)) {
                JSONArray q = activeGame.optJSONArray("question");
                if (q != null && q.length() == 2) {
                    Button a = ui.button(q.optString(0), false);
                    a.setOnClickListener(v -> gamePick(g, 0));
                    card.addView(a, ui.match(12));
                    TextView or = ui.text(x("wyrOr"), 13, ui.mut); or.setGravity(Gravity.CENTER);
                    card.addView(or, ui.match(6));
                    Button b = ui.button(q.optString(1), false);
                    b.setOnClickListener(v -> gamePick(g, 1));
                    card.addView(b, ui.match(6));
                }
            } else if ("rps".equals(g)) {
                LinearLayout row = ui.row();
                String[][] opts = {{"rock", "✊"}, {"paper", "✋"}, {"scissors", "✌️"}};
                for (String[] o : opts) {
                    Button b = ui.button(o[1], false); b.setTextSize(28);
                    b.setContentDescription(o[0]);
                    b.setOnClickListener(v -> gamePick(g, o[0]));
                    LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, ui.dp(76), 1f);
                    p.setMarginEnd(ui.dp(8));
                    row.addView(b, p);
                }
                card.addView(row, ui.match(12));
            } else {
                for (int i = 0; i < 2; i++) {
                    LinearLayout row = ui.row();
                    for (int j = 1; j <= 5; j++) {
                        final int n = i * 5 + j;
                        Button b = ui.chip(String.valueOf(n), false);
                        b.setTextSize(17);
                        b.setOnClickListener(v -> gamePick(g, n));
                        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, ui.dp(56), 1f);
                        p.setMarginEnd(ui.dp(6)); p.topMargin = ui.dp(6);
                        row.addView(b, p);
                    }
                    card.addView(row, ui.match(i == 0 ? 12 : 0));
                }
            }
        } else if (gameResult != null) {
            String g = gameResult.optString("game");
            TextView title = ui.text(S.gameName(g), 17, ui.txt); title.setTypeface(Typeface.DEFAULT_BOLD);
            card.addView(title);
            String mine = String.valueOf(gameResult.opt("yourPick")), theirs = String.valueOf(gameResult.opt("theirPick"));
            JSONArray q = gameResult.optJSONArray("question");
            if ("wyr".equals(g) && q != null) {
                mine = q.optString(gameResult.optInt("yourPick"));
                theirs = q.optString(gameResult.optInt("theirPick"));
            }
            card.addView(ui.text(x("youPicked") + ": " + mine, 15.5f, ui.txt), ui.match(10));
            card.addView(ui.text(x("theyPicked") + ": " + theirs, 15.5f, ui.mut), ui.match(4));
            if ("number".equals(g)) card.addView(ui.text(x("secretWas") + " " + gameResult.optInt("target"), 15, ui.acc), ui.match(6));
            if (gameResult.optBoolean("same")) card.addView(ui.text(x("samePick"), 14.5f, ui.acc), ui.match(6));
            JSONObject sc = gameResult.optJSONObject("score");
            if (sc != null) card.addView(ui.text(x("score") + "  " + sc.optInt("you") + " — " + sc.optInt("them"), 14.5f, ui.mut), ui.match(6));
            LinearLayout row = ui.row();
            Button again = ui.button(S.bank("GAME_STR", 8), true);
            again.setOnClickListener(v -> { gameResult = null; renderGame(); proposeGame(); });
            Button close = ui.button(S.bank("NOTICE_STR", 3), false);
            close.setOnClickListener(v -> { gameResult = null; renderGame(); });
            row.addView(again, new LinearLayout.LayoutParams(0, -2, 1f));
            LinearLayout.LayoutParams np = new LinearLayout.LayoutParams(0, -2, 1f); np.setMarginStart(ui.dp(10));
            row.addView(close, np);
            card.addView(row, ui.match(14));
        }
        gameSlot.addView(card);
        card.setAlpha(0f); card.setScaleX(0.97f); card.setScaleY(0.97f);
        card.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(200).start();
    }

    // ------------------------------------------------------------ history
    void saveChat() {
        if (!store.prefs.getBoolean("saveHistory", false)) {
            if (!sessionId.isEmpty()) store.deleteChat(sessionId); // auto-delete
            return;
        }
        if (sessionId.isEmpty() || msgs.isEmpty()) return;
        try {
            JSONObject c = new JSONObject();
            c.put("id", sessionId); c.put("at", chatStarted);
            c.put("country", partner == null ? "XX" : partner.optString("country", "XX"));
            c.put("lang", partner == null ? "" : partner.optString("lang"));
            c.put("icebreaker", icebreaker);
            JSONArray a = new JSONArray();
            for (Msg m : msgs) a.put(new JSONObject().put("text", m.text).put("mine", m.mine).put("at", m.at));
            c.put("messages", a);
            store.upsert(c);
        } catch (Exception ignored) {}
    }

    void showHistory() {
        screen = "history";
        LinearLayout r = root(ui.bg);
        r.addView(topBar(S.bank("HIST_STR", 0), this::showHome));
        LinearLayout body = ui.col(); body.setPadding(ui.dp(20), ui.dp(8), ui.dp(20), ui.dp(30));
        body.addView(ui.text(S.bank("HIST_STR", 1).replace("this browser", "this phone"), 13.5f, ui.mut), ui.match(6));
        JSONArray all = store.history();

        // Passport stamps come from chats that really happened, nothing else.
        Set<String> countries = new LinkedHashSet<>();
        for (int i = 0; i < all.length(); i++) {
            String c = all.optJSONObject(i) == null ? "XX" : all.optJSONObject(i).optString("country", "XX");
            if (!"XX".equals(c)) countries.add(c);
        }
        if (!countries.isEmpty()) {
            LinearLayout card = ui.col();
            card.setBackground(ui.round(ui.panel, 16, ui.line));
            card.setPadding(ui.dp(16), ui.dp(14), ui.dp(16), ui.dp(14));
            card.addView(ui.text(t("passport"), 15.5f, ui.txt));
            HorizontalScrollView hsv = new HorizontalScrollView(this);
            hsv.setHorizontalScrollBarEnabled(false);
            LinearLayout stamps = ui.row();
            for (String c : countries) {
                ImageView fv = ui.flagView(c, 44, 33, S.countryName(c));
                if (fv != null) {
                    LinearLayout.LayoutParams fp = new LinearLayout.LayoutParams(ui.dp(44), ui.dp(33));
                    fp.setMarginEnd(ui.dp(8)); fp.topMargin = ui.dp(4); fp.bottomMargin = ui.dp(4);
                    fv.setElevation(ui.dp(1));
                    stamps.addView(fv, fp);
                }
            }
            hsv.addView(stamps);
            card.addView(hsv, ui.match(8));
            body.addView(card, ui.match(16));
        }

        if (all.length() == 0) {
            ImageView empty = new ImageView(this);
            empty.setImageResource(R.drawable.empty_history);
            empty.setContentDescription(S.bank("HIST_STR", 2));
            LinearLayout ec = ui.col(); ec.setGravity(Gravity.CENTER_HORIZONTAL);
            ec.addView(empty, new LinearLayout.LayoutParams(ui.dp(210), ui.dp(158)));
            TextView et = ui.text(S.bank("HIST_STR", 2), 16, ui.mut); et.setGravity(Gravity.CENTER);
            ec.addView(et, ui.match(14));
            body.addView(ec, ui.match(36));
        }
        for (int i = 0; i < all.length(); i++) {
            final JSONObject c = all.optJSONObject(i);
            if (c == null) continue;
            JSONArray ms = c.optJSONArray("messages");
            LinearLayout row = ui.row();
            row.setBackground(ui.round(ui.panel, 16, ui.line));
            row.setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(12));
            row.setMinimumHeight(ui.dp(72)); row.setClickable(true); row.setFocusable(true);
            ImageView flag = ui.flagView(c.optString("country", "XX"), 46, 35, S.countryName(c.optString("country", "XX")));
            if (flag != null) row.addView(flag, new LinearLayout.LayoutParams(ui.dp(46), ui.dp(35)));
            else {
                TextView globe = ui.text("🌍", 26, ui.txt);
                row.addView(globe, new LinearLayout.LayoutParams(ui.dp(46), -2));
            }
            LinearLayout mid = ui.col(); mid.setPadding(ui.dp(12), 0, ui.dp(8), 0);
            TextView name = ui.text(S.countryName(c.optString("country", "XX")), 16, ui.txt);
            name.setTypeface(Typeface.DEFAULT_BOLD);
            String last = ms != null && ms.length() > 0 ? ms.optJSONObject(ms.length() - 1).optString("text") : "";
            TextView prev = ui.text(last.replace("\n", " "), 14, ui.mut);
            prev.setSingleLine(true); prev.setEllipsize(android.text.TextUtils.TruncateAt.END);
            mid.addView(name); mid.addView(prev);
            row.addView(mid, new LinearLayout.LayoutParams(0, -2, 1f));
            LinearLayout meta = ui.col();
            TextView when = ui.text(dayLabel(c.optLong("at")), 12, ui.mut); when.setGravity(Gravity.END);
            TextView count = ui.text((ms == null ? 0 : ms.length()) + " " + S.bank("HIST_STR", 8), 12, ui.mut);
            count.setGravity(Gravity.END);
            meta.addView(when); meta.addView(count);
            row.addView(meta);
            row.setOnClickListener(v -> showHistoryChat(c));
            body.addView(row, ui.match(10));
        }
        if (all.length() > 0) {
            Button exp = ui.button(S.bank("HIST_STR", 3), false);
            exp.setOnClickListener(v -> exportHistory(all));
            body.addView(exp, ui.match(20));
            Button del = ui.button(S.bank("HIST_STR", 4), false);
            del.setTextColor(ui.bad);
            del.setOnClickListener(v -> new AlertDialog.Builder(this).setTitle(S.bank("HIST_STR", 4))
                    .setMessage(x("sureDelete"))
                    .setPositiveButton(S.bank("HIST_STR", 13), (d, w) -> { store.deleteAll(); showHistory(); })
                    .setNegativeButton(t("cancel"), null).show());
            body.addView(del, ui.match(8));
        }
        r.addView(scroll(body), new LinearLayout.LayoutParams(-1, 0, 1f));
        setContentView(r);
    }

    void showHistoryChat(JSONObject c) {
        screen = "historyChat";
        LinearLayout r = root(ui.chatBg);
        r.addView(topBar(S.countryName(c.optString("country", "XX")), this::showHistory));
        final List<Msg> live = new ArrayList<>(msgs);
        msgs.clear();
        JSONArray ms = c.optJSONArray("messages");
        for (int i = 0; ms != null && i < ms.length(); i++) {
            JSONObject m = ms.optJSONObject(i);
            msgs.add(new Msg(m.optString("text"), m.optBoolean("mine"), m.optLong("at"),
                    m.optBoolean("mine") ? Logic.SENT : Logic.RECEIVED));
        }
        list = new ListView(this);
        list.setDivider(null); list.setBackgroundColor(ui.chatBg);
        list.setPadding(ui.dp(10), ui.dp(8), ui.dp(10), ui.dp(8));
        adapter = new ChatAdapter(); list.setAdapter(adapter);
        r.addView(list, new LinearLayout.LayoutParams(-1, 0, 1f));
        Button del = ui.button(S.bank("HIST_STR", 13), false);
        del.setTextColor(ui.bad);
        del.setOnClickListener(v -> { store.deleteChat(c.optString("id")); msgs.clear(); msgs.addAll(live); showHistory(); });
        LinearLayout.LayoutParams dp = new LinearLayout.LayoutParams(-1, -2);
        dp.setMargins(ui.dp(16), ui.dp(8), ui.dp(16), ui.dp(14));
        r.addView(del, dp);
        setContentView(r);
        // Leaving this screen must not eat a live chat.
        r.addOnAttachStateChangeListener(new View.OnAttachStateChangeListener() {
            public void onViewAttachedToWindow(View v) {}
            public void onViewDetachedFromWindow(View v) {
                if ("historyChat".equals(screen)) return;
                msgs.clear(); msgs.addAll(live);
            }
        });
    }

    String exportText(JSONArray all) {
        StringBuilder b = new StringBuilder("Stranger Anywhere\n\n");
        for (int i = 0; i < all.length(); i++) {
            JSONObject c = all.optJSONObject(i); if (c == null) continue;
            b.append("=== ").append(S.countryName(c.optString("country", "XX"))).append(" · ")
             .append(new SimpleDateFormat("d MMMM yyyy, h:mm a", Locale.getDefault()).format(new Date(c.optLong("at"))))
             .append(" ===\n");
            JSONArray ms = c.optJSONArray("messages");
            for (int j = 0; ms != null && j < ms.length(); j++) {
                JSONObject m = ms.optJSONObject(j);
                b.append("[").append(timeOf(m.optLong("at"))).append("] ")
                 .append(m.optBoolean("mine") ? S.bank("HIST_STR", 6) : S.bank("HIST_STR", 7))
                 .append(": ").append(m.optString("text")).append("\n");
            }
            b.append("\n");
        }
        return b.toString();
    }

    void exportHistory(JSONArray all) {
        // Storage Access Framework: the user picks where it goes, the app asks
        // for no storage permission at all.
        pendingExport = exportText(all);
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE).setType("text/plain")
                .putExtra(Intent.EXTRA_TITLE, "stranger-anywhere-history.txt");
        startActivityForResult(i, 77);
    }
    String pendingExport = null;
    @Override protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == 77 && res == RESULT_OK && data != null && data.getData() != null && pendingExport != null) {
            try (OutputStream o = getContentResolver().openOutputStream(data.getData())) {
                o.write(pendingExport.getBytes(StandardCharsets.UTF_8));
                toast(x("done"));
            } catch (Exception e) { toast(String.valueOf(e.getMessage())); }
        }
    }

    void addToggle(LinearLayout body, String label, String why, String key, boolean def,
                   java.util.function.Consumer<Boolean> extra) {
        LinearLayout sw = ui.row();
        sw.setMinimumHeight(ui.dp(64));
        sw.setPadding(ui.dp(16), ui.dp(10), ui.dp(16), ui.dp(10));
        sw.setBackground(ui.round(ui.panel, 14, ui.line));
        LinearLayout texts = ui.col();
        texts.addView(ui.text(label, 15.5f, ui.txt));
        if (why != null) texts.addView(ui.text(why, 13, ui.mut), ui.match(3));
        sw.addView(texts, new LinearLayout.LayoutParams(0, -2, 1f));
        Switch s = new Switch(this);
        s.setChecked(store.prefs.getBoolean(key, def));
        s.setContentDescription(label);
        s.setOnCheckedChangeListener((v, on) -> {
            store.prefs.edit().putBoolean(key, on).apply();
            if (extra != null) extra.accept(on);
        });
        sw.addView(s);
        body.addView(sw, ui.match(10));
    }

    // ------------------------------------------------------------ settings
    void showSettings() {
        screen = "settings";
        LinearLayout r = root(ui.bg);
        r.addView(topBar(x("settings"), this::showHome));
        LinearLayout body = ui.col(); body.setPadding(ui.dp(20), ui.dp(10), ui.dp(20), ui.dp(30));

        List<String> codes = new ArrayList<>(), names = new ArrayList<>();
        for (String[] p : S.uiLangs()) { codes.add(p[0]); names.add(p[1]); }
        settingRow(body, x("appLang"), names.get(Math.max(0, codes.indexOf(S.lang))), () ->
                pickList(x("appLang"), codes, names, S.lang, v -> {
                    S.lang = v; store.prefs.edit().putString("uiLang", v).apply(); showSettings();
                }));
        settingRow(body, t("prefs"), prefsSummary(), this::showPrefs);
        settingRow(body, x("server"), api.base, () -> showServerSetup(false));

        LinearLayout sw = ui.row();
        sw.setMinimumHeight(ui.dp(64));
        sw.setPadding(ui.dp(16), ui.dp(10), ui.dp(16), ui.dp(10));
        sw.setBackground(ui.round(ui.panel, 14, ui.line));
        sw.addView(ui.text(S.bank("HIST_STR", 5), 15.5f, ui.txt), new LinearLayout.LayoutParams(0, -2, 1f));
        Switch s = new Switch(this);
        s.setChecked(store.prefs.getBoolean("saveHistory", false));
        s.setContentDescription(S.bank("HIST_STR", 5));
        s.setOnCheckedChangeListener((v, on) -> { store.prefs.edit().putBoolean("saveHistory", on).apply(); if (!on) store.deleteAll(); });
        sw.addView(s);
        body.addView(sw, ui.match(10));

        addToggle(body, x("notif"), x("notifWhy"), "notif", true, on -> {
            if (on && Build.VERSION.SDK_INT >= 33 && !notifAllowed())
                requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 5);
        });
        addToggle(body, x("sounds"), null, "sounds", true, null);
        addToggle(body, x("haptics"), null, "haptics", true, null);
        settingRow(body, x("replayIntro"), "", () -> showOnboarding(0));

        body.addView(ui.text(x("rules"), 16, ui.txt), ui.match(24));
        body.addView(ui.text(S.bank("HIST_STR", 10), 14.5f, ui.mut), ui.match(8));
        body.addView(ui.text(x("privacy"), 16, ui.txt), ui.match(20));
        body.addView(ui.text(S.bank("HIST_STR", 1).replace("this browser", "this phone"), 14.5f, ui.mut), ui.match(8));
        body.addView(ui.text("Stranger Anywhere 0.3 · native debug build · flags bundled offline", 12.5f, ui.mut), ui.match(26));
        r.addView(scroll(body), new LinearLayout.LayoutParams(-1, 0, 1f));
        setContentView(r);
    }

    @Override public void onConfigurationChanged(android.content.res.Configuration c) {
        super.onConfigurationChanged(c);
        ui = new Ui(this); // dark/light flipped: repaint, keep the live chat
        switch (screen) {
            case "chat": showChat(); break;
            case "searching": showSearching(); break;
            case "prefs": showPrefs(); break;
            case "history": showHistory(); break;
            case "settings": showSettings(); break;
            case "invite": showInviteWait(); break;
            case "server": showServerSetup(api.base.isEmpty()); break;
            case "onboarding": showOnboarding(obPage); break;
            default: showHome();
        }
    }

    @Override public void onBackPressed() {
        switch (screen) {
            case "chat": confirmLeave(); break;
            case "searching": api.action("cancel_queue"); showHome(); break;
            case "invite": api.action("cancel_invite"); showHome(); break;
            case "historyChat": showHistory(); break;
            case "onboarding": if (obPage > 0) showOnboarding(obPage - 1); else super.onBackPressed(); break;
            case "home": super.onBackPressed(); break;
            default: showHome();
        }
    }
}
