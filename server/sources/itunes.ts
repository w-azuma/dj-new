// iTunes Search API: 曲の検索、ジャケット画像、30秒の試聴音源（キー不要）
// ドキュメント: https://performance-partners.apple.com/search-api
//
// 目的: 「調べた曲の音が出ない」を解決する。Spotify の試聴URLは使えなくなったため、
//       Apple が公開している30秒のプレビューを使う。
// 注意: 呼び出しは1分あたり約20回までが目安。結果は必ずキャッシュする。
//       プレビュー音源は、このアプリの中で試聴するためだけに使う（保存・再配布はしない）。
//       ブラウザから直接取らず、このサーバーを通す（同じオリジンにして、音声の解析・加工を可能にする）。

import { cached, fetchJson } from "../cache";

export const itunesEnabled = () => true;

export interface ItunesTrack {
  title: string;
  artist: string;
  image?: string;
  previewUrl?: string; // このサーバーの /api/preview 経由のURL
  url?: string; // Apple Music / iTunes の曲ページ
}

const countries = () => [process.env.ITUNES_COUNTRY || "JP", "US"];

async function query(term: string, limit: number, country: string): Promise<ItunesTrack[]> {
  const qs = new URLSearchParams({ term, media: "music", entity: "song", limit: String(limit), country });
  const json = await fetchJson<any>(`https://itunes.apple.com/search?${qs}`);
  return (json.results ?? []).map((r: any): ItunesTrack => ({
    title: String(r.trackName ?? ""),
    artist: String(r.artistName ?? ""),
    image: r.artworkUrl100 ? String(r.artworkUrl100).replace("100x100bb", "300x300bb") : undefined,
    previewUrl: r.previewUrl ? `/api/preview?u=${encodeURIComponent(r.previewUrl)}` : undefined,
    url: r.trackViewUrl,
  }));
}

/** 曲の検索（検索画面用） */
export function searchItunes(q: string, limit = 8): Promise<ItunesTrack[]> {
  return cached(`itunes:search:${q}:${limit}`.toLowerCase(), async () => {
    const jp = await query(q, limit, countries()[0]);
    return jp.length ? jp : query(q, limit, "US");
  }, 24 * 60 * 60 * 1000);
}

const norm = (s: string) => s.toLowerCase().replace(/[\s\-_.・!?！？'"’]/g, "");

/** 曲名とアーティスト名から、いちばん近い1曲を探す */
export function findTrack(artist: string, title: string): Promise<ItunesTrack | null> {
  return cached(`itunes:find:${artist}::${title}`.toLowerCase(), async () => {
    for (const country of countries()) {
      const list = await query(`${artist} ${title}`, 5, country);
      if (!list.length) continue;
      const t = norm(title), a = norm(artist);
      const best =
        list.find((x) => norm(x.title).includes(t) && norm(x.artist).includes(a)) ??
        list.find((x) => norm(x.title).includes(t)) ??
        null;
      if (best) return best;
    }
    return null;
  }, 7 * 24 * 60 * 60 * 1000);
}

/* ---------- 試聴音源の中継 ---------- */

/** 中継してよい相手は、Apple の配信サーバーだけ */
export function isAllowedPreviewUrl(u: string): boolean {
  try {
    const url = new URL(u);
    return url.protocol === "https:" && /(^|\.)(mzstatic|apple)\.com$/.test(url.hostname);
  } catch {
    return false;
  }
}

const audioCache = new Map<string, { buf: Buffer; type: string }>();

export async function fetchPreview(u: string): Promise<{ buf: Buffer; type: string }> {
  const hit = audioCache.get(u);
  if (hit) return hit;
  const res = await fetch(u, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const entry = { buf: Buffer.from(await res.arrayBuffer()), type: res.headers.get("content-type") ?? "audio/mp4" };
  audioCache.set(u, entry);
  if (audioCache.size > 40) audioCache.delete(audioCache.keys().next().value!); // 古いものから捨てる
  return entry;
}
