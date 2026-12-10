// MusicBrainz API: アーティストのジャンル・国・活動開始年
// ドキュメント: https://musicbrainz.org/doc/MusicBrainz_API
// 決まり: 1秒に1回程度まで。User-Agent に「アプリ名/版 (連絡先)」を入れる。キーは不要。

import { cached, fetchJson, sleep } from "../cache";

export const musicbrainzEnabled = () => true;

let last = 0;
let queue: Promise<unknown> = Promise.resolve();

/** 呼び出しを1本の列に並べて、1.1秒以上あける */
function throttled<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const wait = Math.max(0, last + 1100 - Date.now());
    if (wait) await sleep(wait);
    try {
      return await fn();
    } finally {
      last = Date.now();
    }
  });
  queue = run.catch(() => {});
  return run;
}

export interface ArtistInfo { genres: string[]; country?: string; year?: number }

export function getArtistInfo(artist: string): Promise<ArtistInfo> {
  return cached(`mb:artist:${artist}`.toLowerCase(), () =>
    throttled(async () => {
      const contact = process.env.MB_CONTACT || "contact-not-set";
      const qs = new URLSearchParams({ query: `artist:"${artist.replace(/"/g, "")}"`, fmt: "json", limit: "1" });
      const json = await fetchJson<any>(`https://musicbrainz.org/ws/2/artist?${qs}`, {
        headers: { "User-Agent": `DJRecommender/0.1 ( ${contact} )`, Accept: "application/json" },
      });
      const a = json.artists?.[0];
      if (!a) return { genres: [] };
      const names = [...(a.genres ?? []), ...(a.tags ?? [])]
        .sort((x: any, y: any) => (y.count ?? 0) - (x.count ?? 0))
        .map((g: any) => String(g.name).toLowerCase());
      const begin = a["life-span"]?.begin as string | undefined;
      return {
        genres: [...new Set(names)].slice(0, 8),
        country: a.country as string | undefined,
        year: begin ? Number(begin.slice(0, 4)) || undefined : undefined,
      };
    }),
  );
}
