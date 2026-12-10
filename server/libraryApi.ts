// 使う人の記録（お気に入り・履歴・評価・セットリストなど）の API。保存は server/db.ts（SQLite）。
//
//   GET    /api/library                 記録をまとめて読む（画面を開いたとき）
//   GET    /api/library/stats           SQL で集計したまとめ
//   POST   /api/library/import          ブラウザ内（localStorage）の記録を取り込む（最初の1回）
//   POST   /api/favorites               お気に入りに登録        DELETE /api/favorites/:key   外す
//   POST   /api/history                 履歴に足す              DELETE /api/history          全部消す
//   POST   /api/setlist                 セットリストに足す      DELETE /api/setlist          全部消す
//   PUT    /api/ratings                 評価する                DELETE /api/ratings?key=&seed=  取り消す
//   PUT    /api/features                曲の BPM・キーの解析結果を保存
//   PUT    /api/countries               曲の出身国をまとめて保存
//
// SQLite が使えないとき（古い Node.js）は、どれも 503 を返す。画面はそれを見て、ブラウザ内の保存に切り替える。

import express, { type Request, type Response } from "express";
import * as db from "./db";

export const library = express.Router();

/** 503 / 400 / 500 を、まとめて返す */
const handle = (fn: (req: Request) => unknown) => (req: Request, res: Response) => {
  if (!db.dbAvailable()) return res.status(503).json({ error: db.dbError, storage: "local" });
  try {
    const out = fn(req);
    res.json(out ?? { ok: true });
  } catch (e) {
    if (e instanceof db.BadInput) return res.status(400).json({ error: e.message });
    console.error("[db]", e);
    res.status(500).json({ error: "記録を保存できませんでした" });
  }
};

library.get("/library", handle(() => db.getLibrary()));
library.get("/library/stats", handle(() => db.getStats()));
library.post("/library/import", handle((req) => ({ imported: db.importLibrary(req.body ?? {}) })));

library.post("/favorites", handle((req) => db.addFavorite(req.body ?? {})));
library.delete("/favorites/:key", handle((req) => db.removeFavorite(String(req.params.key))));

library.post("/history", handle((req) => db.addHistory(req.body ?? {})));
library.delete("/history", handle(() => db.clearHistory()));

library.post("/setlist", handle((req) => db.addSetEntry(req.body ?? {})));
library.delete("/setlist", handle(() => db.clearSetlist()));

library.put("/ratings", handle((req) => db.setRating(req.body ?? {})));
library.delete("/ratings", handle((req) => db.removeRating(String(req.query.key ?? ""), String(req.query.seed ?? ""))));

library.put("/features", handle((req) => db.setFeature(req.body?.track ?? {}, req.body?.feature ?? {})));
library.put("/countries", handle((req) => db.setCountries(Array.isArray(req.body?.items) ? req.body.items : [])));
