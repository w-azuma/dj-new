// サーバーと画面で共有する型

export type Mode = "similar" | "mood" | "discover";
export type Mood = "chill" | "energetic" | "happy" | "sad" | "dark" | "dreamy";

/** 推薦の計算に使う、1曲ぶんの特徴（各情報資源から集めたデータをまとめたもの） */
export interface TrackFeature {
  id: string; // "artist::title" を小文字にしたもの
  title: string;
  artist: string;
  image?: string; // Spotify のジャケット画像
  spotifyUrl?: string;
  youtubeUrl?: string;
  previewUrl?: string; // 30秒の試聴音源（サーバー経由のURL）
  itunesUrl?: string; // Apple Music / iTunes の曲ページ
  tags: Record<string, number>; // Last.fm のタグ（名前 → 重み）
  genres: string[]; // MusicBrainz のジャンル・タグ
  country?: string; // MusicBrainz
  year?: number; // MusicBrainz（活動開始年）
  views?: number; // YouTube の再生数
  lastfmMatch?: number; // Last.fm の類似度（0〜1。シード曲との関係）
  matchKind?: "track" | "artist" | "same"; // 類似度が、曲どうし／似たアーティスト／同じアーティストの別の曲、のどれか
  source: ("spotify" | "lastfm" | "musicbrainz" | "youtube" | "sample")[];
}

export interface ScoreParts {
  M: number; // 類似度
  G: number; // ジャンルの相性
  V: number; // 雰囲気の一致
  P: number; // 人気度
}

export interface Reason {
  source: "Spotify" | "Last.fm" | "MusicBrainz" | "YouTube" | "ニュース" | "サンプル";
  text: string;
}

export interface Recommendation {
  track: TrackFeature;
  score: number;
  parts: ScoreParts;
  reasons: Reason[];
  discovery: boolean; // 「発見枠」かどうか
}

export interface RecommendResponse {
  seed: TrackFeature;
  mode: Mode;
  mood?: Mood;
  genre?: string; // ユーザーが指定したジャンル
  genreOptions: string[]; // 指定できるジャンル（シード曲のタグから）
  weights: [number, number, number, number];
  items: Recommendation[];
  usedSources: string[]; // 実際に使えた情報資源
  warnings: string[]; // 取得に失敗した資源など
}

/** 2つの推薦方式の結果を並べて比べるための応答 */
export interface CompareResponse {
  seed: TrackFeature;
  a: RecommendResponse;
  b: RecommendResponse;
}

export interface SearchItem {
  title: string;
  artist: string;
  image?: string;
  spotifyUrl?: string;
  previewUrl?: string;
  itunesUrl?: string;
}

/** 画面とサーバーの版を照らし合わせるための印。更新したら、ここを変える */
export const APP_VERSION = "2026.10.27-aidj";

export interface StatusResponse {
  version?: string; // サーバーの版
  env?: { exists: boolean; missing: string[]; hint: string }; // .env の読み込み結果（キーの値は含まない）
  spotify: boolean;
  lastfm: boolean;
  youtube: boolean;
  gemini?: boolean; // 生成AI（任意）
  news?: boolean; // ニュースのフィード（キー不要）
  musicbrainz: boolean;
  java?: boolean; // Java のサービス（ニュースの感情分析・ルート探索）が動いているか
  storage?: "sqlite" | "local"; // 記録の保存先（sqlite = サーバーの data/mix.db、local = ブラウザ内）
}

/** フィード（RSS/Atom）から取り出した記事 */
export interface NewsItem {
  title: string;
  link: string;
  date?: string;
  source?: string;
  tone?: number; // 見出しの極性（-1〜+1）。辞書方式の感情分析
}

export const MODE_LABEL: Record<Mode, string> = {
  similar: "似た曲",
  mood: "雰囲気を変える",
  discover: "新しい出会い",
};

export const MOOD_LABEL: Record<Mood, string> = {
  chill: "落ち着く",
  energetic: "盛り上がる",
  happy: "明るい",
  sad: "切ない",
  dark: "ダーク",
  dreamy: "夢見心地",
};

/** ルートDJ: 出発の曲からゴールの曲までの、曲の「道」 */
export type RouteShape = "smooth" | "peak" | "valley" | "wave";
export interface RouteResponse {
  shape: RouteShape;
  steps: number; // 途中の曲の数
  tracks: TrackFeature[]; // 出発 + 途中 + ゴール
  dists: number[]; // 隣どうしの距離（0〜1）
  energy: number[]; // 推定エネルギー（タグから。実際のBPMや音量ではない）
  energyKnown: boolean[];
  target: number[]; // 目標のエネルギー曲線
  maxHop: number; // いちばん大きな一歩
  gapIndex: number;
  warnings: string[];
  engine?: "java" | "ts"; // 探索を行ったのが Java か TypeScript か
}

export const ROUTE_SHAPE_LABEL: Record<RouteShape, string> = {
  smooth: "なめらか", peak: "山場あり（途中で盛り上げる）", valley: "谷あり（途中で落ち着く）", wave: "波（上下する）",
};
