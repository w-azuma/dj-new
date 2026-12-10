package mix;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.URLDecoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;

/**
 * MIX DISCOVERY の Java 側のサービス。Node のサーバ（server/index.ts）が起動して、手元（127.0.0.1）の
 * ポートで呼ぶ。外部に公開しない。次の4つを受け持つ。
 *   GET  /health                   動作確認
 *   GET  /news?artist=…            ニュースのフィードを取り、見出しの極性を付ける（News, Feed, Sentiment）
 *   POST /tone  {titles:[…]}       見出しの極性の計算だけ（検証用）
 *   POST /feed  {xml, keyword}     フィードの解析だけ（検証用）
 *   POST /route {start, goal, steps, shape, expandUrl}   ルート探索（Route）。類似曲は expandUrl（Node）に問い合わせる
 */
public final class Main {
    private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

    public static void main(String[] args) throws Exception {
        int port = args.length > 0 ? Integer.parseInt(args[0]) : 8788;
        HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), port), 0);
        server.createContext("/health", ex -> reply(ex, 200, Map.of("ok", true, "java", System.getProperty("java.version"))));
        server.createContext("/news", ex -> guarded(ex, Main::news));
        server.createContext("/tone", ex -> guarded(ex, Main::tone));
        server.createContext("/feed", ex -> guarded(ex, Main::feed));
        server.createContext("/route", ex -> guarded(ex, Main::route));
        server.setExecutor(Executors.newCachedThreadPool()); // 探索中（Node への問い合わせ待ち）も、他の要求を受けられるように
        server.start();
        System.out.println("mix-java ready on port " + port);
    }

    private interface Handler { Object handle(HttpExchange ex) throws Exception; }

    private static void guarded(HttpExchange ex, Handler h) throws IOException {
        try {
            reply(ex, 200, h.handle(ex));
        } catch (Exception e) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("error", String.valueOf(e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName()));
            reply(ex, 500, m);
        }
    }

    private static void reply(HttpExchange ex, int code, Object body) throws IOException {
        byte[] b = Json.write(body).getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        ex.sendResponseHeaders(code, b.length);
        ex.getResponseBody().write(b);
        ex.close();
    }

    private static Map<String, Object> body(HttpExchange ex) throws IOException {
        return Json.obj(Json.parse(new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)));
    }

    private static String query(HttpExchange ex, String name) {
        String q = ex.getRequestURI().getRawQuery();
        if (q == null) return null;
        for (String kv : q.split("&")) {
            int e = kv.indexOf('=');
            if (e > 0 && kv.substring(0, e).equals(name)) return URLDecoder.decode(kv.substring(e + 1), StandardCharsets.UTF_8);
        }
        return null;
    }

    private static Map<String, Object> newsItem(String title, String link, String date, String source, double tone) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("title", title);
        m.put("link", link);
        if (date != null) m.put("date", date);
        if (source != null) m.put("source", source);
        m.put("tone", tone);
        return m;
    }

    private static Object news(HttpExchange ex) throws Exception {
        String artist = query(ex, "artist");
        if (artist == null || artist.isBlank()) throw new IllegalArgumentException("artist が必要です");
        List<Object> items = new ArrayList<>();
        for (News.Item i : News.get(artist)) items.add(newsItem(i.title(), i.link(), i.date(), i.source(), i.tone()));
        return Map.of("items", items);
    }

    private static Object tone(HttpExchange ex) throws Exception {
        List<Object> titles = Json.arr(body(ex).get("titles"));
        double[] tones = new double[titles.size()];
        for (int i = 0; i < tones.length; i++) tones[i] = Sentiment.headlineTone(String.valueOf(titles.get(i)));
        double avg = Sentiment.averageTone(tones);
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("tones", tones);
        m.put("average", avg);
        m.put("label", Sentiment.toneLabel(avg));
        return m;
    }

    private static Object feed(HttpExchange ex) throws Exception {
        Map<String, Object> b = body(ex);
        List<Object> items = new ArrayList<>();
        for (News.Item i : News.fromXml(Json.str(b.get("xml"), ""), Json.str(b.get("keyword"), ""))) {
            items.add(newsItem(i.title(), i.link(), i.date(), i.source(), i.tone()));
        }
        return Map.of("items", items);
    }

    /** 類似曲の取得: Node のサーバに問い合わせる（Last.fm のキャッシュと API キーは Node 側にあるため） */
    private static Route.Expander expanderVia(String url) {
        return t -> {
            HttpRequest req = HttpRequest.newBuilder(URI.create(url))
                    .timeout(Duration.ofSeconds(90))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(Json.write(t.toJson()), StandardCharsets.UTF_8)).build();
            HttpResponse<String> res = HTTP.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (res.statusCode() / 100 != 2) throw new IllegalStateException("類似曲の取得に失敗（HTTP " + res.statusCode() + "）");
            List<Track> out = new ArrayList<>();
            for (Object o : Json.arr(Json.obj(Json.parse(res.body())).get("tracks"))) out.add(Track.fromJson(o));
            return out;
        };
    }

    private static Object route(HttpExchange ex) throws Exception {
        Map<String, Object> b = body(ex);
        Track start = Track.fromJson(b.get("start")), goal = Track.fromJson(b.get("goal"));
        int steps = (int) Json.num(b.get("steps"), 4);
        Route.Shape shape = Route.Shape.of(Json.str(b.get("shape"), "smooth"));
        Route.Expander expand = expanderVia(Json.str(b.get("expandUrl"), ""));
        Route.Result r = Route.plan(start, goal, steps, shape, expand, (int) Json.num(b.get("beam"), 0));

        Map<String, Object> m = new LinkedHashMap<>();
        m.put("engine", "java");
        if (r == null) { m.put("route", null); return m; }
        List<Object> ids = new ArrayList<>();
        for (Track t : r.tracks) ids.add(t.id);
        Map<String, Object> route = new LinkedHashMap<>();
        route.put("ids", ids);
        route.put("dists", r.dists);
        route.put("energy", r.energy);
        route.put("energyKnown", r.energyKnown);
        route.put("target", r.target);
        route.put("cost", r.cost);
        route.put("maxHop", r.maxHop);
        route.put("gapIndex", r.gapIndex);
        m.put("route", route);
        return m;
    }
}
