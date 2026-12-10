import { useEffect, useRef, useState } from "react";
import type { RouteResponse, RouteShape, SearchItem } from "../../shared/types";
import { ROUTE_SHAPE_LABEL } from "../../shared/types";
import { fetchRoute, searchTracks } from "../api";
import { countryName } from "../geo";
import RouteChart from "./RouteChart";

interface Props {
  start: { title: string; artist: string; image?: string };
  onClose: () => void;
  onGo: (route: RouteResponse) => void; // 「このルートで進む」
}

const SHAPES = Object.keys(ROUTE_SHAPE_LABEL) as RouteShape[];

export default function RouteDialog({ start, onClose, onGo }: Props) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<SearchItem[] | null>(null);
  const [goal, setGoal] = useState<SearchItem | null>(null);
  const [steps, setSteps] = useState(4);
  const [shape, setShape] = useState<RouteShape>("peak");
  const [busy, setBusy] = useState<"search" | "route" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [route, setRoute] = useState<RouteResponse | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => { alive.current = false; window.removeEventListener("keydown", onKey); };
  }, [onClose]);

  const search = async () => {
    if (!q.trim()) return;
    setBusy("search"); setError(null);
    try { const r = await searchTracks(q); if (alive.current) setFound(r.items); }
    catch (e) { if (alive.current) setError((e as Error).message); }
    finally { if (alive.current) setBusy(null); }
  };
  const make = async () => {
    if (!goal) return;
    setBusy("route"); setError(null); setRoute(null);
    try { const r = await fetchRoute(start, goal, steps, shape); if (alive.current) setRoute(r); }
    catch (e) { if (alive.current) setError((e as Error).message); }
    finally { if (alive.current) setBusy(null); }
  };

  return (
    <div className="backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dialog route-dialog" role="dialog" aria-modal="true" aria-labelledby="route-title">
        <header>
          <h2 id="route-title">ルートDJ — ゴールの曲まで、橋を架ける</h2>
          <button ref={closeRef} className="x" onClick={onClose} aria-label="閉じる">×</button>
        </header>
        <p className="seed">出発: <strong>{start.title}</strong> — {start.artist}</p>

        <div className="route-goal">
          <label>ゴールの曲
            <span className="row">
              <input value={q} placeholder="曲名かアーティスト名" onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void search(); }} />
              <button onClick={() => void search()} disabled={busy !== null || !q.trim()}>{busy === "search" ? "検索中…" : "検索"}</button>
            </span>
          </label>
          {found && !goal && (
            <ul className="route-found">
              {found.length === 0 && <li className="muted">見つかりませんでした</li>}
              {found.map((it) => (
                <li key={it.title + it.artist}>
                  <button onClick={() => { setGoal(it); setFound(null); setRoute(null); }}>
                    {it.image && <img src={it.image} alt="" width={32} height={32} />}
                    <span><strong>{it.title}</strong><small>{it.artist}</small></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {goal && (
            <p className="route-picked">ゴール: <strong>{goal.title}</strong> — {goal.artist}
              <button className="ghost" onClick={() => { setGoal(null); setRoute(null); }}>変える</button></p>
          )}
        </div>

        <div className="route-opts">
          <label>途中の曲の数
            <select value={steps} onChange={(e) => { setSteps(Number(e.target.value)); setRoute(null); }}>
              {[2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}曲</option>)}
            </select>
          </label>
          <label>盛り上がりの形
            <select value={shape} onChange={(e) => { setShape(e.target.value as RouteShape); setRoute(null); }}>
              {SHAPES.map((s) => <option key={s} value={s}>{ROUTE_SHAPE_LABEL[s]}</option>)}
            </select>
          </label>
          <button className="primary" disabled={!goal || busy !== null} onClick={() => void make()}>{busy === "route" ? "探しています…" : "ルートを作る"}</button>
        </div>
        {busy === "route" && <p className="muted" aria-live="polite">Last.fm などに問い合わせています。初めての曲は30秒ほどかかります（2回目からは速くなります）。</p>}
        {error && <p className="error" role="alert">{error}</p>}

        {route && (
          <section className="route-result" aria-label="できたルート">
            <RouteChart route={route} />
            <p className="muted small">点線は目標の盛り上がり、実線は選ばれた曲の推定エネルギー（Last.fm のタグから。実際のBPMや音量ではありません）。線の色は一歩の大きさ（緑=近い、赤=遠い）。</p>
            <ol className="route-list">
              {route.tracks.map((t, i) => (
                <li key={t.id} className={i === 0 || i === route.tracks.length - 1 ? "end" : ""}>
                  {i > 0 && <div className={"hop " + (route.dists[i - 1] <= 0.45 ? "good" : route.dists[i - 1] <= 0.7 ? "ok" : "far")}>↓ 一歩の距離 {route.dists[i - 1].toFixed(2)}</div>}
                  <div className="rrow">
                    <b>{i === 0 ? "出発" : i === route.tracks.length - 1 ? "ゴール" : i}</b>
                    <span className="meta"><strong>{t.title}</strong><small>{t.artist}{t.country ? `　${countryName(t.country.toUpperCase()) ?? t.country}` : ""}{t.year ? `　${t.year}〜` : ""}</small></span>
                    <span className="chip" title="推定エネルギー（目標）">{Math.round(route.energy[i] * 100)}%（{Math.round(route.target[i] * 100)}%）</span>
                  </div>
                </li>
              ))}
            </ol>
            {route.warnings.map((w) => <p key={w} className="warn small">{w}</p>)}
            {route.engine && <p className="small muted">道の探索: {route.engine === "java" ? "Java で計算しました" : "TypeScript で計算しました（Java が使えない）"}</p>}
            <div className="export">
              <button className="primary" onClick={() => onGo(route)}>このルートで進む</button>
              <button className="ghost" onClick={() => void make()} disabled={busy !== null}>作り直す</button>
            </div>
            <p className="muted small">「このルートで進む」と、おすすめ欄がルートの残りの曲に置き換わります。「つなぐ」を押すか、AI DJ を始めると、順に進みます。</p>
          </section>
        )}
      </div>
    </div>
  );
}
