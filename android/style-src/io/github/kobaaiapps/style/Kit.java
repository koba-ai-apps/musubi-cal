package io.github.kobaaiapps.style;

import java.util.ArrayList;
import java.util.List;

/**
 * 開き方・閉じ方の共通の決まり（2026-11-18 画面の決まり「開き方・閉じ方」・使う人の答え）の値と、Android に頼らない所。
 * 画面の部品は {@link Sheet}（右から滑る ⚙ の頁）・{@link Press}（押した反応）・{@link Note}（下の札）。
 * Web 側の kit.js・kit.css も同じ値を使う。
 */
public final class Kit {
    private Kit() {}

    /** 新しい版の確認の釦の言葉（手元の形・全アプリ同じ）。 */
    public static final String CHECK = "新しいバージョンを確認";
    /** 下の札を出しておく長さ。 */
    public static final int NOTE_MS = 3000;
    /** ⚙ の頁が右から滑る速さ。 */
    public static final int SLIDE_MS = 200;
    /** 押した時に縮む倍率。 */
    public static final float PRESS_SCALE = 0.95f;
    /** 2回押しの構えが戻るまで。 */
    public static final int TWO_PRESS_MS = 3000;
    /** 2回押しの2回目として受ける最短の間（素早い2度押しで、構えの字を読む前に消さない・11/18 査読）。 */
    public static final int TWO_PRESS_MIN_MS = 400;
    /** 起動時の新しい版の確認の間隔（これより短い間には見に行かない）。 */
    public static final long START_CHECK_MS = 6L * 3600 * 1000;

    /** 起動時に新しい版を見に行くか: 入りで、前の確認から間隔が過ぎた（か時計が戻った）時だけ。 */
    public static boolean dueOnStart(boolean enabled, long lastMs, long nowMs) {
        if (!enabled) return false;
        if (lastMs <= 0 || nowMs < lastMs) return true;
        return nowMs - lastMs >= START_CHECK_MS;
    }

    /** ⚙ の頁の積み重ね。一番下は一覧（「設定」）・左上の釦は「‹ 前の名前」（一覧では「‹ 戻る」＝⚙ を閉じる）。 */
    public static final class Pages {
        private final List<String> names = new ArrayList<>();

        public Pages(String root) {
            push(root);
        }

        public void push(String name) {
            if (name == null || name.isEmpty()) throw new IllegalArgumentException("頁の名前が無い");
            names.add(name);
        }

        /** 1段戻る。一覧で呼ぶと false（⚙ を閉じる合図）。 */
        public boolean pop() {
            if (names.size() <= 1) return false;
            names.remove(names.size() - 1);
            return true;
        }

        /** 開き直すといつも一覧から。 */
        public void reset() {
            while (names.size() > 1) names.remove(names.size() - 1);
        }

        public String top() { return names.get(names.size() - 1); }

        public int depth() { return names.size(); }

        /** 左上の釦の字。 */
        public String back() {
            return names.size() <= 1 ? "‹ 戻る" : "‹ " + names.get(names.size() - 2);
        }
    }

    /** 2回押し: 1回目で構え（釦の字を「もう一度押すと…」に）・時間の内の2回目で実行・過ぎたら戻る。 */
    public static final class TwoPress {
        private final long window;
        private long armedAt = -1;

        public TwoPress(long windowMs) { window = windowMs; }

        public TwoPress() { this(TWO_PRESS_MS); }

        /** 押した。実行してよい時だけ true。 */
        public boolean press(long nowMs) {
            if (armed(nowMs) && nowMs - armedAt < TWO_PRESS_MIN_MS) return false;   // 早すぎる2回目は数えない（構えたまま）
            if (armed(nowMs)) {
                armedAt = -1;
                return true;
            }
            armedAt = nowMs;
            return false;
        }

        public boolean armed(long nowMs) {
            return armedAt >= 0 && nowMs >= armedAt && nowMs - armedAt < window;
        }

        public void cancel() { armedAt = -1; }
    }
}
