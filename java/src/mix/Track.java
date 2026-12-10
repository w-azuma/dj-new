package mix;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** 曲の特徴（TypeScript の TrackFeature のうち、ルート探索に必要な部分）。 */
final class Track {
    final String id;
    final String title;
    final String artist;
    /** Last.fm のタグ（名前 → 重み）。順序は読み込んだ順 */
    final Map<String, Double> tags;
    /** MusicBrainz のジャンル */
    final List<String> genres;

    Track(String id, String title, String artist, Map<String, Double> tags, List<String> genres) {
        this.id = id;
        this.title = title;
        this.artist = artist;
        this.tags = tags;
        this.genres = genres;
    }

    static Track fromJson(Object o) {
        Map<String, Object> m = Json.obj(o);
        Map<String, Double> tags = new LinkedHashMap<>();
        Object t = m.get("tags");
        if (t instanceof Map) {
            for (Map.Entry<String, Object> e : Json.obj(t).entrySet()) tags.put(e.getKey(), Json.num(e.getValue(), 0));
        }
        List<String> genres = new ArrayList<>();
        for (Object g : Json.arr(m.get("genres"))) if (g instanceof String) genres.add((String) g);
        return new Track(Json.str(m.get("id"), ""), Json.str(m.get("title"), ""), Json.str(m.get("artist"), ""), tags, genres);
    }

    Map<String, Object> toJson() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", id);
        m.put("title", title);
        m.put("artist", artist);
        m.put("tags", tags);
        m.put("genres", genres);
        return m;
    }
}
