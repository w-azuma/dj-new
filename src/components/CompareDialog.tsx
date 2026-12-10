import { useEffect, useRef, useState } from "react";
import type { CompareResponse, Mode, Mood, RecommendResponse } from "../../shared/types";
import { MODE_LABEL, MOOD_LABEL } from "../../shared/types";
import { fetchCompare } from "../api";

interface Sel { mode: Mode; mood?: Mood }
interface Props {
  seed: { title: string; artist: string };
  genre?: string;
  initialA: Sel;
  initialB: Sel;
  onClose: () => void;
}

const MODES = Object.keys(MODE_LABEL) as Mode[];
const MOODS = Object.keys(MOOD_LABEL) as Mood[];

function Picker({ label, sel, onChange }: { label: string; sel: Sel; onChange: (s: Sel) => void }) {
  return (
    <div className="picker">
      <strong>{label}</strong>
      <select aria-label={`${label}の推薦方式`} value={sel.mode} onChange={(e) => onChange({ mode: e.target.value as Mode, mood: sel.mood })}>
        {MODES.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
      </select>
      {sel.mode === "mood" && (
        <select aria-label={`${label}のムード`} value={sel.mood ?? ""} onChange={(e) => onChange({ mode: "mood", mood: (e.target.value || undefined) as Mood | undefined })}>
          <option value="">ムード未指定</option>
          {MOODS.map((m) => <option key={m} value={m}>{MOOD_LABEL[m]}</option>)}
        </select>
      )}
    </div>
  );
}

function Column({ title, set, other, side }: { title: string; set: RecommendResponse; other: RecommendResponse; side: "A" | "B" }) {
  const otherRank = new Map(other.items.map((r, i) => [r.track.id, i]));
  return (
    <section className="cmp-col" aria-label={title}>
      <h3>{title}</h3>
      <p className="w">重み M / G / V / P = {set.weights.join(" / ")}</p>
      <ol>
        {set.items.map((r, i) => {
          const o = otherRank.get(r.track.id);
          const diff = o === undefined ? null : o - i; // 正なら、相手より上位
          return (
            <li key={r.track.id} className={o === undefined ? "only" : "both"}>
              <span className="rank">{i + 1}</span>
              <span className="body">
                <strong>{r.track.title}</strong>
                <small>{r.track.artist}</small>
                {r.reasons[0] && <em><b>{r.reasons[0].source}</b> {r.reasons[0].text}</em>}
              </span>
              <span className="meta">
                <span className="sc">{Math.round(r.score * 100)}</span>
                {o === undefined
                  ? <span className="chip only">{side}のみ</span>
                  : <span className="chip">{side === "B" && diff !== 0 ? (diff! > 0 ? `▲${diff}` : `▼${-diff!}`) : "共通"}</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export default function CompareDialog({ seed, genre, initialA, initialB, onClose }: Props) {
  const [a, setA] = useState<Sel>(initialA);
  const [b, setB] = useState<Sel>(initialB);
  const [data, setData] = useState<CompareResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const token = useRef(0);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const id = ++token.current;
    setLoading(true); setError(null);
    fetchCompare(seed.artist, seed.title, a, b, genre)
      .then((d) => { if (id === token.current) setData(d); })
      .catch((e) => { if (id === token.current) { setData(null); setError(e.message); } })
      .finally(() => { if (id === token.current) setLoading(false); });
  }, [seed.artist, seed.title, genre, a.mode, a.mood, b.mode, b.mood]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const overlap = data ? data.a.items.filter((r) => data.b.items.some((x) => x.track.id === r.track.id)).length : 0;
  const total = data ? Math.max(data.a.items.length, data.b.items.length) : 0;

  return (
    <div className="backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="cmp-title">
        <header>
          <h2 id="cmp-title">推薦のA/B比較</h2>
          <button ref={closeRef} className="x" onClick={onClose} aria-label="閉じる">×</button>
        </header>
        <p className="seed">起点の曲: <strong>{seed.title}</strong> — {seed.artist}{genre ? `　ジャンル指定: ${genre}` : ""}</p>
        <div className="pickers">
          <Picker label="A" sel={a} onChange={setA} />
          <Picker label="B" sel={b} onChange={setB} />
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {loading && <p className="muted">2つの方式で計算しています…</p>}
        {data && !loading && (
          <>
            <p className="summary" aria-live="polite">
              重なり <strong>{overlap} / {total}</strong> 曲
              {overlap === total ? "（2つの方式の結果は同じです）" : overlap === 0 ? "（まったく違う曲が選ばれました）" : "（方式を変えると、候補が入れ替わります）"}
            </p>
            <div className="cmp">
              <Column title={`A: ${MODE_LABEL[a.mode]}${a.mood ? `（${MOOD_LABEL[a.mood]}）` : ""}`} set={data.a} other={data.b} side="A" />
              <Column title={`B: ${MODE_LABEL[b.mode]}${b.mood ? `（${MOOD_LABEL[b.mood]}）` : ""}`} set={data.b} other={data.a} side="B" />
            </div>
            <p className="muted">▲▼ は、AにあるときからBでの順位がどれだけ上下したかを表します。</p>
          </>
        )}
      </div>
    </div>
  );
}
