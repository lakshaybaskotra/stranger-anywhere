package com.meetastrangeranywhere.app;

import java.util.Calendar;
import java.util.Locale;
import java.util.TimeZone;

/** Pure logic with no Android dependency, so it runs in plain JVM unit tests. */
public final class Logic {
    private Logic() {}

    // Message send states. There is deliberately no DELIVERED and no READ:
    // the server only confirms it accepted a message and handed it to the
    // partner's stream if one was open. A tick the server never confirmed
    // would be a lie, so the app never draws one.
    public static final int SENDING = 0, SENT = 1, FAILED = 2, RECEIVED = 3, SYSTEM = 4;

    public static String tickFor(int state) {
        switch (state) {
            case SENDING: return "◷";
            case SENT: return "✓";
            case FAILED: return "!";
            default: return "";
        }
    }

    /** Bare local addresses get http://, public names get https://. */
    public static String normalizeServer(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        if (s.isEmpty()) return "";
        String low=s.toLowerCase(Locale.ROOT);
        if (low.startsWith("http://")) return "http://"+s.substring(7);
        if (low.startsWith("https://")) return "https://"+s.substring(8);
        String host = s.split("[/:]")[0].toLowerCase(Locale.ROOT);
        boolean local = host.equals("localhost") || host.endsWith(".local")
                || host.matches("10\\.\\d+\\.\\d+\\.\\d+")
                || host.matches("127\\.\\d+\\.\\d+\\.\\d+")
                || host.matches("192\\.168\\.\\d+\\.\\d+")
                || host.matches("172\\.(1[6-9]|2\\d|3[01])\\.\\d+\\.\\d+");
        return (local ? "http://" : "https://") + s;
    }

    /** Reconnect backoff. The server drops a session after a 4s grace, so the
     *  first retries are fast enough to save a live chat, then it eases off. */
    public static long backoffMs(int attempt) {
        long[] steps = {400, 800, 1500, 3000, 6000, 12000, 20000};
        return steps[Math.min(Math.max(attempt, 0), steps.length - 1)];
    }

    /** Two messages group when the same side sent them within two minutes. */
    public static boolean grouped(boolean mineA, long atA, boolean mineB, long atB) {
        return mineA == mineB && Math.abs(atB - atA) <= 120000 && sameDay(atA, atB);
    }

    public static boolean sameDay(long a, long b) {
        Calendar ca = Calendar.getInstance(), cb = Calendar.getInstance();
        ca.setTimeInMillis(a); cb.setTimeInMillis(b);
        return ca.get(Calendar.YEAR) == cb.get(Calendar.YEAR)
                && ca.get(Calendar.DAY_OF_YEAR) == cb.get(Calendar.DAY_OF_YEAR);
    }

    public static boolean isToday(long at, long now) { return sameDay(at, now); }
    public static boolean isYesterday(long at, long now) { return sameDay(at, now - 86400000L); }

    /** Partner local time from the self-declared offset (minutes east of UTC). */
    public static String partnerTime(Integer tzMinutes, long now) {
        if (tzMinutes == null) return "";
        TimeZone tz = TimeZone.getTimeZone("GMT" + (tzMinutes >= 0 ? "+" : "-")
                + String.format(Locale.ROOT, "%02d:%02d", Math.abs(tzMinutes) / 60, Math.abs(tzMinutes) % 60));
        Calendar c = Calendar.getInstance(tz);
        c.setTimeInMillis(now);
        int h = c.get(Calendar.HOUR_OF_DAY), m = c.get(Calendar.MINUTE);
        int h12 = h % 12 == 0 ? 12 : h % 12;
        return String.format(Locale.ROOT, "%d:%02d %s", h12, m, h < 12 ? "am" : "pm");
    }

    public static String flag(String country) {
        if (country == null || country.length() != 2 || country.equals("XX")) return "";
        StringBuilder b = new StringBuilder();
        for (char c : country.toUpperCase(Locale.ROOT).toCharArray()) {
            if (c < 'A' || c > 'Z') return "";
            b.appendCodePoint(127397 + c);
        }
        return b.toString();
    }


    /** Country shown to the stranger, auto-detected by default so the partner
     *  always sees a flag + country name: device locale region first, then
     *  time zone. "XX" (not shared) only when neither says, or the user
     *  explicitly picked it in Preferences. */
    public static String guessCountry(String localeCountry, String tzId) {
        // Time zone first: where the device actually is. Locale second —
        // plenty of phones in India run en-US.
        String fromTz = countryForTimeZone(tzId);
        if (!"XX".equals(fromTz)) return fromTz;
        if (localeCountry != null) {
            String c = localeCountry.trim().toUpperCase(Locale.ROOT);
            if (c.equals("UK")) c = "GB";
            if (c.length() == 2 && c.charAt(0) >= 'A' && c.charAt(0) <= 'Z'
                    && c.charAt(1) >= 'A' && c.charAt(1) <= 'Z' && !c.equals("XX")) return c;
        }
        return "XX";
    }

    static String countryForTimeZone(String tzId) {
        if (tzId == null) return "XX";
        switch (tzId) {
            case "Asia/Kolkata": case "Asia/Calcutta": return "IN";
            case "Asia/Karachi": return "PK";
            case "Asia/Dhaka": return "BD";
            case "Asia/Kathmandu": return "NP";
            case "Asia/Colombo": return "LK";
            case "Asia/Dubai": return "AE";
            case "Asia/Riyadh": return "SA";
            case "Asia/Tokyo": return "JP";
            case "Asia/Seoul": return "KR";
            case "Asia/Shanghai": return "CN";
            case "Asia/Singapore": return "SG";
            case "Asia/Kuala_Lumpur": return "MY";
            case "Asia/Jakarta": return "ID";
            case "Asia/Bangkok": return "TH";
            case "Asia/Manila": return "PH";
            case "Europe/London": return "GB";
            case "Europe/Paris": return "FR";
            case "Europe/Berlin": return "DE";
            case "Europe/Madrid": return "ES";
            case "Europe/Rome": return "IT";
            case "Europe/Istanbul": return "TR";
            case "Europe/Moscow": return "RU";
            case "Africa/Cairo": return "EG";
            case "Africa/Lagos": return "NG";
            case "Africa/Nairobi": return "KE";
            case "America/New_York": case "America/Chicago": case "America/Denver":
            case "America/Los_Angeles": case "Pacific/Honolulu": return "US";
            case "America/Toronto": case "America/Vancouver": return "CA";
            case "America/Mexico_City": return "MX";
            case "America/Sao_Paulo": return "BR";
            case "Australia/Sydney": case "Australia/Perth": return "AU";
            case "Pacific/Auckland": return "NZ";
            default: return "XX";
        }
    }

    public static boolean isRtl(String uiLang) { return "ar".equals(uiLang) || "ur".equals(uiLang); }

    /** A failed message keeps its text and its place; retry never duplicates. */
    public static boolean canRetry(int state) { return state == FAILED; }

    public static String clampMessage(String s, int max) {
        if (s == null || max <= 0) return "";
        if (s.length() <= max) return s;
        String out = s.substring(0, max);
        if (Character.isHighSurrogate(out.charAt(out.length() - 1))) out = out.substring(0, out.length() - 1);
        return out;
    }
}
