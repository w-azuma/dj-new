package mix;

import java.util.List;
import java.util.regex.Pattern;

/**
 * ニュース見出しの感情分析（辞書方式。shared/sentiment.ts の Java 版）。
 * 単語ごとの極性（+/-）を足し合わせて、文の極性を決める。
 * 形態素解析は使わず、見出しに語が含まれるかを調べる簡易版。
 */
final class Sentiment {
    private Sentiment() {}

    private record Entry(Pattern re, int weight) {}

    private static Entry e(String re, int w, boolean ignoreCase) {
        return new Entry(ignoreCase ? Pattern.compile(re, Pattern.CASE_INSENSITIVE) : Pattern.compile(re), w);
    }

    // 英語は「語」の単位で一致させる（deadline は dead に、white は hit に一致しない）。日本語は部分一致。
    // 数字の前後も見る（「1位」が「11位」に一致しないように）。
    private static final List<Entry> POS = List.of(
            e("優勝|受賞|快挙|大ヒット|絶賛|感動", 2, false),
            e("(?<![0-9])1位|初登場|首位", 2, false),
            e("記録|好評|人気|話題|注目|新曲|発売|リリース|決定|開催|復活|最高|成功|祝", 1, false),
            e("\\b(win|wins|won|winner|winning|award|awards|awarded|sold.out|praise|praised|triumph)\\b", 2, true),
            e("\\b(best|hit|hits|record|records|love|loved|new album|celebrates|success|comeback)\\b", 1, true));
    private static final List<Entry> NEG = List.of(
            e("逮捕|死去|訃報|炎上|不祥事|解散|不倫|事故|訴訟|活動休止|中止", -2, false),
            e("延期|休止|批判|騒動|謝罪|体調不良|離脱|疑惑|問題|トラブル|失速|低迷", -1, false),
            e("\\b(arrest|arrested|dead|dies|died|death|scandal|lawsuit|sued|cancel|cancels|cancelled|canceled|break.?up|split|disband|disbands|quit|quits)\\b", -2, true),
            e("\\b(postpone|postponed|controversy|slam|slams|backlash|feud)\\b", -1, true));

    private static double clamp(double x) { return Math.max(-1, Math.min(1, x)); }

    /** 見出し1本の極性（-1〜+1）。辞書に当たる語がなければ 0。同じ辞書の行は、何語当たっても1回だけ数える */
    static double headlineTone(String title) {
        int s = 0;
        for (Entry x : POS) if (x.re().matcher(title).find()) s += x.weight();
        for (Entry x : NEG) if (x.re().matcher(title).find()) s += x.weight();
        return clamp(s / 3.0);
    }

    /** 見出しの極性の平均（-1〜+1）。件数が 0 なら 0 */
    static double averageTone(double[] tones) {
        if (tones.length == 0) return 0;
        double sum = 0;
        for (double t : tones) sum += t;
        return clamp(sum / tones.length);
    }

    static String toneLabel(double tone) {
        return tone >= 0.15 ? "明るい" : tone <= -0.15 ? "暗い" : "ふつう";
    }
}
