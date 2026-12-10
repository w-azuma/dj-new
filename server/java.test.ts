// Java 版と TypeScript 版が、同じ答えを出すかの検証（java/src/mix の Sentiment・Feed・News・Route）。
// 同じ入力（見出し・フィード・合成した曲の世界）を、両方に通して、結果を比べる。
// ニュースの取得は、偽のフィードを返す手元のサーバに向けて確かめる（外部には出ない）。
// 実行: npx tsx server/java.test.ts   （JDK が必要。なければ、検証を飛ばす）
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { TrackFeature } from "../shared/types";

process.env.JAVA_PORT = "8791";
process.env.PORT = "8797";
let fail = 0;
const ok = (c: boolean, m: string) => { if (!c) { fail++; console.error("NG", m); } else console.log("OK", m); };

const { startJava, stopJava, javaTone, javaFeed, javaNews, javaRoute, answerExpand } = await import("./javaBridge");
const { headlineTone, averageTone, toneLabel } = await import("../shared/sentiment");
const { filterAndSort, parseFeed } = await import("./feed");
const { planRoute } = await import("./route");

// ---- 偽のニュースフィードの配信（Java の News.java が取りに来る）----
const RSS = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>x</title>
<item><title>YOASOBI、新曲が1位 &amp; 初登場</title><link>https://ex.com/a?x=1&amp;y=2</link><pubDate>Tue, 27 Oct 2026 05:00:00 GMT</pubDate><source url="https://s.com">音楽ナタリー</source></item>
<item><title><![CDATA[YOASOBI 活動休止を発表]]></title><link>https://ex.com/b</link><pubDate>Mon, 26 Oct 2026 23:30:00 +0900</pubDate></item>
<item><title>Daft Punk break up after 28 years</title><link>https://ex.com/c</link></item>
<item><title>別のバンドの話題</title><link>https://ex.com/d</link><pubDate>Tue, 27 Oct 2026 09:00:00 GMT</pubDate></item>
<item><title>yoasobi deadline white 11位</title><link>https://ex.com/e</link><pubDate>Sun, 25 Oct 2026 01:02:03 GMT</pubDate></item>
<item><title>YOASOBI &lt;b&gt;ライブ&lt;/b&gt; 開催&nbsp;決定</title><link>https://ex.com/f</link><dc:date>2026-10-24T10:00:00+09:00</dc:date></item>
</channel></rss>`;
const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Aimer wins award</title><link rel="self" href="https://a.com/self"/><link rel="alternate" href="https://a.com/alt"/><updated>2026-10-20T00:00:00Z</updated></entry><entry><title>Aimer 新曲 発売</title><link href="https://a.com/2"/><published>2026-10-21T12:00:00+09:00</published></entry></feed>`;
const RDF = `<?xml version="1.0"?><rdf:RDF xmlns="http://purl.org/rss/1.0/" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"><item rdf:about="x"><title>Ado 大ヒット</title><link>https://r.com/1</link><dc:date>2026-10-10T08:00:00Z</dc:date></item><item rdf:about="y"><title>Ado 逮捕</title><link>https://r.com/2</link><dc:date>2026-10-11T08:00:00Z</dc:date></item></rdf:RDF>`;

let hits = 0, lastUa = "";
const feedServer = http.createServer((req, res) => {
  hits++; lastUa = String(req.headers["user-agent"] ?? "");
  res.setHeader("Content-Type", "application/rss+xml; charset=utf-8");
  res.end(RSS);
});
await new Promise<void>((r) => feedServer.listen(0, "127.0.0.1", r));
process.env.MIX_NEWS_BASE = `http://127.0.0.1:${(feedServer.address() as AddressInfo).port}/rss/search`;

// ---- Java の探索が呼び戻す、Node 側の窓口（本物は server/index.ts の /api/_expand）----
const expandServer = http.createServer((req, res) => {
  let b = ""; req.on("data", (d) => (b += d));
  req.on("end", async () => {
    const k = new URL(req.url!, "http://x").searchParams.get("k") ?? "";
    try {
      const tracks = await answerExpand(k, JSON.parse(b));
      res.statusCode = tracks ? 200 : 404; res.end(JSON.stringify({ tracks }));
    } catch (e) { res.statusCode = 502; res.end(JSON.stringify({ error: (e as Error).message })); }
  });
});
await new Promise<void>((r) => expandServer.listen(8797, "127.0.0.1", r));

const up = await startJava();
if (!up) { console.log("SKIP Java が使えないため、Java 版の検証を飛ばします"); feedServer.close(); expandServer.close(); process.exit(0); }

try {
  // 1. 感情分析
  const titles = [
    "YOASOBI、新曲が1位 初登場", "BUMP OF CHICKEN ベース直井が当面活動休止…不倫報道受け", "Daft Punk announces breakup / split",
    "Grammy-winning duo Daft Punk break up after 28 years", "deadline for the white album", "11位に入った", "1位を獲得", "Taylor Swift wins award, sold out tour",
    "Artist cancels tour amid scandal and lawsuit", "コンサート延期、体調不良のため", "Fans love the new album, a big success and a comeback", "", "ただの天気の話",
    "Postponed again: backlash and controversy", "HIT the road", "Breakup", "DEAD or alive", "受賞・優勝・快挙・大ヒット・絶賛・感動", "逮捕 死去 訃報 炎上 不祥事",
  ];
  const jt = await javaTone(titles);
  ok(titles.every((t, i) => Math.abs(jt.tones[i] - headlineTone(t)) < 1e-12), `感情分析: ${titles.length}本の見出しで、Java と TypeScript の極性が一致`);
  ok(Math.abs(jt.average - averageTone(titles.map(headlineTone))) < 1e-12 && jt.label === toneLabel(averageTone(titles.map(headlineTone))), "平均とラベルが一致");
  const empty = await javaTone([]);
  ok(empty.average === 0 && empty.label === "ふつう", "見出しが0件なら、平均 0・ふつう");

  // 2. フィードの解析（RSS 2.0 / Atom / RSS 1.0）
  const norm = (a: { title: string; link: string; date?: string | null; source?: string | null; tone?: number }[]) =>
    a.map((i) => ({ title: i.title, link: i.link, date: i.date ?? null, source: i.source ?? null, tone: i.tone ?? 0 }));
  const tsItems = (xml: string, kw: string) => filterAndSort(parseFeed(xml), kw, 5).map((i) => ({ ...i, tone: headlineTone(i.title) }));
  for (const [name, xml, kw] of [["RSS 2.0", RSS, "yoasobi"], ["RSS 2.0（絞り込みなし）", RSS, ""], ["Atom", ATOM, "aimer"], ["RSS 1.0（dc:date）", RDF, "ado"]] as const) {
    const j = await javaFeed(xml, kw), t = tsItems(xml, kw);
    ok(JSON.stringify(norm(j.items)) === JSON.stringify(norm(t)) && t.length > 0, `フィード ${name}: ${t.length}件が、題・リンク・日付・配信元・極性まで一致`);
  }
  const j1 = await javaFeed(RSS, "yoasobi");
  ok(j1.items[0].title.includes("新曲が1位 & 初登場") && j1.items.some((i) => i.title.startsWith("YOASOBI 活動休止")), "文字参照（&amp;）と CDATA を戻している");
  ok(j1.items.every((i, k, a) => k === 0 || (a[k - 1].date ?? "") >= (i.date ?? "")), "新しい順に並ぶ");
  ok(!j1.items.some((i) => i.title.includes("<b>")) && j1.items.some((i) => i.title.includes("ライブ 開催")), "本文中のタグを取り除く");
  let bad = false;
  try { await javaFeed("<rss><channel><item>", "x"); } catch { bad = true; }
  ok(bad, "壊れたXMLは、エラーにする（呼び出し側が TypeScript 版に切り替える）");

  // 3. ニュースの取得（偽のサーバから）。1時間キャッシュ・識別できる User-Agent
  const n1 = await javaNews("YOASOBI");
  ok(JSON.stringify(norm(n1)) === JSON.stringify(norm(tsItems(RSS, "YOASOBI"))), "ニュースの取得 → 解析 → 極性が、TypeScript 版と一致");
  const before = hits;
  await javaNews("yoasobi");
  ok(hits === before && hits === 1, "同じアーティストは、キャッシュから返す（サーバへの要求は1回だけ）");
  ok(lastUa.startsWith("MixDiscovery/1.0 (university course project;"), "識別できる User-Agent を付ける");

  // 4. ルート探索: 合成した世界で、Java の道と TypeScript の道が同じか
  function rng(seed: number) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
  type T = TrackFeature & { p: number };
  const world = (seed: number, n = 120): T[] => {
    const r = rng(seed);
    return Array.from({ length: n }, (_, i) => {
      const p = r() * 10, e = r();
      const tags: Record<string, number> = { energetic: e, chill: 1 - e };
      for (let k = 0; k <= 10; k++) { const w = Math.exp(-((p - k) ** 2) / 2); if (w > 0.05) tags[`g${k}`] = w * 2.5; }
      return { id: `t${i}`, title: `T${i}`, artist: `A${i}`, tags, genres: [], source: ["sample"], p } as T;
    });
  };
  let same = 0, total = 0, costOk = 0, jexp = 0;
  for (let seed = 1; seed <= 20; seed++) {
    for (const [shape, steps] of [["smooth", 4], ["peak", 5], ["valley", 3], ["wave", 6], ["smooth", 2], ["peak", 1]] as const) {
      const w = world(seed), byId = new Map(w.map((t) => [t.id, t]));
      const near = (p: number) => [...w].sort((a, b) => Math.abs(a.p - p) - Math.abs(b.p - p))[0];
      const start = near(0.2), goal = near(2.8);
      const expand = async (t: TrackFeature) => { jexp++; const p = byId.get(t.id)!.p; return w.filter((x) => x.id !== t.id).sort((a, b) => Math.abs(a.p - p) - Math.abs(b.p - p)).slice(0, 10); };
      const ts = await planRoute({ start, goal, steps, shape, expand: async (t) => { const p = byId.get(t.id)!.p; return w.filter((x) => x.id !== t.id).sort((a, b) => Math.abs(a.p - p) - Math.abs(b.p - p)).slice(0, 10); } });
      const j = await javaRoute(start, goal, steps, shape, expand);
      total++;
      if (ts && j && JSON.stringify(ts.tracks.map((t) => t.id)) === JSON.stringify(j.tracks.map((t) => t.id))) same++;
      if (ts && j && Math.abs(ts.cost - j.route.cost) < 1e-9 && ts.dists.every((d, i) => Math.abs(d - j.route.dists[i]) < 1e-9)
        && ts.energy.every((e, i) => Math.abs(e - j.route.energy[i]) < 1e-9) && ts.target.every((e, i) => Math.abs(e - j.route.target[i]) < 1e-9)
        && ts.gapIndex === j.route.gapIndex && JSON.stringify(ts.energyKnown) === JSON.stringify(j.route.energyKnown)) costOk++;
    }
  }
  ok(same === total, `ルート探索: 120通り（20の世界 × 形4種 × 歩数1〜6）で、Java と TypeScript の道（曲の並び）が一致（${same}/${total}）`);
  ok(costOk === total, `費用・距離・推定エネルギー・目標曲線・最大の一歩の位置まで、1e-9 以内で一致（${costOk}/${total}）`);
  ok(jexp > total * 3, `Java が、類似曲を Node に問い合わせて探索している（${jexp}回の問い合わせ）`);

  // 5. 道がない・通信できない
  const w = world(1), a = w[0], b = w[1];
  const none = await javaRoute(a, b, 4, "smooth", async () => []);
  ok(none === null, "類似曲が取れないときは、null（道なし）");
  let threw = false;
  try { await javaRoute(a, b, 4, "smooth", async () => { throw new Error("boom"); }); } catch { threw = true; }
  ok(threw, "類似曲の取得に失敗したら、エラーにする（呼び出し側が TypeScript 版に切り替える）");
} finally {
  stopJava(); feedServer.close(); expandServer.close();
}
if (fail) { console.error(`${fail} 件 NG`); process.exit(1); }
process.exit(0);
