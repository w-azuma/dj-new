package mix;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Java だけで動く単体テスト（ライブラリ不要）。
 * 実行: javac -encoding UTF-8 -d out src/mix/*.java && java -cp out mix.SelfTest
 * TypeScript 版との一致は、server/java.test.ts で確かめている。
 */
public final class SelfTest {
    private static int fail = 0;

    private static void ok(boolean c, String m) {
        if (c) System.out.println("OK " + m);
        else { fail++; System.err.println("NG " + m); }
    }

    private static Track track(int i, double p, double e) {
        Map<String, Double> tags = new LinkedHashMap<>();
        tags.put("energetic", e);
        tags.put("chill", 1 - e);
        for (int k = 0; k <= 10; k++) {
            double w = Math.exp(-((p - k) * (p - k)) / 2);
            if (w > 0.05) tags.put("g" + k, w * 2.5);
        }
        return new Track("t" + i, "T" + i, "A" + i, tags, new ArrayList<>());
    }

    public static void main(String[] args) throws Exception {
        // 感情分析
        ok(Sentiment.headlineTone("Taylor Swift wins award") > 0, "感情分析: 受賞は正");
        ok(Sentiment.headlineTone("活動休止を発表") < 0, "感情分析: 活動休止は負");
        ok(Sentiment.headlineTone("deadline for the white album") == 0, "感情分析: deadline は dead に、white は hit に一致しない");
        ok(Sentiment.headlineTone("11位に入った") == 0 && Sentiment.headlineTone("1位を獲得") > 0, "感情分析: 11位 は 1位 に一致しない");
        ok(Sentiment.toneLabel(0.5).equals("明るい") && Sentiment.toneLabel(-0.5).equals("暗い") && Sentiment.toneLabel(0).equals("ふつう"), "感情分析: ラベル");

        // JSON
        Object o = Json.parse("{\"a\":[1,2.5,\"x\\n\\u3042\"],\"b\":null,\"c\":true}");
        String w = Json.write(o);
        ok(w.equals("{\"a\":[1,2.5,\"x\\nあ\"],\"b\":null,\"c\":true}"), "JSON: 読み書きがもとに戻る");

        // フィード
        List<Feed.Item> items = Feed.parse("<rss><channel><item><title>A &amp; B</title><link>http://x/1</link><pubDate>Tue, 27 Oct 2026 05:00:00 GMT</pubDate></item></channel></rss>");
        ok(items.size() == 1 && items.get(0).title().equals("A & B") && items.get(0).date().equals("2026-10-27T05:00:00.000Z"), "フィード: 文字参照と日付");

        // 探索
        List<Track> world = new ArrayList<>();
        java.util.Random r = new java.util.Random(7);
        for (int i = 0; i < 100; i++) world.add(track(i, r.nextDouble() * 10, r.nextDouble()));
        Map<String, Double> pos = new LinkedHashMap<>();
        for (int i = 0; i < world.size(); i++) pos.put(world.get(i).id, 0.0);
        // p を持たない Track なので、タグの距離そのもので「近い10曲」を返す
        Route.Expander expand = t -> {
            List<Track> others = new ArrayList<>(world);
            others.removeIf(x -> x.id.equals(t.id));
            others.sort((a, b) -> Double.compare(Route.tagDistance(t, a), Route.tagDistance(t, b)));
            return others.subList(0, 10);
        };
        Track start = world.get(0), goal = world.get(1);
        Route.Result res = Route.plan(start, goal, 4, Route.Shape.PEAK, expand, 0);
        ok(res != null && res.tracks.size() == 6 && res.tracks.get(0) == start && res.tracks.get(5) == goal, "探索: 出発→途中4曲→ゴールの6曲");
        ok(res != null && res.tracks.stream().map(t -> t.id).distinct().count() == 6, "探索: 同じ曲を2回通らない");
        ok(res != null && res.dists.length == 5 && res.target.length == 6, "探索: 距離5個・目標曲線6個");
        double[] c = Route.targetCurve(0.2, 0.8, 4, Route.Shape.SMOOTH);
        ok(c.length == 6 && c[0] == 0.2 && Math.abs(c[5] - 0.8) < 1e-12, "目標曲線: 両端が出発とゴールのエネルギー");
        ok(Route.plan(start, goal, 4, Route.Shape.SMOOTH, t -> new ArrayList<>(), 0) == null, "探索: 候補がなければ null");

        if (fail > 0) { System.err.println(fail + " 件 NG"); System.exit(1); }
    }
}
