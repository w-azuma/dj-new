import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APP_VERSION, type Mode, type Mood, type StatusResponse } from "../shared/types";
import { loadEnv } from "./env";
import { buildRecommendationSets, searchSample, type Req } from "./pipeline";
import { MOOD_TAGS } from "./recommend";
import * as itunes from "./sources/itunes";
import * as spotify from "./sources/spotify";
import * as lastfm from "./sources/lastfm";
import * as youtube from "./sources/youtube";
import * as news from "./sources/news";
import * as gemini from "./sources/gemini";
import { buildRoute } from "./routeApi";
import { answerExpand, javaUp, startJava } from "./javaBridge";
import { library } from "./libraryApi";
import { dbAvailable, dbError, dbFile } from "./db";

// .env の読み込み。読めなかったときは、原因をターミナルと画面に出す
const envReport = loadEnv();
console.log(`[env] ${envReport.exists ? "読み込み" : "見つかりません"}: ${envReport.file}`);
console.log(`[env] GEMINI=${gemini.geminiEnabled() ? "OK" : "未設定（任意）"}`);
console.log(`[env] LASTFM=${lastfm.lastfmEnabled() ? "OK" : "未設定"}  YOUTUBE=${youtube.youtubeEnabled() ? "OK" : "未設定"}  SPOTIFY=${spotify.spotifyEnabled() ? "OK" : "未設定"}`);
if (envReport.hint) console.warn(`[env] ${envReport.hint}`);
console.log(dbAvailable() ? `[db] SQLite: ${dbFile}` : `[db] ${dbError}`);

const app = express();
app.disable("x-powered-by");
// 記録の取り込み（localStorage → SQLite）だけは大きいので、上限を分ける
const smallJson = express.json({ limit: "20kb" }), bigJson = express.json({ limit: "2mb" });
app.use((req, res, next) => (req.path === "/api/library/import" ? bigJson : smallJson)(req, res, next));
const PORT = Number(process.env.PORT) || 8787;

app.get("/api/status", (_req, res) => {
  const s: StatusResponse = {
    version: APP_VERSION,
    env: { exists: envReport.exists, missing: envReport.missing, hint: envReport.hint },
    spotify: spotify.spotifyEnabled(),
    lastfm: lastfm.lastfmEnabled(),
    youtube: youtube.youtubeEnabled(),
    gemini: gemini.geminiEnabled(),
    news: true,
    musicbrainz: true,
    java: javaUp(),
    storage: dbAvailable() ? "sqlite" : "local",
  };
  res.json(s);
});

/** 曲の検索。Spotify が使えなければサンプルデータから探す。 */
app.get("/api/search", async (req, res) => {
  const q = String(req.query.q ?? "").trim();
  if (!q) return res.json({ items: [], from: "none" });
  if (spotify.spotifyEnabled()) {
    try {
      return res.json({ items: await spotify.searchTracks(q), from: "spotify" });
    } catch (e) {
      console.warn("[spotify search]", (e as Error).message);
    }
  }
  try {
    const list = await itunes.searchItunes(q);
    if (list.length) {
      return res.json({
        items: list.map((t) => ({ title: t.title, artist: t.artist, image: t.image, previewUrl: t.previewUrl, itunesUrl: t.url })),
        from: "itunes",
      });
    }
  } catch (e) {
    console.warn("[itunes search]", (e as Error).message);
  }
  res.json({ items: searchSample(q), from: "sample" });
});

/** アーティストの最新ニュース（Google ニュースの RSS フィード） */
app.get("/api/news", async (req, res) => {
  const artist = String(req.query.artist ?? "").trim();
  if (!artist) return res.status(400).json({ error: "artist が必要です" });
  try {
    res.json({ items: await news.getNews(artist) });
  } catch (e) {
    console.warn("[news]", (e as Error).message);
    res.status(502).json({ error: "ニュースを取得できませんでした" });
  }
});

/** 推薦理由の、生成AI（Gemini）による文章化。キーがなければ 501 */
app.post("/api/explain", async (req, res) => {
  if (!gemini.geminiEnabled()) return res.status(501).json({ error: "GEMINI_API_KEY が未設定です" });
  const b = req.body as gemini.ExplainInput | undefined;
  if (!b?.seed?.title || !b?.next?.title || !Array.isArray(b.reasons)) return res.status(400).json({ error: "入力が足りません" });
  try {
    res.json({ text: await gemini.explain(b) });
  } catch (e) {
    console.warn("[gemini]", (e as Error).message);
    res.status(502).json({ error: `生成AIの呼び出しに失敗しました: ${(e as Error).message.slice(0, 160)}` });
  }
});

/** 動作確認用: ブラウザで http://localhost:5173/api/selftest を開くと、試聴音源まわりを調べて結果を返す */
app.get("/api/selftest", async (_req, res) => {
  const out: Record<string, unknown> = {
    version: APP_VERSION,
    keys: { lastfm: lastfm.lastfmEnabled(), youtube: youtube.youtubeEnabled(), spotify: spotify.spotifyEnabled(), gemini: gemini.geminiEnabled() },
  };
  try {
    const t0 = Date.now();
    const r = await itunes.findTrack("Daft Punk", "Get Lucky");
    out.itunesSearch = r ? { ok: true, title: r.title, hasPreview: !!r.previewUrl, previewUrl: r.previewUrl, ms: Date.now() - t0 } : { ok: false, reason: "曲が見つかりませんでした" };
    if (r?.previewUrl) {
      const u = new URL(r.previewUrl, "http://localhost").searchParams.get("u")!;
      const t1 = Date.now();
      const p = await itunes.fetchPreview(u);
      out.previewFetch = { ok: true, bytes: p.buf.length, contentType: p.type, ms: Date.now() - t1 };
    }
  } catch (e) {
    out.error = String((e as Error).message ?? e);
    out.hint = "iTunes に接続できていません。ネットワーク（学校・会社のフィルタ、プロキシ）を確認してください。";
  }
  res.json(out);
});

const MODES = ["similar", "mood", "discover"];
/** クエリから推薦方式を読む。suffix は比較のときの "A" / "B" */
function readReq(q: Record<string, unknown>, suffix = "", genre?: string): Req {
  const mode = (MODES.includes(String(q["mode" + suffix])) ? q["mode" + suffix] : "similar") as Mode;
  const moodRaw = String(q["mood" + suffix] ?? "");
  const mood = (moodRaw in MOOD_TAGS ? moodRaw : undefined) as Mood | undefined;
  return { mode, mood: mode === "mood" ? mood : undefined, genre };
}

/** 次の曲の推薦 */
app.get("/api/recommend", async (req, res) => {
  const artist = String(req.query.artist ?? "").trim();
  const title = String(req.query.title ?? "").trim();
  if (!artist || !title) return res.status(400).json({ error: "artist と title が必要です" });
  const genre = String(req.query.genre ?? "").trim() || undefined;
  try {
    const [set] = await buildRecommendationSets(artist, title, [readReq(req.query, "", genre)]);
    res.json(set);
  } catch (e) {
    console.error("[recommend]", e);
    res.status(502).json({ error: (e as Error).message });
  }
});

/** ルートDJ: 出発の曲からゴールの曲まで、少しずつ変わる曲の道 */
app.get("/api/route", async (req, res) => {
  const q = (k: string) => String(req.query[k] ?? "").trim();
  if (!q("aArtist") || !q("aTitle") || !q("bArtist") || !q("bTitle")) return res.status(400).json({ error: "出発とゴールの曲（aArtist, aTitle, bArtist, bTitle）が必要です" });
  try {
    res.json(await buildRoute({ artist: q("aArtist"), title: q("aTitle") }, { artist: q("bArtist"), title: q("bTitle") }, Number(q("steps")) || 4, q("shape")));
  } catch (e) {
    console.error("[route]", e);
    res.status(502).json({ error: (e as Error).message });
  }
});

/** 2つの推薦方式（A・B）を、同じ集めたデータで計算して並べる */
app.get("/api/compare", async (req, res) => {
  const artist = String(req.query.artist ?? "").trim();
  const title = String(req.query.title ?? "").trim();
  if (!artist || !title) return res.status(400).json({ error: "artist と title が必要です" });
  const genre = String(req.query.genre ?? "").trim() || undefined;
  try {
    const [a, b] = await buildRecommendationSets(artist, title, [readReq(req.query, "A", genre), readReq(req.query, "B", genre)]);
    res.json({ seed: a.seed, a, b });
  } catch (e) {
    console.error("[compare]", e);
    res.status(502).json({ error: (e as Error).message });
  }
});

/** 30秒の試聴音源の中継（Apple の配信サーバーだけ）。同じオリジンにすることで、音の加工・解析ができる */
app.get("/api/preview", async (req, res) => {
  const u = String(req.query.u ?? "");
  if (!itunes.isAllowedPreviewUrl(u)) return res.status(400).json({ error: "このURLは中継できません" });
  try {
    const { buf, type } = await itunes.fetchPreview(u);
    res.set({ "Content-Type": type, "Cache-Control": "public, max-age=86400" }).send(buf);
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

// Java から呼ばれる: 「この曲の類似曲は？」（ルート探索。手元の Java だけが、起動のたびに作る合言葉つきで呼べる）
app.post("/api/_expand", async (req, res) => {
  const ip = req.socket.remoteAddress ?? "";
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(ip)) return res.status(403).json({ error: "forbidden" });
  try {
    const tracks = await answerExpand(String(req.query.k ?? ""), req.body);
    if (!tracks) return res.status(404).json({ error: "unknown session" });
    res.json({ tracks });
  } catch (e) { res.status(502).json({ error: (e as Error).message }); }
});

// お気に入り・履歴・評価・セットリスト（SQLite）
app.use("/api", library);

// 存在しない API は、画面の HTML ではなく JSON の 404 を返す（画面側でエラーとして扱えるように）
app.use("/api", (_req, res) => res.status(404).json({ error: "この API はありません" }));

// 本番用: ビルド済みの画面を配信する（npm run build の後）。API より後に置く
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
const hasDist = fs.existsSync(path.join(dist, "index.html"));
if (hasDist) {
  app.use(express.static(dist, { index: false, maxAge: "1h" }));
  app.get("*", (_req, res) => res.set("Cache-Control", "no-cache").sendFile(path.join(dist, "index.html")));
}

app.listen(PORT, () => {
  console.log(`server: http://localhost:${PORT}`);
  console.log(hasDist
    ? `[app] ブラウザで http://localhost:${PORT} を開いてください（ビルド済みの画面を配信しています）`
    : "[app] 画面は npm run dev のとき http://localhost:5173 で開きます（本番として使うときは npm run app）");
  // Java（ニュースの感情分析・ルート探索）。使えなければ、TypeScript 版のまま動く
  startJava().catch((e) => console.warn("[java]", (e as Error).message));
});
