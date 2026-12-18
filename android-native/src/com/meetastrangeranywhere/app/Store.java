package com.meetastrangeranywhere.app;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/**
 * History lives in this app's private storage and nowhere else. allowBackup
 * is off in the manifest, so it isn't copied into a cloud backup either, and
 * the server never sees it. The other person keeps their own copy.
 */
public final class Store {
    public final SharedPreferences prefs;
    private final File historyFile;

    public Store(Context c) {
        prefs = c.getSharedPreferences("app", Context.MODE_PRIVATE);
        historyFile = new File(c.getFilesDir(), "history.json");
        // Auto-delete by default: keeping chats is explicit opt-in (default
        // off). Anything saved under the old default-on behaviour is purged.
        if (!prefs.getBoolean("saveHistory", false) && historyFile.exists()) historyFile.delete();
    }

    public JSONArray history() {
        try {
            if (!historyFile.exists()) return new JSONArray();
            return new JSONArray(new String(Files.readAllBytes(historyFile.toPath()), StandardCharsets.UTF_8));
        } catch (Exception e) { return new JSONArray(); }
    }

    public void saveHistory(JSONArray a) {
        try (FileOutputStream o = new FileOutputStream(historyFile)) {
            o.write(a.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception ignored) {}
    }

    /** Upsert by session id, newest first, capped so the file can't grow forever. */
    public void upsert(JSONObject chat) {
        if (!prefs.getBoolean("saveHistory", false)) return; // opt-in only; default auto-delete
        JSONArray all = history(), out = new JSONArray();
        out.put(chat);
        for (int i = 0; i < all.length() && out.length() < 200; i++) {
            JSONObject c = all.optJSONObject(i);
            if (c != null && !c.optString("id").equals(chat.optString("id"))) out.put(c);
        }
        saveHistory(out);
    }

    public void deleteChat(String id) {
        JSONArray all = history(), out = new JSONArray();
        for (int i = 0; i < all.length(); i++) {
            JSONObject c = all.optJSONObject(i);
            if (c != null && !c.optString("id").equals(id)) out.put(c);
        }
        saveHistory(out);
    }

    public void deleteAll() { saveHistory(new JSONArray()); }
}
