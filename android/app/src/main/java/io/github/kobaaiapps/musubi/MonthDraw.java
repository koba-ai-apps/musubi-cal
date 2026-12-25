package io.github.kobaaiapps.musubi;

import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Typeface;

import java.time.LocalDate;
import java.time.YearMonth;
import java.util.List;

import io.github.kobaaiapps.musubi.core.Colors;
import io.github.kobaaiapps.musubi.core.Feed;
import io.github.kobaaiapps.musubi.core.Month;
import io.github.kobaaiapps.musubi.core.Opts;
import io.github.kobaaiapps.musubi.core.Plan;
import io.github.kobaaiapps.style.Tokens;
import io.github.kobaaiapps.style.UdFont;

/** 月の暦の升目（曜日の行・日・予定の文字）を1枚の絵に描く。地は透明（ウィジェットの地が透けて見える）。
 *  並べ方と大きさは core/Month、ここは描くだけ。明暗は Tokens.UD の light／dark と色の表（values / values-night）をそれぞれ読んで2枚描く。 */
final class MonthDraw {
    private MonthDraw() {}

    /** 描いた回数（地の値を毎回変えるため・初めの値は起動ごとにばらす）。 */
    private static final java.util.concurrent.atomic.AtomicInteger DRAWN = new java.util.concurrent.atomic.AtomicInteger((int) (System.currentTimeMillis() & 0xffff));

    private static final String[] DOW = {"日", "月", "火", "水", "木", "金", "土"};

    /** ym の月を gw×gh（dp）の絵に px（1dp の画素数）で描く。today＝朱の丸を付ける日。o＝月曜始まり・六曜・祝日の名前。 */
    static Bitmap draw(Context base, boolean dark, Feed f, LocalDate today, YearMonth ym, Opts o, Month.Fit fit, float gw, float gh, float px) {
        Configuration cf = new Configuration(base.getResources().getConfiguration());
        cf.uiMode = (cf.uiMode & ~Configuration.UI_MODE_NIGHT_MASK) | (dark ? Configuration.UI_MODE_NIGHT_YES : Configuration.UI_MODE_NIGHT_NO);
        Context c = base.createConfigurationContext(cf);
        // 1.7: 役の色は Tokens.UD（明暗）。土日祝・前後の月は予定表の決まりの色（colors.xml）
        Tokens.Colors ud = dark ? Tokens.UD.dark : Tokens.UD.light;
        int fg = ud.fg, muted = ud.muted, accent = ud.accent, accentText = ud.accentText, onAccent = ud.onAccent, line = ud.line,
                other = c.getColor(R.color.w_other), sun = c.getColor(R.color.w_sun), sat = c.getColor(R.color.w_sat);

        Bitmap bm = Bitmap.createBitmap(Math.max(1, Math.round(gw * px)), Math.max(1, Math.round(gh * px)), Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(bm);
        cv.drawColor(Month.ground(DRAWN.getAndIncrement()));      // 毎回ちがう絵にする（見えない薄さ・訳は Month.ground）
        cv.scale(px, px);           // ここから先は dp で描く
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
        // 1.7: 字は BIZ UDPGothic（入れた書体は ふつう と 太い の2つ＝前の中くらい（500）は ふつう で描く）
        Typeface regular = UdFont.regularOrDefault(base), medium = regular, bold = UdFont.bold(base);

        // 曜日の行（月曜始まりなら月から）
        p.setTextAlign(Paint.Align.CENTER);
        p.setTextSize(Math.min(fit.dowH * 0.68f, 12f));
        p.setTypeface(regular);
        for (int k = 0; k < 7; k++) {
            int dw = o.monday ? (k + 1) % 7 : k;          // 0＝日〜6＝土
            p.setColor(dw == 0 ? sun : dw == 6 ? sat : muted);
            cv.drawText(DOW[dw], fit.cellW * (k + 0.5f), mid(p, fit.dowH / 2f), p);
        }

        LocalDate d = Plan.gridStart(ym.getYear(), ym.getMonthValue(), o.monday);
        RectF r = new RectF();
        for (int w = 0; w < fit.weeks; w++) {
            float y0 = fit.dowH + w * fit.cellH;
            p.setColor(line);       // 週の区切りの細い線
            p.setStrokeWidth(0.6f);
            cv.drawLine(0, y0, gw, y0, p);
            LocalDate ws = d;
            int[] alphas = new int[7];
            for (int k = 0; k < 7; k++, d = d.plusDays(1)) {
                float x0 = k * fit.cellW;
                boolean isToday = d.equals(today), inMonth = d.getMonthValue() == ym.getMonthValue();
                boolean known = f.covers(d);         // 読めた範囲の外の日＝薄い日付だけ（印・題・六曜・祝日の名前は出さない・1.4.2）
                int alpha = inMonth ? 255 : 120;     // 前後の月は薄く
                alphas[k] = alpha;

                // 日の数字（今日は朱の丸に白い字・土は藍・日祝は赤）。六曜を出す時は数字を左に寄せ、右に小さく六曜
                String rk = o.rokuyo && fit.text && known ? f.rokuyo.get(d) : null;
                p.setTextSize(fit.numSp);
                p.setTypeface(isToday ? bold : medium);
                String num = String.valueOf(d.getDayOfMonth());
                float cy = y0 + fit.numH / 2f + 0.5f, rad = Math.min(fit.numSp * 0.78f, fit.numH / 2f);
                float cx = rk != null ? x0 + 2f + Math.max(rad, p.measureText(num) / 2f) : x0 + fit.cellW / 2f;
                p.setTextAlign(Paint.Align.CENTER);
                if (isToday) {
                    p.setColor(accent);
                    cv.drawCircle(cx, cy, rad, p);
                    p.setColor(onAccent);
                } else {
                    int kd = Plan.kind(f, d);
                    p.setColor(!inMonth || !known ? other : kd == 2 ? sun : kd == 1 ? sat : fg);
                }
                cv.drawText(num, cx, mid(p, cy), p);
                if (!known) continue;
                if (rk != null) {
                    float rx = cx + Math.max(rad, p.measureText(num) / 2f) + 1.5f;
                    p.setTextAlign(Paint.Align.LEFT);
                    p.setTypeface(regular);
                    p.setTextSize(fit.subSp);
                    p.setColor("大安".equals(rk) ? accentText : muted);
                    p.setAlpha(alpha);
                    String s = Month.ellipsize(rk, x0 + fit.cellW - 1f - rx, t -> p.measureText(t));
                    if (s.equals(rk)) cv.drawText(s, rx, mid(p, cy), p);      // 入らない時は出さない（「大…」にしない）
                }

                if (!fit.text) {            // 狭い時は人の色の点（3つまで）
                    List<String> dots = Plan.dots(f, d, 3);
                    float rr = Math.max(1.3f, Math.min(fit.cellW * 0.06f, 2.6f)), dy = y0 + fit.numH + rr + 0.5f;
                    if (dots.isEmpty() || dy + rr > y0 + fit.cellH) continue;
                    float sx = cx - (dots.size() - 1) * rr * 1.4f;
                    for (int i = 0; i < dots.size(); i++) {
                        p.setColor(Colors.argb(dots.get(i)));
                        p.setAlpha(alpha);
                        cv.drawCircle(sx + i * rr * 2.8f, dy, rr, p);
                    }
                }
            }
            if (fit.text) drawWeek(cv, p, r, f, ws, o, fit, y0, alphas, fg, muted, sun, regular, medium);
        }
        return bm;
    }

    /** 1週の祝日の名前と予定（1.7.3）。行（レーン）は週ごとに Month.week が決める＝何日も続く予定は週の中で1本の帯
     *  （頁の月の画面のように）。前後の月の日の上は薄く（列ごとに切り取って薄さを変える）。 */
    private static void drawWeek(Canvas cv, Paint p, RectF r, Feed f, LocalDate ws, Opts o, Month.Fit fit, float y0, int[] alphas,
                                 int fg, int muted, int sun, Typeface regular, Typeface medium) {
        Month.Week wk = Month.week(f, ws, fit, o.holiday);
        float cw = fit.cellW, ry = y0 + fit.numH + 1f;
        boolean anyHol = false;
        // 祝日の名前: 日付の下に六曜と同じ小さな赤い字の1段（真ん中寄せ・入らなければ「…」＝Web の .dnum i・1.4）。
        // 段はその週の全部の日で取る（帯の行が日ごとにずれない）
        for (int k = 0; k < 7; k++) {
            if (wk.hol[k] == null) continue;
            anyHol = true;
            float x0 = k * cw;
            cv.save();
            cv.clipRect(x0 + 1f, y0, x0 + cw - 1f, y0 + fit.cellH);
            p.setTextAlign(Paint.Align.CENTER);
            p.setTextSize(fit.subSp);
            p.setTypeface(regular);
            p.setColor(sun);
            p.setAlpha(alphas[k]);
            cv.drawText(fitText(p, wk.hol[k], cw - 3f), x0 + cw / 2f, mid(p, ry - 0.5f + fit.holH / 2f), p);
            cv.restore();
        }
        if (anyHol) ry += fit.holH;

        // 予定の文字（帯・縦線＋濃い字・+n）。入らない題は1字ずつ詰めて「…」（1.3）
        p.setTextAlign(Paint.Align.LEFT);
        p.setTextSize(fit.fontSp);
        for (Month.Bar it : wk.bars) {
            float top = ry + it.lane * fit.rowH, rm = top + fit.rowH / 2f;
            float x0 = it.a * cw, x1 = (it.b + 1) * cw;
            p.setTypeface(medium);                      // 題の「…」詰めは帯ごとに1回（列ごとに繰り返さない・査読）
            String txt = it.kind == Month.Kind.MORE ? it.text
                    : fitText(p, it.text, x1 - 1.5f - (x0 + (it.kind == Month.Kind.BAND ? 3f : 5.5f)));
            for (int k = it.a; k <= it.b; k++) {        // 列ごとに切り取って、その日の薄さで描く（字は帯の頭に1回）
                cv.save();
                cv.clipRect(k * cw, y0, (k + 1) * cw, y0 + fit.cellH);
                if (it.kind == Month.Kind.BAND) {
                    // 帯は始まりの日から終わりの日まで1本。週の頭・終わり（や読めた範囲の端）で切れる側は角を丸めず端まで（Web の cl・cr）
                    float l = it.cutL ? x0 : x0 + 1f, rt = it.cutR ? x1 : x1 - 1f;
                    p.setColor(Colors.argb(it.color));
                    p.setAlpha(alphas[k]);
                    r.set(l, top + 0.5f, rt, top + fit.rowH - 0.5f);
                    float rl = it.cutL ? 0f : 2.5f, rr = it.cutR ? 0f : 2.5f;     // 重ね塗りしない（薄い日で濃くならない）
                    Path band = new Path();
                    band.addRoundRect(r, new float[]{rl, rl, rr, rr, rr, rr, rl, rl}, Path.Direction.CW);
                    cv.drawPath(band, p);
                    p.setColor(it.textColor);
                    p.setAlpha(alphas[k]);
                    p.setTypeface(medium);
                    cv.drawText(txt, x0 + 3f, mid(p, rm), p);
                } else if (it.kind == Month.Kind.LINE) {
                    cv.clipRect(x0 + 1f, y0, x1 - 1f, y0 + fit.cellH);
                    float lh = fit.fontSp * 0.95f;
                    p.setColor(Colors.argb(it.color));
                    p.setAlpha(alphas[k]);
                    r.set(x0 + 1.5f, rm - lh / 2f, x0 + 4f, rm + lh / 2f);
                    cv.drawRoundRect(r, 1.25f, 1.25f, p);
                    p.setColor(fg);
                    p.setAlpha(alphas[k]);
                    p.setTypeface(medium);
                    cv.drawText(txt, x0 + 5.5f, mid(p, rm), p);
                } else {
                    cv.clipRect(x0 + 1f, y0, x1 - 1f, y0 + fit.cellH);
                    p.setColor(muted);
                    p.setTypeface(regular);
                    cv.drawText(it.text, x0 + 3f, mid(p, rm), p);
                }
                cv.restore();
            }
        }
    }

    private static String fitText(Paint p, String s, float w) {
        return Month.ellipsize(s, w, t -> p.measureText(t));
    }

    /** 字の上下の真ん中を y に置く時の baseline。 */
    private static float mid(Paint p, float y) {
        Paint.FontMetrics m = p.getFontMetrics();
        return y - (m.ascent + m.descent) / 2f;
    }
}
