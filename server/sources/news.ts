// ニュースのフィード（RSS）: Google ニュースの検索結果フィードから、アーティストの最新記事を取る。
// RSS/Atom フィードからニュースを取る資源。サーバの負荷に配慮して取得する。
// 配慮: 1時間キャッシュ（同じ検索を何度もしない）、識別できる User-Agent、取得は1アーティスト1回、件数は5件まで。

import { cached } from "../cache";
import { type FeedItem, filterAndSort, parseFeed } from "../feed";
import { headlineTone } from "../../shared/sentiment";
import { javaNews, javaUp } from "../javaBridge";

export const newsEnabled = () => true;

export type NewsItem = FeedItem & { tone: number };

export function getNews(artist: string): Promise<NewsItem[]> {
  return cached(`news:${artist}`.toLowerCase(), async () => {
    // Java が使えるときは、Java（java/src/mix/News.java）で取得・解析・感情分析する。失敗したら、下の TypeScript 版に切り替える
    if (javaUp()) {
      try { return await javaNews(artist); } catch (e) { console.warn(`[java] ニュースの取得に失敗したので、TypeScript 版に切り替えます: ${(e as Error).message}`); }
    }
    const qs = new URLSearchParams({ q: artist, hl: "ja", gl: "JP", ceid: "JP:ja" });
    const res = await fetch(`https://news.google.com/rss/search?${qs}`, {
      headers: { "User-Agent": `MixDiscovery/1.0 (university course project; ${process.env.MB_CONTACT || "no-contact"})` },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} news`);
    // 絞り込み（タイトルにアーティスト名を含む）と、新しい順の並べ替え
    return filterAndSort(parseFeed(await res.text()), artist, 5).map((i) => ({ ...i, tone: headlineTone(i.title) }));
  }, 60 * 60 * 1000);
}
