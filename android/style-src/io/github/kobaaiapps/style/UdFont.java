package io.github.kobaaiapps.style;

import android.content.Context;
import android.content.res.Resources;
import android.graphics.Typeface;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/**
 * 2026-11-11（UD すっきりを他のアプリへ広げる）: アプリに入れた BIZ UDPGothic（android-common/style/res/font・cp932 に絞った TTF・OFL）を読む。
 * 使うアプリは build.sh で android-common/style/res も aapt2 で組む（Gradle のアプリは res.srcDirs に足す）。
 * アプリの R を見ずに名前で探す（共通の部品から R を参照できないため）。読めなければ端末の書体（regular は null・bold は DEFAULT_BOLD）。
 * Tokens と別のファイル＝Tokens の試験は Android 無しで回る。
 */
public final class UdFont {
    private UdFont() {
    }

    private static Typeface regular, bold;
    private static boolean tried;

    /** 裏の糸（月の絵など）から同時に呼ばれても、読み終わる前の空を見せない（synchronized）。 */
    private static synchronized void load(Context c) {
        if (tried) return;
        tried = true;
        // getFont は Android 8（API 26）から＝それより前（minSdk 21 のアプリ）は呼ばずに端末の書体（念のため LinkageError も下で受ける）
        if (android.os.Build.VERSION.SDK_INT < 26) return;
        Resources r = c.getResources();
        try {
            int ri = r.getIdentifier("bizudp_regular", "font", c.getPackageName());
            int bi = r.getIdentifier("bizudp_bold", "font", c.getPackageName());
            if (ri != 0) regular = r.getFont(ri);
            if (bi != 0) bold = r.getFont(bi);
        } catch (RuntimeException | LinkageError e) {
            regular = bold = null;
        }
    }

    /** ふつうの字（読めなければ null＝端末の書体のまま）。 */
    public static Typeface regular(Context c) {
        load(c);
        return regular;
    }

    /** ふつうの字（読めなければ Typeface.DEFAULT）。 */
    public static Typeface regularOrDefault(Context c) {
        Typeface t = regular(c);
        return t != null ? t : Typeface.DEFAULT;
    }

    /** 太い字（いつも何か返す）。 */
    public static Typeface bold(Context c) {
        load(c);
        return bold != null ? bold : Typeface.DEFAULT_BOLD;
    }

    /** 書体のライセンス（OFL の本文・⚙「このアプリ」の i などに）。 */
    public static String license(Context c) {
        Resources r = c.getResources();
        int id = r.getIdentifier("ofl_bizudpgothic", "raw", c.getPackageName());
        if (id != 0) {
            try (InputStream in = r.openRawResource(id)) {
                ByteArrayOutputStream o = new ByteArrayOutputStream();
                byte[] b = new byte[4096];
                int n;
                while ((n = in.read(b)) > 0) o.write(b, 0, n);
                return o.toString(StandardCharsets.UTF_8.name());
            } catch (IOException | RuntimeException e) {
                // 下へ
            }
        }
        return "BIZ UDPGothic: SIL Open Font License 1.1（https://openfontlicense.org）";
    }
}
