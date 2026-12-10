// Last.fm API: 類似曲（track.getSimilar）とタグ（track.getTopTags）
// ドキュメント: https://www.last.fm/api

import { cached, fetchJson } from "../cache";

const BASE = "https://ws.audioscrobbler.com/2.0/";
export const lastfmEnabled = () => !!process.env.LASTFM_API_KEY;

async function call(method: string, params: Record<string, string>) {
  const qs = new URLSearchParams({ method, api_key: process.env.LASTFM_API_KEY!, format: "json", autocorrect: "1", ...params });
  const json = await fetchJson<any>(`${BASE}?${qs}`);
  if (json.error) throw new Error(`Last.fm error ${json.error}: ${json.message}`);
  return json;
}

export interface SimilarTrack { title: string; artist: string; match: number }

/** 曲に似ている曲（類似度 0〜1 つき） */
export function getSimilar(artist: string, title: string, limit = 30): Promise<SimilarTrack[]> {
  return cached(`lastfm:similar:${artist}::${title}:${limit}`.toLowerCase(), async () => {
    const json = await call("track.getsimilar", { artist, track: title, limit: String(limit) });
    const list: any[] = json.similartracks?.track ?? [];
    return list.map((t) => ({ title: t.name, artist: t.artist?.name ?? "", match: Number(t.match) || 0 }));
  });
}

/** 曲のタグ（なければアーティストのタグ）。名前 → 重み(0〜100) */
export function getTags(artist: string, title: string): Promise<Record<string, number>> {
  return cached(`lastfm:tags:${artist}::${title}`.toLowerCase(), async () => {
    let json = await call("track.gettoptags", { artist, track: title });
    let tags: any[] = json.toptags?.tag ?? [];
    if (tags.length < 3) {
      json = await call("artist.gettoptags", { artist });
      tags = json.toptags?.tag ?? [];
    }
    const out: Record<string, number> = {};
    for (const t of tags.slice(0, 15)) out[String(t.name).toLowerCase()] = Number(t.count) || 1;
    return out;
  });
}

export interface SimilarArtist { name: string; match: number }

/** 似ているアーティスト。曲の類似データがない新しい曲・日本の曲の代わりに使う */
export function getSimilarArtists(artist: string, limit = 8): Promise<SimilarArtist[]> {
  return cached(`lastfm:simartists:${artist}:${limit}`.toLowerCase(), async () => {
    const json = await call("artist.getsimilar", { artist, limit: String(limit) });
    const list: any[] = json.similarartists?.artist ?? [];
    return list.map((a) => ({ name: a.name, match: Number(a.match) || 0 }));
  });
}

/** アーティストの人気曲 */
export function getTopTracks(artist: string, limit = 3): Promise<string[]> {
  return cached(`lastfm:toptracks:${artist}:${limit}`.toLowerCase(), async () => {
    const json = await call("artist.gettoptracks", { artist, limit: String(limit) });
    const list: any[] = json.toptracks?.track ?? [];
    return list.map((t) => String(t.name));
  });
}

/** Spotify の表記を Last.fm で探しやすい形にする */
export function primaryArtist(artist: string): string {
  return artist.split(/,\s|\sfeat\.?\s|\swith\s/i)[0].trim();
}

/** 曲名の (feat. …) や "- Remastered" などを外す */
export function cleanTitle(title: string): string {
  return title
    .replace(/\s*[(\[（【][^)\]）】]*[)\]）】]\s*/g, " ")
    .replace(/\s+-\s+(remaster(ed)?|live|version|mono|stereo|single|radio|edit|ver\.?).*$/i, "")
    .replace(/\s+/g, " ")
    .trim() || title;
}
