// ルートDJ の入出力部分の検証。外部サービス（Last.fm・MusicBrainz・iTunes）を、合成した世界で置き換えた
// 偽の応答（fetch の差し替え）で、探索 → 国・試聴音源の付与 → 応答の形、までを通して確かめる。
// 実行: npx tsx server/routeApi.test.ts
import os from "node:os";
import path from "node:path";
process.env.CACHE_FILE = path.join(os.tmpdir(), `routeapi-test-${process.pid}.json`); // 本物のキャッシュを汚さない
process.env.LASTFM_API_KEY = "test";
process.env.MB_CONTACT = "test@example.com";

process.env.JAVA_PORT = "8792";
process.env.PORT = "8798";
const { buildRoute } = await import("./routeApi");
const { startJava, stopJava, answerExpand } = await import("./javaBridge");
const http = await import("node:http");

let fail = 0;
const ok = (c: boolean, m: string) => { if (!c) { fail++; console.error("NG", m); } else console.log("OK", m); };

function rng(seed: number) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const r = rng(7);
const W = Array.from({ length: 150 }, (_, i) => ({ artist: `Artist${i}`, title: `Song${i}`, p: r() * 10, e: r() }));
const idx = (name: string) => Number(name.replace(/\D/g, ""));
const tagsOf = (t: { p: number; e: number }) => {
  const tags: { name: string; count: number }[] = [{ name: "energetic", count: Math.round(t.e * 100) }, { name: "chill", count: Math.round((1 - t.e) * 100) }];
  for (let k = 0; k <= 10; k++) { const w = Math.exp(-((t.p - k) ** 2) / 2); if (w > 0.05) tags.push({ name: `g${k}`, count: Math.round(w * 250) }); }
  return tags;
};
// 出発・ゴール
const S = [...W].sort((a, b) => Math.abs(a.p - 0.3) - Math.abs(b.p - 0.3))[0];
const G = [...W].sort((a, b) => Math.abs(a.p - 2.9) - Math.abs(b.p - 2.9))[0];

const realFetch = globalThis.fetch; // 手元の Java との通信（127.0.0.1）だけは、本物の fetch を使う
const calls: Record<string, number> = {};
const jsonRes = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "Content-Type": "application/json" } });
globalThis.fetch = (async (input: any, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  const host = url.host;
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  calls[host] = (calls[host] ?? 0) + 1;
  if (host === "ws.audioscrobbler.com") {
    const m = url.searchParams.get("method")!;
    const artist = url.searchParams.get("artist") ?? "", track = url.searchParams.get("track") ?? "";
    const me = W[idx(track || artist)];
    if (!me) return jsonRes({ error: 6, message: "not found" });
    if (m === "track.getsimilar") {
      const near = W.filter((x) => x !== me).sort((a, b) => Math.abs(a.p - me.p) - Math.abs(b.p - me.p)).slice(0, 14);
      return jsonRes({ similartracks: { track: near.map((x, i) => ({ name: x.title, artist: { name: x.artist }, match: String(1 - i * 0.05) })) } });
    }
    if (m === "track.gettoptags" || m === "artist.gettoptags") return jsonRes({ toptags: { tag: tagsOf(me) } });
  }
  if (host === "musicbrainz.org") return jsonRes({ artists: [{ country: "JP", genres: [{ name: "pop", count: 3 }], "life-span": { begin: "2010-01-01" } }] });
  if (host === "itunes.apple.com") {
    const term = url.searchParams.get("term") ?? "";
    return jsonRes({ results: [{ trackName: `Song${idx(term.split(" ")[1] ?? term)}`, artistName: `Artist${idx(term.split(" ")[0] ?? term)}`, previewUrl: "https://audio-ssl.itunes.apple.com/x.m4a", artworkUrl100: "https://is1.mzstatic.com/100x100bb.jpg", trackViewUrl: "https://music.apple.com/x" }] });
  }
  return new Response("not found", { status: 404 });
}) as typeof fetch;

const res = await buildRoute({ artist: S.artist, title: S.title }, { artist: G.artist, title: G.title }, 4, "peak");
console.log("  経路:", res.tracks.map((t) => t.title).join(" → "), "\n  外部呼び出し:", JSON.stringify(calls));
ok(res.tracks.length === 6 && res.tracks[0].title === S.title && res.tracks[5].title === G.title, "出発→途中4曲→ゴールの6曲の道が返る");
ok(res.dists.length === 5 && res.energy.length === 6 && res.target.length === 6, "距離は5個、エネルギーと目標曲線は6個");
ok(new Set(res.tracks.map((t) => t.id)).size === 6, "同じ曲を2回通らない");
ok(res.tracks.every((t) => t.country === "JP" && t.genres.includes("pop")), "全曲に、MusicBrainz の国・ジャンルが付く");
ok(res.tracks.every((t) => !!t.previewUrl && !!t.image), "全曲に、iTunes の試聴音源とジャケットが付く");
ok(res.shape === "peak" && res.steps === 4, "形と歩数が、そのまま返る");
ok(res.engine === "ts", "Java を起動していないときは、TypeScript 版で探索する");
const mid = res.energy.slice(1, -1), ends = (res.energy[0] + res.energy[5]) / 2;
ok(Math.max(...mid) > ends + 0.05, "「山場あり」: 途中のエネルギーが、両端より高い");

// 2回目は、キャッシュで、外部への呼び出しが増えない
const before = (calls["ws.audioscrobbler.com"] ?? 0) + (calls["musicbrainz.org"] ?? 0) + (calls["itunes.apple.com"] ?? 0);
const again = await buildRoute({ artist: S.artist, title: S.title }, { artist: G.artist, title: G.title }, 4, "peak");
const after = (calls["ws.audioscrobbler.com"] ?? 0) + (calls["musicbrainz.org"] ?? 0) + (calls["itunes.apple.com"] ?? 0);
ok(JSON.stringify(again.tracks.map((t) => t.id)) === JSON.stringify(res.tracks.map((t) => t.id)), "同じ条件なら、同じ道になる");
ok(after - before <= 6, `2回目は、ほとんどキャッシュで済む（追加の呼び出し ${after - before} 回）`);

// Java を起動して、同じ呼び出しを通す（Java が探索し、類似曲は Node に問い合わせる）。TypeScript 版と同じ道になる
const expandServer = http.createServer((req, rsp) => {
  let b = ""; req.on("data", (d) => (b += d));
  req.on("end", async () => {
    try {
      const tracks = await answerExpand(new URL(req.url!, "http://x").searchParams.get("k") ?? "", JSON.parse(b));
      rsp.statusCode = tracks ? 200 : 404; rsp.end(JSON.stringify({ tracks }));
    } catch (e) { rsp.statusCode = 502; rsp.end(JSON.stringify({ error: (e as Error).message })); }
  });
});
await new Promise<void>((r) => expandServer.listen(8798, "127.0.0.1", r));
if (await startJava()) {
  const j = await buildRoute({ artist: S.artist, title: S.title }, { artist: G.artist, title: G.title }, 4, "peak");
  ok(j.engine === "java", "Java を起動すると、Java で探索する");
  ok(JSON.stringify(j.tracks.map((t) => t.id)) === JSON.stringify(res.tracks.map((t) => t.id)), "Java 版と TypeScript 版で、同じ道になる");
  ok(j.tracks.every((t) => t.country === "JP" && !!t.previewUrl) && j.dists.every((d, i) => Math.abs(d - res.dists[i]) < 1e-9), "国・試聴音源の付与と、距離も同じ");
  stopJava();
  const t = await buildRoute({ artist: S.artist, title: S.title }, { artist: G.artist, title: G.title }, 4, "peak");
  ok(t.engine === "ts" && JSON.stringify(t.tracks.map((x) => x.id)) === JSON.stringify(res.tracks.map((x) => x.id)), "Java が止まったら、TypeScript 版に切り替わる");
} else console.log("SKIP Java が使えないため、Java 版の検証を飛ばします");
expandServer.close();

// 入力の検査
let msg = ""; try { await buildRoute({ artist: S.artist, title: S.title }, { artist: S.artist, title: S.title }, 4, "smooth"); } catch (e) { msg = (e as Error).message; }
ok(/同じ/.test(msg), "出発とゴールが同じなら、エラーにする");
const odd = await buildRoute({ artist: S.artist, title: S.title }, { artist: G.artist, title: G.title }, 99, "unknown");
ok(odd.steps === 6 && odd.shape === "smooth", "歩数は 1〜6 に丸め、知らない形は「なめらか」にする");
delete process.env.LASTFM_API_KEY;
msg = ""; try { await buildRoute({ artist: "a", title: "b" }, { artist: "c", title: "d" }, 3, "smooth"); } catch (e) { msg = (e as Error).message; }
ok(/Last\.fm/.test(msg), "Last.fm のキーがなければ、分かるエラーにする");
process.exit(fail ? 1 : 0);
