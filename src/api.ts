import type { CompareResponse, RouteResponse, RouteShape, Mode, Mood, NewsItem, RecommendResponse, SearchItem, StatusResponse } from "../shared/types";

async function get<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `通信に失敗しました（${res.status}）`);
  return body as T;
}

export const fetchStatus = () => get<StatusResponse>("/api/status");

export const searchTracks = (q: string) =>
  get<{ items: SearchItem[]; from: "spotify" | "itunes" | "sample" | "none" }>(`/api/search?q=${encodeURIComponent(q)}`);

export const fetchRecommendations = (artist: string, title: string, mode: Mode, mood?: Mood, genre?: string) => {
  const qs = new URLSearchParams({ artist, title, mode });
  if (mood) qs.set("mood", mood);
  if (genre) qs.set("genre", genre);
  return get<RecommendResponse>(`/api/recommend?${qs}`);
};

/** 2つの推薦方式（A・B）を並べて比べる */
export const fetchCompare = (
  artist: string, title: string,
  a: { mode: Mode; mood?: Mood }, b: { mode: Mode; mood?: Mood }, genre?: string,
) => {
  const qs = new URLSearchParams({ artist, title, modeA: a.mode, modeB: b.mode });
  if (a.mood) qs.set("moodA", a.mood);
  if (b.mood) qs.set("moodB", b.mood);
  if (genre) qs.set("genre", genre);
  return get<CompareResponse>(`/api/compare?${qs}`);
};

export const fetchNews = (artist: string) => get<{ items: NewsItem[] }>(`/api/news?artist=${encodeURIComponent(artist)}`);

/** ルートDJ: 出発の曲からゴールの曲までの道（初回は、Last.fm などへの問い合わせで、30秒ほどかかる） */
export const fetchRoute = (a: { artist: string; title: string }, b: { artist: string; title: string }, steps: number, shape: RouteShape) =>
  get<RouteResponse>(`/api/route?${new URLSearchParams({ aArtist: a.artist, aTitle: a.title, bArtist: b.artist, bTitle: b.title, steps: String(steps), shape })}`);

/** 推薦理由を、生成AI（Gemini）で文章にしてもらう */
export async function fetchExplain(body: unknown): Promise<string> {
  const res = await fetch("/api/explain", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? `通信に失敗しました（${res.status}）`);
  return j.text as string;
}
