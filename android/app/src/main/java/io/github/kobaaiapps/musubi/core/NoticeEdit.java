package io.github.kobaaiapps.musubi.core;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;

/**
 * 通知（頁の sw.js が出す「{名前}さんが予定を追加／変更／削除」＋本文「題\n12月16日(水) 22:32〜23:32」＋ tag 'ev-{予定の id}'）から、ウィジェットの予定表の写しをどう直すかを決める。
 * Android に頼らない純粋な関数（試験は CoreTest）。写しの読み書き（org.json）は Store が受け持ち、ここは「どの行をどうするか」だけ返す。
 *
 * 写しの予定の id は、頁の widgetFeed が付ける「予定の id」か、繰り返しの回なら「予定の id~回の日」。通知の tag の id（eventId）は、その場で書き換えられた記録の id
 * （この日だけ直す・消す時は回ごとの別の記録の id）＝写しの id と一致しない事がある。その時は題・日・時刻で当てる。
 * 日・時刻は通知の本文の開始（NoticeText）。終わりは本文に載っているが読まない（日をまたぐ長さは前の長さのまま・時刻が変わったら終わりの時刻は捨てる）。
 */
public final class NoticeEdit {
    private NoticeEdit() {}

    /** 写しの予定の1行（id・題・開始の日・開始の時刻。終日は null）。 */
    public static final class Row {
        public final String id, title, time;
        public final LocalDate date;

        public Row(String id, String title, LocalDate date, String time) {
            this.id = id == null ? "" : id; this.title = title == null ? "" : title; this.date = date; this.time = time;
        }
    }

    /** 1つの直し。index＝写しの何番目か（-1＝足す）。remove＝その行を消す。足す・直す時は title・date・time を新しい値に。 */
    public static final class Op {
        public final int index;
        public final boolean remove;
        public final String id, title, time;
        public final LocalDate date;

        Op(int index, boolean remove, String id, String title, LocalDate date, String time) {
            this.index = index; this.remove = remove; this.id = id; this.title = title; this.date = date; this.time = time;
        }

        @Override public String toString() {
            return (remove ? "RM#" + index : index < 0 ? "ADD" : "SET#" + index) + ":" + id + "|" + title + "|" + date + "|" + time;
        }
    }

    /** 通知の題から種類を読む。「…さんが予定を追加」→ add・「…変更」→ change・「…削除」→ delete・その他（参加の申し込み等）は null。 */
    public static String actionOf(CharSequence title) {
        if (title == null) return null;
        String t = title.toString().trim();
        if (t.endsWith("を追加")) return "add";
        if (t.endsWith("を変更")) return "change";
        if (t.endsWith("を削除")) return "delete";
        return null;
    }

    /**
     * Chrome が委任先へ渡す通知の tag（platformTag）から、頁が付けた 'ev-{予定の id}' の id を取り出す。
     * Chrome の tag の形（エミュレータの Chrome 113 で通知の記録を見て確かめた）: 「p#https://出元/#1ev-{id}」（tag 付きは '#1'・tag 無しは '#0'＋番号）。
     * 出元の名前に 'ev-' が入りうる（例 dev-x.example）ので、'#1ev-'・'#0ev-' の印を先に探し、無ければ最後の 'ev-'。'ev-' の後ろから ';'・'#'・空白の前まで。無ければ null。
     */
    public static String eventIdOf(String platformTag) {
        if (platformTag == null) return null;
        int i = platformTag.indexOf("#1ev-");
        if (i < 0) i = platformTag.indexOf("#0ev-");
        int skip = 5;
        if (i < 0) { i = platformTag.lastIndexOf("ev-"); skip = 3; }
        if (i < 0) return null;
        int s = i + skip, e = s;
        while (e < platformTag.length() && ";# \t\r\n".indexOf(platformTag.charAt(e)) < 0) e++;
        String id = platformTag.substring(s, e);
        return id.isEmpty() || id.length() > 200 ? null : id;
    }

    /** 写しの予定の id に対応するリマインダーの鍵の頭（頁の alarms の key は「予定の id|回|…」・繰り返しの回は写しの id が「予定の id~回」）。 */
    public static String alarmKeyPrefix(String rowId) {
        int t = rowId.indexOf('~');
        return t < 0 ? rowId + "|" : rowId.substring(0, t) + "|" + rowId.substring(t + 1) + "|";
    }

    private static boolean idMatch(Row r, String id) {
        return id != null && !id.isEmpty() && (r.id.equals(id) || r.id.startsWith(id + "~"));
    }

    private static boolean sameSlot(Row r, String title, LocalDate date, String time) {
        return r.title.equals(title) && r.date.equals(date) && (time == null ? r.time == null : time.equals(r.time));
    }

    /**
     * action＝add／change／delete・id＝通知の tag の予定の id（読めなければ null）・title・date・time＝通知の本文の題と開始（終日は time=null）。
     * 返すのは直しの並び（空＝何もしない）。add・change で題か日が読めない時は呼ばない（呼び手が先に断る）。
     */
    public static List<Op> decide(List<Row> rows, String action, String id, String title, LocalDate date, String time) {
        List<Op> ops = new ArrayList<>();
        if (action == null) return ops;
        if ("delete".equals(action)) {
            boolean byId = false;
            for (int i = 0; i < rows.size(); i++) {
                if (idMatch(rows.get(i), id)) { ops.add(new Op(i, true, rows.get(i).id, null, null, null)); byId = true; }
            }
            if (!byId) {
                for (int i = 0; i < rows.size(); i++) {
                    if (sameSlot(rows.get(i), title, date, time)) ops.add(new Op(i, true, rows.get(i).id, null, null, null));
                }
            }
            return ops;
        }
        // add・change: id が合う行（その予定そのもの＝1行・繰り返しの回＝id~回の日）を新しい値にする
        Integer exact = null;
        List<Integer> occ = new ArrayList<>();
        for (int i = 0; i < rows.size(); i++) {
            Row r = rows.get(i);
            if (id != null && r.id.equals(id)) exact = i;
            else if (idMatch(r, id)) occ.add(i);
        }
        if (exact != null) {
            Row r = rows.get(exact);
            if (!sameSlot(r, title, date, time)) ops.add(new Op(exact, false, r.id, title, date, time));
            return ops;
        }
        if (!occ.isEmpty()) {
            for (int i : occ) {          // 繰り返しの回: 通知の日の回だけ直す（日が動いた回は頁を開いた時に直る）
                Row r = rows.get(i);
                if (r.date.equals(date) && !sameSlot(r, title, date, time)) ops.add(new Op(i, false, r.id, title, date, time));
            }
            return ops;
        }
        for (Row r : rows) if (sameSlot(r, title, date, time)) return ops;     // もう同じ物がある
        ops.add(new Op(-1, false, id != null ? id : "note~" + date + "~" + time + "~" + title.hashCode(), title, date, time));
        return ops;
    }
}
