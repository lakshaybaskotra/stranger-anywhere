package com.meetastrangeranywhere.app;

import android.os.Handler;
import android.os.Looper;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The server's real protocol, spoken natively: POST /api/join, GET
 * /api/events?ticket= (SSE, single-use ticket), POST /api/action.
 *
 * No Origin header is sent, because this isn't a browser. The server's CSRF
 * check only applies to requests that carry one, so nothing on the server had
 * to be weakened for this client.
 */
public final class Api {
    public interface Listener {
        void onEvent(String name, JSONObject data);
        void onConnection(boolean up, boolean sessionLost);
    }
    public interface Result { void done(JSONObject json, Exception error); }

    public String base = "";
    public String clientId = null;
    private final Listener listener;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private volatile boolean wantConnected = false;
    private volatile HttpURLConnection sseConn;
    private volatile JSONObject prefs = new JSONObject();
    private int attempt = 0;
    public volatile boolean connected = false;

    public Api(Listener l) { listener = l; }

    public void setPrefs(JSONObject p) { if (p != null) prefs = p; }

    private JSONObject request(String method, String path, JSONObject body) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(base + path).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(8000);
        c.setReadTimeout(15000);
        c.setRequestProperty("Accept", "application/json");
        if (body != null) {
            byte[] b = body.toString().getBytes(StandardCharsets.UTF_8);
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.setFixedLengthStreamingMode(b.length);
            try (OutputStream o = c.getOutputStream()) { o.write(b); }
        }
        int code = c.getResponseCode();
        InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
        String text = in == null ? "{}" : readAll(in);
        JSONObject j;
        try { j = new JSONObject(text); } catch (Exception e) { j = new JSONObject(); }
        j.put("_status", code);
        return j;
    }

    private static String readAll(InputStream in) throws Exception {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        byte[] buf = new byte[8192]; int n;
        while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
        in.close();
        return new String(b.toByteArray(), StandardCharsets.UTF_8);
    }

    public void stats(Result r) {
        pool.execute(() -> {
            try { JSONObject j = request("GET", "/api/stats", null); ui.post(() -> r.done(j, null)); }
            catch (Exception e) { ui.post(() -> r.done(null, e)); }
        });
    }

    /** One action. The callback tells the truth: a message is only "sent" when
     *  this returns ok, and a failure keeps the bubble tappable for retry. */
    public void action(JSONObject body, Result r) {
        pool.execute(() -> {
            try {
                body.put("clientId", clientId);
                JSONObject j = request("POST", "/api/action", body);
                if (r != null) ui.post(() -> r.done(j, null));
            } catch (Exception e) {
                if (r != null) ui.post(() -> r.done(null, e));
            }
        });
    }

    public void action(String type) {
        try { action(new JSONObject().put("type", type), null); } catch (Exception ignored) {}
    }

    public void connect() {
        if (wantConnected) return;
        wantConnected = true;
        attempt = 0;
        pool.execute(this::loop);
    }

    public void disconnect() {
        wantConnected = false;
        connected = false;
        HttpURLConnection c = sseConn;
        if (c != null) c.disconnect();
    }

    private void loop() {
        while (wantConnected) {
            boolean sessionLost = false;
            try {
                JSONObject join = new JSONObject()
                        .put("ageConfirmed", true).put("rulesAccepted", true).put("prefs", prefs);
                String before = clientId;
                if (clientId != null) join.put("clientId", clientId);
                JSONObject j = request("POST", "/api/join", join);
                if (!j.has("clientId") || !j.has("sseTicket")) throw new Exception("join refused " + j);
                clientId = j.getString("clientId");
                // A different id means the server already dropped us (4s grace).
                // Any chat we were in is gone and the UI must say so, not pretend.
                sessionLost = before != null && !before.equals(clientId);
                String ticket = j.getString("sseTicket");

                HttpURLConnection c = (HttpURLConnection) new URL(base + "/api/events?ticket="
                        + URLEncoder.encode(ticket, "UTF-8")).openConnection();
                c.setRequestProperty("Accept", "text/event-stream");
                c.setConnectTimeout(8000);
                c.setReadTimeout(60000); // server pings every 25s
                sseConn = c;
                if (c.getResponseCode() != 200) throw new Exception("events " + c.getResponseCode());
                connected = true;
                attempt = 0;
                final boolean lost = sessionLost;
                ui.post(() -> listener.onConnection(true, lost));
                readSse(c.getInputStream());
            } catch (Exception e) {
                // fall through to backoff
            }
            connected = false;
            if (!wantConnected) break;
            ui.post(() -> listener.onConnection(false, false));
            try { Thread.sleep(Logic.backoffMs(attempt++)); } catch (InterruptedException e) { break; }
        }
    }

    private void readSse(InputStream in) throws Exception {
        BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
        String name = "message";
        StringBuilder data = new StringBuilder();
        String line;
        while (wantConnected && (line = r.readLine()) != null) {
            if (line.isEmpty()) {
                if (data.length() > 0) {
                    final String n = name;
                    JSONObject j;
                    try { j = new JSONObject(data.toString()); } catch (Exception e) { j = new JSONObject(); }
                    final JSONObject fj = j;
                    ui.post(() -> listener.onEvent(n, fj));
                }
                name = "message"; data.setLength(0);
            } else if (line.startsWith(":")) {
                // ping
            } else if (line.startsWith("event:")) {
                name = line.substring(6).trim();
            } else if (line.startsWith("data:")) {
                if (data.length() > 0) data.append('\n');
                data.append(line.substring(5).trim());
            }
        }
    }
}
