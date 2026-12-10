package mix;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/** タグの計算（server/recommend.ts の normTags・cosine・jaccard・genreSet・moodVector と同じ式）。 */
final class Tags {
    private Tags() {}

    /** ムード → それを表すタグ（手動の対応表）。順序は TypeScript 側と同じ */
    static final Map<String, List<String>> MOOD_TAGS = new LinkedHashMap<>();
    static {
        MOOD_TAGS.put("chill", List.of("chill", "chillout", "relax", "relaxing", "mellow", "calm", "ambient", "lounge", "downtempo", "easy listening"));
        MOOD_TAGS.put("energetic", List.of("energetic", "dance", "party", "upbeat", "club", "house", "edm", "techno", "electronic", "workout", "hard rock", "punk"));
        MOOD_TAGS.put("happy", List.of("happy", "feel good", "feelgood", "summer", "fun", "cheerful", "sunny", "uplifting"));
        MOOD_TAGS.put("sad", List.of("sad", "melancholy", "melancholic", "emotional", "heartbreak", "depressing", "melancholia"));
        MOOD_TAGS.put("dark", List.of("dark", "gothic", "industrial", "doom", "aggressive", "metal", "brooding", "post-punk"));
        MOOD_TAGS.put("dreamy", List.of("dreamy", "dream pop", "shoegaze", "atmospheric", "ethereal", "chillwave", "psychedelic"));
    }

    /** 名前を小文字にそろえ、重みの最大が 1 になるように割る */
    static Map<String, Double> normTags(Map<String, Double> tags) {
        Map<String, Double> out = new LinkedHashMap<>();
        double max = 0;
        for (Map.Entry<String, Double> e : tags.entrySet()) {
            String key = e.getKey().trim().toLowerCase(Locale.ROOT);
            if (key.isEmpty()) continue;
            double v = Math.max(out.getOrDefault(key, 0.0), e.getValue());
            out.put(key, v);
            max = Math.max(max, v);
        }
        if (max > 0) {
            final double m = max;
            out.replaceAll((k, v) -> v / m);
        }
        return out;
    }

    static double cosine(Map<String, Double> a, Map<String, Double> b) {
        double dot = 0, na = 0, nb = 0;
        for (Map.Entry<String, Double> e : a.entrySet()) {
            double v = e.getValue();
            na += v * v;
            Double bv = b.get(e.getKey());
            if (bv != null && bv != 0) dot += v * bv;
        }
        for (double v : b.values()) nb += v * v;
        return (na != 0 && nb != 0) ? dot / Math.sqrt(na * nb) : 0;
    }

    static double jaccard(Set<String> a, Set<String> b) {
        if (a.isEmpty() || b.isEmpty()) return 0;
        int inter = 0;
        for (String x : a) if (b.contains(x)) inter++;
        return (double) inter / (a.size() + b.size() - inter);
    }

    /** ジャンルの集合 = MusicBrainz のジャンル + Last.fm の上位5タグ */
    static Set<String> genreSet(Track t) {
        List<Map.Entry<String, Double>> es = new ArrayList<>(normTags(t.tags).entrySet());
        es.sort((x, y) -> Double.compare(y.getValue(), x.getValue())); // 安定ソート: 同じ重みは元の順
        Set<String> out = new LinkedHashSet<>();
        for (String g : t.genres) out.add(g.toLowerCase(Locale.ROOT));
        for (int i = 0; i < Math.min(5, es.size()); i++) out.add(es.get(i).getKey());
        return out;
    }

    /** タグの重みのうち、各ムードのタグが占める割合 */
    static Map<String, Double> moodVector(Map<String, Double> tags) {
        Map<String, Double> n = normTags(tags);
        double total = 0;
        for (double v : n.values()) total += v;
        if (total == 0) total = 1;
        Map<String, Double> vec = new LinkedHashMap<>();
        for (Map.Entry<String, List<String>> m : MOOD_TAGS.entrySet()) {
            double s = 0;
            for (Map.Entry<String, Double> e : n.entrySet()) if (m.getValue().contains(e.getKey())) s += e.getValue();
            vec.put(m.getKey(), s / total);
        }
        return vec;
    }
}
