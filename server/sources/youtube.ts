// YouTube Data API v3: 公式MVを探して再生数を取る
// 使用量(quota): search.list は 1回 100、videos.list は 1回 1。1日の標準枠は 10,000。
// → 1回の検索あたり 101。結果は必ずキャッシュし、候補の上位だけに使う。

import { cached, fetchJson } from "../cache";

export const youtubeEnabled = () => !!process.env.YOUTUBE_API_KEY;

export interface VideoInfo { url?: string; views?: number }

export function findVideo(artist: string, title: string): Promise<VideoInfo> {
  return cached(`yt:${artist}::${title}`.toLowerCase(), async () => {
    const key = process.env.YOUTUBE_API_KEY!;
    const s = new URLSearchParams({
      part: "snippet", type: "video", videoCategoryId: "10", maxResults: "1",
      q: `${artist} ${title} official`, key,
    });
    const search = await fetchJson<any>(`https://www.googleapis.com/youtube/v3/search?${s}`);
    const id = search.items?.[0]?.id?.videoId as string | undefined;
    if (!id) return {};
    const v = new URLSearchParams({ part: "statistics", id, key });
    const vid = await fetchJson<any>(`https://www.googleapis.com/youtube/v3/videos?${v}`);
    const views = Number(vid.items?.[0]?.statistics?.viewCount);
    return { url: `https://www.youtube.com/watch?v=${id}`, views: Number.isFinite(views) ? views : undefined };
  });
}
