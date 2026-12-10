package mix;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * ニュースのフィード（RSS）: Google ニュースの検索結果フィードから、アーティストの最新記事を取る。
 * RSS/Atom フィードからニュースを取る資源。サーバの負荷に配慮して取得する。
 * 配慮: 1時間キャッシュ（同じ検索を何度もしない）、識別できる User-Agent、取得は1アーティスト1回、件数は5件まで。
 */
final class News {
    private News() {}

    record Cached(long at, List<Item> items) {}

    /** 記事1件（見出しの極性つき） */
    record Item(String title, String link, String date, String source, double tone) {}

    private static final long TTL_MS = 60L * 60 * 1000;
    private static final Map<String, Cached> CACHE = new ConcurrentHashMap<>();
    private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();

    /** テストでは、偽のフィードを返すサーバに向ける */
    private static String base() {
        String b = System.getenv("MIX_NEWS_BASE");
        return b == null || b.isBlank() ? "https://news.google.com/rss/search" : b;
    }

    static List<Item> get(String artist) throws Exception {
        String key = ("news:" + artist).toLowerCase();
        Cached c = CACHE.get(key);
        if (c != null && System.currentTimeMillis() - c.at() < TTL_MS) return c.items();

        String qs = "q=" + URLEncoder.encode(artist, StandardCharsets.UTF_8) + "&hl=ja&gl=JP&ceid=JP:ja";
        String contact = System.getenv("MB_CONTACT");
        HttpRequest req = HttpRequest.newBuilder(URI.create(base() + (base().contains("?") ? "&" : "?") + qs))
                .timeout(Duration.ofSeconds(10))
                .header("User-Agent", "MixDiscovery/1.0 (university course project; " + (contact == null || contact.isBlank() ? "no-contact" : contact) + ")")
                .GET().build();
        HttpResponse<String> res = HTTP.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        if (res.statusCode() / 100 != 2) throw new IllegalStateException("HTTP " + res.statusCode() + " news");

        List<Item> items = fromXml(res.body(), artist);
        CACHE.put(key, new Cached(System.currentTimeMillis(), items));
        return items;
    }

    /** フィードの文字列から、絞り込み・並べ替え・極性の計算まで */
    static List<Item> fromXml(String xml, String artist) throws Exception {
        return Feed.filterAndSort(Feed.parse(xml), artist, 5).stream()
                .map(i -> new Item(i.title(), i.link(), i.date(), i.source(), Sentiment.headlineTone(i.title())))
                .toList();
    }
}
