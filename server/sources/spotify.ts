// Spotify Web API: 曲の検索とジャケット画像だけに使う（Client Credentials 認証）
// 注意: 2026年2月以降、開発モードのアプリは「アプリ作成者がPremium」「検索の limit は最大10」
// などの制限がある。Client Credentials で検索が通るかは環境によるため、失敗しても
// 他の情報資源だけで動くようにしてある（ジャケットが出ないだけ）。

import type { SearchItem } from "../../shared/types";
import { cached, fetchJson } from "../cache";

export const spotifyEnabled = () => !!(process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_SECRET);

let token: { value: string; expires: number } | undefined;

async function getToken(): Promise<string> {
  if (token && Date.now() < token.expires - 30_000) return token.value;
  const basic = Buffer.from(`${process.env.SPOTIFY_CLIENT_ID}:${process.env.SPOTIFY_CLIENT_SECRET}`).toString("base64");
  const json = await fetchJson<any>("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  token = { value: json.access_token, expires: Date.now() + json.expires_in * 1000 };
  return token.value;
}

function toItem(t: any): SearchItem {
  const images: any[] = t.album?.images ?? [];
  const image = (images.find((i) => i.width && i.width <= 320) ?? images[0])?.url as string | undefined;
  return {
    title: t.name,
    artist: (t.artists ?? []).map((a: any) => a.name).join(", "),
    image,
    spotifyUrl: t.external_urls?.spotify,
  };
}

export async function searchTracks(q: string, limit = 8): Promise<SearchItem[]> {
  return cached(`spotify:search:${q}:${limit}`.toLowerCase(), async () => {
    const qs = new URLSearchParams({ q, type: "track", limit: String(Math.min(limit, 10)) });
    const json = await fetchJson<any>(`https://api.spotify.com/v1/search?${qs}`, {
      headers: { Authorization: `Bearer ${await getToken()}` },
    });
    return (json.tracks?.items ?? []).map(toItem);
  }, 24 * 60 * 60 * 1000);
}

/** 曲名とアーティスト名から1曲を探す（ジャケット取得用） */
export async function findTrack(artist: string, title: string): Promise<SearchItem | undefined> {
  const list = await searchTracks(`track:${title} artist:${artist}`, 1);
  return list[0];
}
