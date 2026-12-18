package com.meetastrangeranywhere.app;

import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.ImageView;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * Stranger Anywhere's own identity, carried from the site: warm paper,
 * ink, one terracotta accent, serif display. Chat-app polish in the layout,
 * not somebody else's green.
 */
public final class Ui {
    public final Context c;
    public final boolean dark;
    public final float d;
    public int bg, panel, line, txt, mut, acc, accSoft, mine, theirs, ok, bad, chatBg;

    public Ui(Context c) {
        this.c = c;
        d = c.getResources().getDisplayMetrics().density;
        dark = (c.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES;
        if (dark) {
            bg = 0xFF171310; panel = 0xFF211B16; line = 0xFF372E26; txt = 0xFFF2EAE0;
            mut = 0xFFB3A695; acc = 0xFFE07A4A; accSoft = 0xFF3A241A; mine = 0xFF5A2C17;
            theirs = 0xFF26201A; ok = 0xFF5FBF8A; bad = 0xFFFF8A7A; chatBg = 0xFF14100D;
        } else {
            bg = 0xFFFAF7F1; panel = 0xFFFFFDF9; line = 0xFFE6DED2; txt = 0xFF1D1A16;
            mut = 0xFF5F574E; acc = 0xFFB23C10; accSoft = 0xFFFBEFE6; mine = 0xFFF6DFCF;
            theirs = 0xFFFFFDF9; ok = 0xFF1E7A46; bad = 0xFFB3261E; chatBg = 0xFFF3EEE3;
        }
    }

    public int dp(float v) { return Math.round(v * d); }

    public GradientDrawable round(int fill, float radius, int stroke) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(dp(radius));
        if (stroke != 0) g.setStroke(Math.max(1, dp(1)), stroke);
        return g;
    }

    /** Bubble corners: the corner pointing at the sender stays small, and a
     *  message inside a group loses its tail entirely. */
    public GradientDrawable bubble(int fill, boolean mine, boolean first, boolean last, boolean rtl) {
        float big = dp(17), small = dp(5);
        boolean end = mine != rtl; // my bubbles sit at the end edge
        float tl = big, tr = big, br = big, bl = big;
        if (end) { tr = first ? small : big; br = last ? big : small; if (!first) tr = small; }
        else { tl = first ? small : big; bl = last ? big : small; if (!first) tl = small; }
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadii(new float[]{tl, tl, tr, tr, br, br, bl, bl});
        return g;
    }

    public TextView text(String s, float sp, int color) {
        TextView t = new TextView(c);
        t.setText(s); t.setTextSize(sp); t.setTextColor(color);
        t.setLineSpacing(dp(2), 1f);
        return t;
    }

    private static Typeface displayFont;
    /** Bundled Noto Serif SemiBold (OFL, subset) for headlines; system serif fallback. */
    public Typeface display() {
        if (displayFont == null) {
            try { displayFont = Typeface.createFromAsset(c.getAssets(), "fonts/noto-serif-semibold.ttf"); }
            catch (Exception e) { displayFont = Typeface.SERIF; }
        }
        return displayFont;
    }
    public TextView serif(String s, float sp) {
        TextView t = text(s, sp, txt);
        t.setTypeface(display());
        return t;
    }

    private static final Map<String, Bitmap> flagCache = new HashMap<>();
    /** Real flag image bundled in the APK (194 flags, flag-icons MIT):
     *  renders identically on every phone, offline, no emoji font needed.
     *  Unknown country returns null — callers show honest text instead. */
    public Bitmap flagBitmap(String code) {
        if (code == null || code.length() != 2 || code.equals("XX")) return null;
        String k = code.toLowerCase(java.util.Locale.ROOT);
        if (flagCache.containsKey(k)) return flagCache.get(k);
        Bitmap b = null;
        try (InputStream in = c.getAssets().open("flags/" + k + ".webp")) {
            b = BitmapFactory.decodeStream(in);
        } catch (Exception ignored) {}
        if (flagCache.size() > 60) flagCache.clear();
        flagCache.put(k, b);
        return b;
    }
    public ImageView flagView(String code, int wDp, int hDp, String desc) {
        Bitmap b = flagBitmap(code);
        if (b == null) return null;
        ImageView iv = new ImageView(c);
        iv.setImageBitmap(b);
        iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
        iv.setContentDescription(desc);
        iv.setBackground(round(panel, 4, line));
        iv.setClipToOutline(true);
        iv.setOutlineProvider(new android.view.ViewOutlineProvider() {
            @Override public void getOutline(View v, android.graphics.Outline o) {
                o.setRoundRect(0, 0, v.getWidth(), v.getHeight(), dp(4));
            }
        });
        iv.setLayoutParams(new LinearLayout.LayoutParams(dp(wDp), dp(hDp)));
        return iv;
    }

    /** Animated three-dot typing indicator. */
    public View typingDots() {
        final int s = dp(46), hh = dp(20);
        View v = new View(c) {
            @Override protected void onDraw(android.graphics.Canvas cv) {
                android.graphics.Paint p = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                p.setColor(mut);
                long now = System.currentTimeMillis();
                for (int i = 0; i < 3; i++) {
                    float ph = ((now + i * 180) % 1080) / 1080f;
                    float lift = (float) Math.sin(ph * Math.PI) * dp(4);
                    p.setAlpha(120 + (int) (120 * Math.sin(ph * Math.PI)));
                    cv.drawCircle(dp(10) + i * dp(13), hh / 2f - lift + dp(2), dp(3.4f), p);
                }
                postInvalidateDelayed(40);
            }
        };
        v.setLayoutParams(new LinearLayout.LayoutParams(s, hh));
        v.setContentDescription("typing");
        return v;
    }

    /** Gentle screen enter: fade + slight rise. No theatre. */
    public void animateIn(View v) {
        v.setAlpha(0f); v.setTranslationY(dp(10));
        v.animate().alpha(1f).translationY(0).setDuration(220)
                .setInterpolator(new android.view.animation.DecelerateInterpolator()).start();
    }

    public Button button(String s, boolean primary) {
        Button b = new Button(c);
        b.setText(s); b.setAllCaps(false); b.setTextSize(15);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setMinHeight(dp(52)); b.setMinimumHeight(dp(52));
        b.setPadding(dp(18), dp(10), dp(18), dp(10));
        b.setStateListAnimator(null);
        if (primary) { b.setBackground(round(acc, 13, 0)); b.setTextColor(dark ? 0xFF1D1008 : Color.WHITE); }
        else { b.setBackground(round(panel, 13, line)); b.setTextColor(txt); }
        return b;
    }

    public Button chip(String s, boolean on) {
        Button b = new Button(c);
        b.setText(s); b.setAllCaps(false); b.setTextSize(14);
        b.setMinHeight(dp(48)); b.setMinimumHeight(dp(48));
        b.setPadding(dp(16), dp(6), dp(16), dp(6));
        b.setStateListAnimator(null);
        b.setBackground(round(on ? acc : panel, 999, on ? 0 : line));
        b.setTextColor(on ? (dark ? 0xFF1D1008 : Color.WHITE) : txt);
        return b;
    }

    public LinearLayout col() {
        LinearLayout l = new LinearLayout(c);
        l.setOrientation(LinearLayout.VERTICAL);
        return l;
    }

    public LinearLayout row() {
        LinearLayout l = new LinearLayout(c);
        l.setOrientation(LinearLayout.HORIZONTAL);
        l.setGravity(Gravity.CENTER_VERTICAL);
        return l;
    }

    public View space(int h) {
        View v = new View(c);
        v.setLayoutParams(new LinearLayout.LayoutParams(1, dp(h)));
        return v;
    }

    public LinearLayout.LayoutParams lp(int w, int h, int top) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(w, h);
        p.topMargin = dp(top);
        return p;
    }

    public LinearLayout.LayoutParams match(int top) {
        return lp(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, top);
    }

    /** Two Dots Hello — the picked mark (2026-12-18), drawn rather than shipped:
     *  cream squircle tile, terracotta + amber dots, ink smile. */
    public View logo(int sizeDp) {
        final int s = dp(sizeDp);
        View v = new View(c) {
            @Override protected void onDraw(android.graphics.Canvas cv) {
                android.graphics.Paint p = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                float u = s / 100f;
                // tile
                p.setStyle(android.graphics.Paint.Style.FILL);
                p.setColor(0xFFFAF3E7);
                android.graphics.RectF tile = new android.graphics.RectF(5.9f*u, 5.9f*u, 94.2f*u, 94.2f*u);
                cv.drawRoundRect(tile, 23.4f*u, 23.4f*u, p);
                p.setStyle(android.graphics.Paint.Style.STROKE);
                p.setStrokeWidth(2.5f*u); p.setColor(0xFF2B2118);
                cv.drawRoundRect(tile, 23.4f*u, 23.4f*u, p);
                // dots
                float[][] dots = {{34.7f, 0xFFC2410C}, {65.4f, 0xFFF2A93B}};
                for (float[] dot : dots) {
                    p.setStyle(android.graphics.Paint.Style.FILL);
                    p.setColor((int) dot[1]);
                    cv.drawCircle(dot[0]*u, 39.1f*u, 11.5f*u, p);
                    p.setStyle(android.graphics.Paint.Style.STROKE);
                    p.setStrokeWidth(2.3f*u); p.setColor(0xFF2B2118);
                    cv.drawCircle(dot[0]*u, 39.1f*u, 11.5f*u, p);
                }
                // smile
                p.setStyle(android.graphics.Paint.Style.STROKE);
                p.setStrokeWidth(5.7f*u); p.setColor(0xFF2B2118);
                cv.drawArc(new android.graphics.RectF(29.3f*u, 42f*u, 70.9f*u, 78.1f*u),
                        25f, 130f, false, p);
            }
        };
        v.setLayoutParams(new LinearLayout.LayoutParams(s, s));
        v.setContentDescription("Stranger Anywhere");
        return v;
    }

    /** Pulsing rings around the two dots for searching — honest motion, no fake people. */
    public View pulse() {
        final int s = dp(120);
        final long t0 = System.currentTimeMillis();
        View v = new View(c) {
            @Override protected void onDraw(android.graphics.Canvas cv) {
                float ph = ((System.currentTimeMillis() - t0) % 1800) / 1800f;
                android.graphics.Paint p = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                p.setStyle(android.graphics.Paint.Style.STROKE);
                for (int i = 0; i < 2; i++) {
                    float f = (ph + i * 0.5f) % 1f;
                    p.setStrokeWidth(dp(2));
                    p.setColor(acc);
                    p.setAlpha((int) (130 * (1 - f)));
                    cv.drawCircle(s / 2f, s / 2f, dp(18) + f * dp(38), p);
                }
                p.setAlpha(255);
                p.setStyle(android.graphics.Paint.Style.FILL);
                p.setColor(0xFFC2410C); cv.drawCircle(s / 2f - dp(13), s / 2f - dp(4), dp(10), p);
                p.setColor(0xFFF2A93B); cv.drawCircle(s / 2f + dp(13), s / 2f - dp(4), dp(10), p);
                p.setStyle(android.graphics.Paint.Style.STROKE);
                p.setStrokeWidth(dp(4)); p.setColor(txt);
                cv.drawArc(new android.graphics.RectF(s/2f - dp(17), s/2f - dp(8), s/2f + dp(17), s/2f + dp(22)),
                        25f, 130f, false, p);
                postInvalidateDelayed(33);
            }
        };
        v.setLayoutParams(new LinearLayout.LayoutParams(s, s));
        return v;
    }
}
