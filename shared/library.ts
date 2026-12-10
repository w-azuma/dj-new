// お気に入り・履歴・評価・セットリストなど、「使う人の記録」の型。
// 画面（src）とサーバー（server/db.ts）の両方で使う。保存先は SQLite（data/mix.db）。

export interface SavedTrack {
  title: string;
  artist: string;
  image?: string;
  youtubeUrl?: string;
  at: number; // 保存した時刻（ミリ秒）
}

export type Via = "検索" | "つなぐ";

export interface HistoryEntry extends SavedTrack {
  via: Via; // どうやって選んだか
}

export type Rating = 1 | -1; // 1 = 合っている、-1 = 合わない

export interface RatingParts { M: number; G: number; V: number; P: number }

export interface RatingEntry extends SavedTrack {
  parts?: RatingParts; // そのときの推薦スコアの成分（好みの学習に使う）
  seedTitle: string; // 何を起点にした推薦か
  seedArtist: string;
  mode: string;
  rating: Rating;
}

/** セットリスト（つないだ曲の流れ）の1曲ぶん */
export interface SetEntry extends SavedTrack {
  via: Via;
  score?: number; // 「つなぐ」のときの推薦スコア（0〜100）
  mode?: string; // そのときの推薦方式
  reason?: string; // 推薦理由（先頭の1つ）
}

/** 試聴音源から推定した、曲のテンポとキー（src/audio/analyze.ts の Feature と同じ形） */
export interface TrackFeature {
  bpm: number;
  bpmConf: number;
  beatOffset?: number;
  tonic: number;
  minor: boolean;
  keyConf: number;
  camelot: string;
  keyName: string;
}

/** GET /api/library の返り値。画面を開いたときに、記録をまとめて読み込む */
export interface LibraryData {
  favorites: SavedTrack[];
  history: HistoryEntry[];
  ratings: RatingEntry[];
  setlist: SetEntry[];
  feats: Record<string, TrackFeature>; // trackKey → 解析結果
  countries: Record<string, string>; // trackKey → 出身国コード
}

/** GET /api/library/stats の返り値（SQL で集計した、記録のまとめ） */
export interface LibraryStats {
  byMode: { mode: string; total: number; good: number }[]; // 推薦方式ごとの評価の数と「合う」の数
  topArtists: { artist: string; count: number }[]; // 履歴でよく選んだアーティスト
  totals: { tracks: number; favorites: number; history: number; ratings: number; setlist: number; features: number };
}

/** 曲を一意に表すキー（「アーティスト::曲名」の小文字） */
export const trackKey = (t: { title: string; artist: string }) => `${t.artist}::${t.title}`.toLowerCase();
