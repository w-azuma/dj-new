// 記録の保存（server/db.ts、SQLite）の検証。一時フォルダに作った mix.db を使い、本物の記録は汚さない。
// 実行: npx tsx server/library.test.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mixdb-"));
process.env.MIX_DB = path.join(dir, "test.db");
const db = await import("./db");

let fail = 0;
const ok = (c: boolean, m: string) => { if (!c) { fail++; console.error("NG", m); } else console.log("OK", m); };

if (!db.dbAvailable()) {
  console.log("SKIP SQLite を使えないため、テストを省略します:", db.dbError);
  process.exit(0);
}

const A = { title: "Get Lucky", artist: "Daft Punk", image: "https://example.com/a.jpg" };
const B = { title: "One More Time", artist: "Daft Punk" };
const C = { title: "Plastic Love", artist: "竹内まりや" };

// お気に入り
db.addFavorite(A); db.addFavorite(A);
ok(db.getLibrary().favorites.length === 1, "同じ曲を2回お気に入りにしても、1件");
ok(db.getLibrary().favorites[0].image === A.image, "ジャケットの URL も残る");
db.removeFavorite("daft punk::get lucky");
ok(db.getLibrary().favorites.length === 0, "お気に入りを外せる（キーは小文字でよい）");

// 履歴: 同じ曲は1行、新しい順、50曲まで
db.addHistory({ ...A, via: "検索", at: 1000 });
db.addHistory({ ...B, via: "つなぐ", at: 2000 });
db.addHistory({ ...A, via: "つなぐ", at: 3000 });
let h = db.getLibrary().history;
ok(h.length === 2 && h[0].title === "Get Lucky" && h[0].via === "つなぐ", "同じ曲を選び直すと、1行のまま先頭に来る");
for (let i = 0; i < 60; i++) db.addHistory({ title: `曲${i}`, artist: "テスト", at: 10000 + i });
h = db.getLibrary().history;
ok(h.length === 50 && h[0].title === "曲59", "履歴は新しい順に50曲まで");
db.clearHistory();
ok(db.getLibrary().history.length === 0, "履歴を消せる");

// 評価: 「起点の曲 × 推薦された曲」で1件、上書き・取り消し
db.setRating({ ...B, seedTitle: A.title, seedArtist: A.artist, mode: "似た曲", rating: 1, parts: { M: 0.8, G: 0.5, V: 0.4, P: 0.9 } });
db.setRating({ ...B, seedTitle: A.title, seedArtist: A.artist, mode: "似た曲", rating: -1 });
db.setRating({ ...C, seedTitle: A.title, seedArtist: A.artist, mode: "新しい出会い", rating: 1, parts: { M: 0.2, G: 0.1, V: 0.6, P: 0.3 } });
let r = db.getLibrary().ratings;
ok(r.length === 2, "同じ組の評価は上書き（2件のまま）");
ok(r.find((x) => x.title === "One More Time")?.rating === -1, "あとの評価が残る");
ok(r.find((x) => x.title === "Plastic Love")?.parts?.V === 0.6, "スコアの成分も読み戻せる");
ok(r.every((x) => x.seedTitle === "Get Lucky" && x.seedArtist === "Daft Punk"), "起点の曲名が、もとの大文字・小文字で戻る");
db.removeRating("daft punk::one more time", "daft punk::get lucky");
ok(db.getLibrary().ratings.length === 1, "評価を取り消せる");

// セットリスト: 同じ曲が何度出てもよい、順番を保つ
db.addSetEntry({ ...A, via: "検索" });
db.addSetEntry({ ...B, via: "つなぐ", score: 72, mode: "似た曲", reason: "共通タグ: dance" });
db.addSetEntry({ ...A, via: "つなぐ" });
db.addSetEntry({ ...A, via: "つなぐ" });
const s = db.getLibrary().setlist;
ok(s.map((x) => x.title).join(",") === "Get Lucky,One More Time,Get Lucky", "セットリストは、つないだ順（直前と同じ曲は重ねない）");
ok(s[1].score === 72 && s[1].reason === "共通タグ: dance", "推薦スコアと理由も残る");

// 解析結果と出身国
db.setFeature(A, { bpm: 116, bpmConf: 0.8, beatOffset: 0.12, tonic: 9, minor: true, keyConf: 0.6, camelot: "8A", keyName: "Bm" });
db.setCountries([{ ...A, country: "fr" }, { ...C, country: "JP" }, { ...B, country: "フランス" }]);
const lib = db.getLibrary();
ok(lib.feats["daft punk::get lucky"]?.bpm === 116 && lib.feats["daft punk::get lucky"]?.minor === true, "BPM・キーを読み戻せる");
ok(lib.countries["daft punk::get lucky"] === "FR" && lib.countries["竹内まりや::plastic love"] === "JP", "出身国は大文字の2文字で残る");
ok(!lib.countries["daft punk::one more time"], "国コードでない値は保存しない");

// 不正な入力
let threw = false;
try { db.addFavorite({ title: "", artist: "x" }); } catch (e) { threw = e instanceof db.BadInput; }
ok(threw, "曲名が空なら、入力エラーにする");
threw = false;
try { db.setRating({ ...A, seedTitle: "x", seedArtist: "y", mode: "似た曲", rating: 5 }); } catch (e) { threw = e instanceof db.BadInput; }
ok(threw, "評価が 1 / -1 以外なら、入力エラーにする");
db.addFavorite({ ...C, image: "javascript:alert(1)" });
ok(!db.getLibrary().favorites.find((f) => f.title === "Plastic Love")?.image, "http(s) 以外の URL は保存しない");

// 集計
const st = db.getStats();
ok(st.byMode.length === 1 && st.byMode[0].mode === "新しい出会い" && st.byMode[0].good === 1, "推薦方式ごとに、評価の数と「合う」の数を集計できる");
ok(st.totals.setlist === 3 && st.totals.features === 1, "件数のまとめ");

// localStorage からの取り込み（すでにある記録は消さず、足りないものだけ足す）
const n = db.importLibrary({
  favorites: [{ ...B, at: 5 }, { title: "", artist: "壊れたデータ", at: 1 }],
  history: [{ ...C, via: "検索", at: 7 }],
  ratings: [{ ...A, at: 9, seedTitle: C.title, seedArtist: C.artist, mode: "雰囲気を変える", rating: 1 }],
  setlist: [{ ...C, via: "検索", at: 1 }],
  feats: { "竹内まりや::plastic love": { bpm: 102, bpmConf: 0.7, tonic: 4, minor: false, keyConf: 0.5, camelot: "12B", keyName: "E" } },
  countries: { "daft punk::one more time": "FR" },
});
const after = db.getLibrary();
ok(n.favorites === 1 && after.favorites.length === 2, "取り込み: 壊れたデータは飛ばして、お気に入りを足す");
ok(after.setlist.length === 3, "取り込み: セットリストが空でなければ、上書きしない");
ok(after.feats["竹内まりや::plastic love"]?.bpm === 102, "取り込み: 解析結果を足す");
ok(after.countries["daft punk::one more time"] === "FR", "取り込み: 出身国を足す");
ok(after.favorites.find((f) => f.artist === "Daft Punk")?.title === "One More Time", "取り込み: 曲名の大文字・小文字が崩れない");

try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows では、開いたままのファイルを消せないことがある */ }
console.log(fail ? `\n${fail} 件 NG` : "\nすべて OK");
process.exit(fail ? 1 : 0);
