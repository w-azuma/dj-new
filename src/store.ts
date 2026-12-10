// ブラウザ内（localStorage）の保存と、CSV の書き出しなど、画面で使う小さな道具。
// お気に入り・履歴・評価・セットリストは、サーバーの SQLite（data/mix.db）に保存する（src/library.ts）。
// localStorage に残すのは、照明・雰囲気・地球儀など「このパソコンでの表示の好み」だけ。
// ただし Node.js が古くて SQLite が使えないときは、記録も localStorage に保存して動かす。

export type { SavedTrack, HistoryEntry, Rating, RatingEntry, SetEntry } from "../shared/library";
export { trackKey } from "../shared/library";

export function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function save(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 保存できなくても動く */ }
}

export const KEYS = {
  favorites: "mix-favorites", history: "mix-history", ratings: "mix-ratings",
  setlist: "mix-setlist", feats: "mix-feats", countries: "mix-countries", light: "mix-light", ambience: "mix-ambience", lightTune: "mix-light-tune", globe: "mix-globe",
} as const;

/** 評価の振り返り用に、CSVにして保存する（レポートの評価・分析に使える） */
export function toCsv(rows: (string | number)[][]): string {
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  return "\uFEFF" + rows.map((r) => r.map(esc).join(",")).join("\r\n"); // 先頭のBOMで、Excelでも文字化けしない
}

export function downloadCsv(name: string, rows: (string | number)[][]) {
  const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}

export const fmtTime = (at: number) =>
  new Date(at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** YouTube の URL から動画IDを取り出す */
export function youtubeId(url?: string): string | null {
  if (!url) return null;
  try { return new URL(url).searchParams.get("v"); } catch { return null; }
}
