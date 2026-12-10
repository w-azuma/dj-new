import { type CSSProperties, type DragEvent, type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import type { Mode, Mood, NewsItem, Recommendation, RecommendResponse, RouteResponse, SearchItem, StatusResponse } from "../shared/types";
import { APP_VERSION, MODE_LABEL, MOOD_LABEL } from "../shared/types";
import { fetchExplain, fetchNews, fetchRecommendations, fetchStatus, searchTracks } from "./api";
import { DjEngine, PITCH_RANGE } from "./audio/DjEngine";
import { type Feature, analyzeUrl, compat } from "./audio/analyze";
import { type BridgePlan, planBridge, renderBridge, toWav } from "./audio/bridge";
import { DJ_MAX, decideMix } from "./audio/aidj";
import { learn, personalScore } from "./personal";
import CompareDialog from "./components/CompareDialog";
import Globe from "./components/Globe";
import Menu from "./components/Menu";
import RouteDialog from "./components/RouteDialog";
import RoutePlan from "./components/RoutePlan";
import SetChart, { type ChartPoint } from "./components/SetChart";
import Spectrum from "./components/Spectrum";
import { applyTone, averageTone, toneLabel } from "../shared/sentiment";
import { DEFAULT_TUNE, type LightTune, normTune, pickAmbience } from "../shared/ambience";
import { moodVector } from "../server/recommend";
import { countryName, hasCountry } from "./geo";
import DjBooth, { type DeckTrack, LIGHT_STYLES, type LightStyle } from "./components/DjBooth";
import {
  type HistoryEntry, KEYS, type Rating, type RatingEntry, type SavedTrack, type SetEntry,
  downloadCsv, fmtTime, load, save, trackKey, youtubeId,
} from "./store";
import { fetchLibrary, fetchStats, hasLocalRecords, importLocalRecords, lib, readLocalRecords, setLibraryErrorHandler } from "./library";
import type { LibraryData, LibraryStats } from "../shared/library";

/** 開発中（npm run dev）だけ、ターミナルや設定ファイルの話を画面に出す。ビルドした本番の画面では、使う人向けの言葉にする */
const DEV = import.meta.env.DEV;
const SHORTCUTS: [string, string][] = [
  ["Space", "いまのデッキを再生 / 停止"],
  ["↑ ↓（J K）", "推薦された曲を選ぶ"],
  ["C", "選んだ曲につなぐ"],
  ["P", "選んだ曲を試聴"],
  ["M", "MV を開く"],
  ["F", "お気に入りに登録 / 外す"],
  ["S", "次の曲の BPM を合わせる"],
  ["/", "検索欄へ移動"],
  ["Esc", "開いているパネルを閉じる"],
  ["?", "この一覧を出す / 閉じる"],
];
const MODES: Mode[] = ["similar", "mood", "discover"];
const MOODS = Object.keys(MOOD_LABEL) as Mood[];
const QUICK: DeckTrack[] = [
  { title: "Get Lucky", artist: "Daft Punk" },
  { title: "Plastic Love", artist: "竹内まりや" },
  { title: "Midnight City", artist: "M83" },
  { title: "Idol", artist: "YOASOBI" },
];
const PART_LABEL = { M: "類似", G: "ジャンル", V: "雰囲気", P: "人気" } as const;
const MODE_HELP: Record<Mode, string> = {
  similar: "いまの曲に近い曲を優先します",
  mood: "選んだムードに合う曲を優先します",
  discover: "好みに近い範囲で、国や年代が違う曲・まだ知られていない曲を混ぜます",
};

/** 画面で扱う「曲」。ジャケットや試聴音源は、わかっているときだけ付く */
interface Cur extends DeckTrack { youtubeUrl?: string; previewUrl?: string; spotifyUrl?: string }

export default function App() {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchItem[] | null>(null);
  const [searching, setSearching] = useState(false);

  const [current, setCurrent] = useState<Cur | null>(null);
  const [mode, setMode] = useState<Mode>("similar");
  const [mood, setMood] = useState<Mood | undefined>();
  const [genre, setGenre] = useState<string | undefined>();
  const [data, setData] = useState<RecommendResponse | null>(null);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lightStyle, setLightStyle] = useState<LightStyle>(() => { const v = load<string>(KEYS.light, "beams"); return LIGHT_STYLES.some((x) => x.id === v) ? (v as LightStyle) : "beams"; });
  const [tour, setTour] = useState(false);
  const [active, setActive] = useState<0 | 1>(0); // 「いまの曲」が載っているデッキ。もう一方に「次の候補」が載る
  const [engine] = useState(() => new DjEngine());
  const [audioMsg, setAudioMsg] = useState<string | null>(null);

  // お気に入り・履歴・評価・セットリスト・解析結果・出身国は、サーバーの SQLite から読み込む（src/library.ts）
  // storage: "loading" = 読み込み中、"sqlite" = データベースに保存、"local" = SQLite が使えないのでブラウザ内に保存
  const [storage, setStorage] = useState<"loading" | "sqlite" | "local">("loading");
  const [favorites, setFavorites] = useState<SavedTrack[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [ratings, setRatings] = useState<RatingEntry[]>([]);
  const [tab, setTab] = useState<"history" | "favorites" | "setlist">("history");
  const [setlist, setSetlist] = useState<SetEntry[]>([]);
  const [feats, setFeats] = useState<Record<string, Feature>>({});
  const [countries, setCountries] = useState<Record<string, string>>({}); // 曲 → 出身国コード
  const [stats, setStats] = useState<LibraryStats | null>(null);
  const [autoMix, setAutoMix] = useState(true); // 「つなぐ」を、ビートを合わせた自動ミックスにする
  const [bridgeOn, setBridgeOn] = useState(false); // オートミックスのとき、作曲したつなぎのフレーズを重ねる
  const [bridge, setBridge] = useState<{ plan: BridgePlan; samples: Float32Array; id: string } | null>(null);
  const [bridgePlaying, setBridgePlaying] = useState(false);
  const [worldTrip, setWorldTrip] = useState(false); // まだ行っていない国の曲を優先する
  const [news, setNews] = useState<NewsItem[] | null>(null);
  const [newsState, setNewsState] = useState<"idle" | "loading" | "error">("idle");
  const [explains, setExplains] = useState<Record<string, string>>({});
  const [explaining, setExplaining] = useState<string | null>(null);
  const [personalOn, setPersonalOn] = useState(true); // 評価から学んだ好みで、並べ替える
  const [djSort, setDjSort] = useState(false); // BPM・キーの相性を、並び順に反映する
  const [analyzing, setAnalyzing] = useState<{ done: number; total: number } | null>(null);
  const [mv, setMv] = useState<{ id: string; sp?: string; title: string; tab: "yt" | "sp" } | null>(null);
  const [diag, setDiag] = useState<string[] | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [auditioning, setAuditioning] = useState<string | null>(null);
  const [toneOn, setToneOn] = useState(true); // ムードを指定したとき、アーティストの最近の話題の明るさで少し補正する
  const [tones, setTones] = useState<Record<string, { tone: number; n: number }>>({}); // アーティスト（小文字）→ 話題の温度
  const [routePlan, setRoutePlan] = useState<RouteResponse | null>(null); // ルートDJ: 進行中のルート
  const [routePlanPos, setRoutePlanPos] = useState(0); // routePlan.tracks のうち、いま流れている曲の位置
  const [routeOpen, setRouteOpen] = useState(false);
  const [autoDj, setAutoDj] = useState(false); // AI DJ: 選曲・つなぎを自動でくり返す
  const [djInfo, setDjInfo] = useState<{ count: number; left: number | null } | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);

  const fileRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const loadTarget = useRef<0 | 1>(0);
  const reqId = useRef(0);
  const failed = useRef(new Set<string>()); // 解析できなかった曲（くり返さない）
  const toastTimer = useRef(0);
  const toneTried = useRef(new Set<string>());
  const djCount = useRef(0);

  // 記録の読み込み。以前の版がブラウザ内に残した記録があれば、データベースに移す（1回だけ）
  useEffect(() => {
    let alive = true;
    (async () => {
      let d = await fetchLibrary();
      let moved = false;
      if (d && hasLocalRecords() && await importLocalRecords()) { d = (await fetchLibrary()) ?? d; moved = true; }
      if (!alive) return;
      const apply = (x: LibraryData) => {
        setFavorites(x.favorites); setHistory(x.history); setRatings(x.ratings); setSetlist(x.setlist);
        setFeats(x.feats as Record<string, Feature>); setCountries(x.countries);
      };
      if (d) { apply(d); setStorage("sqlite"); if (moved) toast("これまでブラウザに保存していた記録を、データベースに移しました"); }
      else { apply(readLocalRecords()); setStorage("local"); }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** データベースに書き込む（SQLite が使えないときは null。そのときは下の effect がブラウザ内に保存する） */
  const db = storage === "sqlite" ? lib : null;
  const local = storage === "local";
  // 記録の集計（SQL の GROUP BY）。履歴タブを開いているときに、評価・履歴が変わったら取り直す
  useEffect(() => {
    if (storage !== "sqlite" || tab !== "history") return;
    const t = window.setTimeout(() => { void fetchStats().then(setStats); }, 400); // 書き込みが終わるのを少し待つ
    return () => window.clearTimeout(t);
  }, [storage, tab, ratings, history.length]);
  useEffect(() => { if (local) save(KEYS.favorites, favorites); }, [local, favorites]);
  useEffect(() => { if (local) save(KEYS.history, history); }, [local, history]);
  useEffect(() => { if (local) save(KEYS.ratings, ratings); }, [local, ratings]);
  useEffect(() => { if (local) save(KEYS.setlist, setlist); }, [local, setlist]);
  useEffect(() => { save(KEYS.light, lightStyle); }, [lightStyle]);
  const [tune, setTune] = useState<LightTune>(() => normTune(load<unknown>(KEYS.lightTune, DEFAULT_TUNE)));
  const [tuneOpen, setTuneOpen] = useState(false);
  useEffect(() => { save(KEYS.lightTune, tune); }, [tune]);
  const [globeOn, setGlobeOn] = useState<boolean>(() => load<boolean>(KEYS.globe, true));
  useEffect(() => { save(KEYS.globe, globeOn); }, [globeOn]);
  const [ambOn, setAmbOn] = useState<boolean>(() => load<boolean>(KEYS.ambience, true));
  useEffect(() => { save(KEYS.ambience, ambOn); }, [ambOn]);
  useEffect(() => { if (local) save(KEYS.countries, Object.fromEntries(Object.entries(countries).slice(-400))); }, [local, countries]);
  useEffect(() => { if (local) save(KEYS.feats, Object.fromEntries(Object.entries(feats).slice(-300))); }, [local, feats]);
  const [statusErr, setStatusErr] = useState(false);
  useEffect(() => { fetchStatus().then((s) => { setStatus(s); setStatusErr(false); }).catch(() => { setStatus(null); setStatusErr(true); }); }, []);

  // ブラウザの仕様で、音は操作のあとにしか出せない。最初のクリックで準備しておく
  useEffect(() => {
    const prepare = () => engine.ensure();
    window.addEventListener("pointerdown", prepare, { capture: true });
    return () => window.removeEventListener("pointerdown", prepare, { capture: true });
  }, [engine]);

  const toast = (msg: string, ms = 4500) => {
    setAudioMsg(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setAudioMsg(null), ms);
  };
  useEffect(() => { setLibraryErrorHandler((m) => toast(m, 8000)); });

  /** 曲の出身国を覚える（画面の状態と、データベースの両方） */
  const rememberCountries = (tracks: { title: string; artist: string; country?: string }[]) => {
    const add: Record<string, string> = {}, items: { title: string; artist: string; country: string }[] = [];
    for (const t of tracks) {
      if (!hasCountry(t.country)) continue;
      const k = trackKey(t), c = t.country.toUpperCase();
      add[k] = c;
      if (countries[k] !== c) items.push({ title: t.title, artist: t.artist, country: c });
    }
    if (Object.keys(add).length) setCountries((m) => ({ ...m, ...add }));
    void db?.countries(items);
  };

  // 現在の曲・モード・ムード・ジャンルが変わるたびに、推薦をつくり直す
  const currentKey = current ? `${current.artist}::${current.title}` : "";
  useEffect(() => {
    if (!current) return;
    const id = ++reqId.current;
    setLoading(true); setError(null);
    fetchRecommendations(current.artist, current.title, mode, mode === "mood" ? mood : undefined, genre)
      .then((d) => { if (id === reqId.current) { setData(d); setSelected(0); } })
      .catch((e) => { if (id === reqId.current) { setData(null); setError(e.message); } })
      .finally(() => { if (id === reqId.current) setLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentKey, mode, mood, genre]);

  const rawItems = data?.items ?? [];
  const seedFeat = data ? feats[trackKey(data.seed)] : undefined;
  // 曲調に合わせた、ブースの周りの雰囲気。いまの曲のタグ（ムードの割合）と、解析したテンポから決める
  const ambience = useMemo(
    () => (ambOn && data ? pickAmbience(moodVector(data.seed.tags), seedFeat?.bpm) : null),
    [ambOn, data, seedFeat?.bpm],
  );
  // 世界一周ミックス: 出身国を、曲ごとに覚えておき、セットリストの順に並べる
  useEffect(() => {
    if (!data || storage === "loading") return;
    rememberCountries([data.seed, ...data.items.map((r) => r.track)]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, storage]);
  const route = useMemo(() => {
    const out: string[] = [];
    for (const e of setlist) {
      const c = countries[trackKey(e)];
      if (c && out[out.length - 1] !== c) out.push(c);
    }
    return out;
  }, [setlist, countries]);
  const visited = useMemo(() => new Set(route), [route]);
  const worldActive = worldTrip && route.length > 0;

  // 評価（👍/👎）から、重みとアーティストの加減点を学ぶ。評価が3件以上たまったら効かせる
  const profile = useMemo(() => learn(data?.weights ?? [0.45, 0.2, 0.15, 0.2], ratings), [ratings, data?.weights]);
  const personalActive = personalOn && profile.n >= 3;
  // 解析がそろっていれば、BPM・キーの相性も足す（解析の途中で順番が変わらないよう、そろってから）
  const djReady = !!data && !!seedFeat && rawItems.every((r) => !r.track.previewUrl || !!feats[trackKey(r.track)] || failed.current.has(trackKey(r.track)));
  const djActive = djSort && djReady;
  // ルートDJ: ルートが進行中は、おすすめ欄を、ルートの残りの曲に置き換える
  const routeActive = !!routePlan && routePlanPos < routePlan.tracks.length - 1;
  const routeItems = useMemo<Recommendation[]>(() => {
    if (!routePlan || routePlanPos >= routePlan.tracks.length - 1) return [];
    return routePlan.tracks.slice(routePlanPos + 1).map((t, k) => {
      const i = routePlanPos + 1 + k, d = routePlan.dists[i - 1], e = routePlan.energy[i], tg = routePlan.target[i];
      const reasons: Recommendation["reasons"] = [
        { source: "Last.fm", text: `ルートの${i === routePlan.tracks.length - 1 ? "ゴール" : `${i}曲目`}（前の曲との距離 ${d.toFixed(2)}。小さいほどつなぎやすい）` },
        { source: "Last.fm", text: `推定エネルギー ${Math.round(e * 100)}%（目標 ${Math.round(tg * 100)}%）${routePlan.energyKnown[i] ? "" : "。ムードのタグが少なく、当てになりません"}` },
      ];
      if (t.country) reasons.push({ source: "MusicBrainz", text: `活動の拠点: ${countryName(t.country.toUpperCase()) ?? t.country}` });
      return { track: t, score: Math.max(0, 1 - d), parts: { M: Math.max(0, 1 - d), G: Math.max(0, 1 - d), V: Math.max(0, 1 - Math.abs(e - tg)), P: 0.5 }, reasons, discovery: false };
    });
  }, [routePlan, routePlanPos]);
  // ゴールに着いたら、ルートを終える
  useEffect(() => {
    if (routePlan && routePlanPos >= routePlan.tracks.length - 1) {
      toast(`ゴールに着きました。「${routePlan.tracks[0].title}」から${routePlan.tracks.length - 1}曲で「${routePlan.tracks[routePlan.tracks.length - 1].title}」まで、つなぎました`, 9000);
      setRoutePlan(null); setRoutePlanPos(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routePlan, routePlanPos]);
  const toneActive = toneOn && mode === "mood" && !!mood;
  // ニュース見出しの感情分析（辞書方式）: 上位の候補のアーティストについて、最近の話題の温度を調べる（1件ずつ、間をあけて。1時間キャッシュ）
  useEffect(() => {
    if (!data || !toneOn) return;
    const names = [...new Set(data.items.slice(0, 6).map((r) => r.track.artist))].filter((a) => !toneTried.current.has(a.toLowerCase()));
    if (!names.length) return;
    let dead = false;
    (async () => {
      for (const a of names) {
        if (dead) return;
        toneTried.current.add(a.toLowerCase());
        try {
          const r = await fetchNews(a);
          if (dead) return;
          setTones((m) => ({ ...m, [a.toLowerCase()]: { tone: averageTone(r.items.map((i) => i.tone ?? 0)), n: r.items.length } }));
        } catch { /* 取れなければ、補正しない */ }
        await new Promise((ok) => window.setTimeout(ok, 400));
      }
    })();
    return () => { dead = true; };
  }, [data, toneOn]);
  const items = useMemo(() => {
    if (routeActive) return routeItems;
    if (!personalActive && !djActive && !worldActive && !toneActive && !autoDj) return rawItems;
    const base = rawItems.map((r) => ({ ...r, score: personalActive ? personalScore(r, profile) : r.score }));
    const scored = toneActive ? applyTone(base, mood, MOOD_LABEL[mood!], tones) : base;
    const key = (r: Recommendation) => r.score
      + (djActive ? 0.3 * (compat(seedFeat, feats[trackKey(r.track)])?.score ?? 0.4) : 0)
      + (worldActive && hasCountry(r.track.country) && !visited.has(r.track.country.toUpperCase()) ? 0.12 : 0); // まだ行っていない国に加点
    let out = scored.sort((a, b) => key(b) - key(a));
    // AI DJ: 試聴音源があって、まだセットリストにない曲だけから選ぶ
    if (autoDj) { const done = new Set(setlist.map(trackKey)); out = out.filter((r) => !!r.track.previewUrl && !done.has(trackKey(r.track))); }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, personalActive, profile, djActive, feats, worldActive, visited, toneActive, tones, mood, autoDj, setlist.length, routeActive, routeItems]);
  useEffect(() => { setSelected(0); }, [djSort, djReady, personalActive, worldActive]);
  const nextItem: Recommendation | undefined = items[selected];
  const seedFresh = !!data && !!current && data.seed.id === `${current.artist}::${current.title}`.toLowerCase();

  // 推薦された曲の BPM・キーを、試聴音源から順に解析する（バックグラウンド。1曲ずつ）
  useEffect(() => {
    if (!data) return;
    const routeNext = routePlan ? routePlan.tracks.slice(routePlanPos + 1, routePlanPos + 3) : []; // ルートの次の2曲も、解析しておく（オートミックスのため）
    const targets = [data.seed, ...routeNext, ...data.items.map((r) => r.track)]
      .filter((t) => t.previewUrl && (!feats[trackKey(t)] || feats[trackKey(t)].beatOffset === undefined) && !failed.current.has(trackKey(t)));
    if (!targets.length) { setAnalyzing(null); return; }
    let cancelled = false;
    (async () => {
      for (let i = 0; i < targets.length; i++) {
        if (cancelled) return;
        setAnalyzing({ done: i, total: targets.length });
        const t = targets[i];
        try {
          const f = await analyzeUrl(t.previewUrl!);
          if (cancelled) return;
          if (f.bpm) { setFeats((m) => ({ ...m, [trackKey(t)]: f })); void db?.feature(t, f); }
          else failed.current.add(trackKey(t));
        } catch { failed.current.add(trackKey(t)); }
      }
      if (!cancelled) setAnalyzing(null);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, routePlan, routePlanPos]);

  // 「いまの曲」の試聴音源を、いまのデッキに載せて再生する（自分で読み込んだ音源・デモは置き換えない）
  useEffect(() => {
    if (!data || !seedFresh) return;
    const st = engine.decks[active];
    if (st.origin === "file" || st.origin === "demo") return;
    const url = data.seed.previewUrl;
    if (!url) { if (st.origin === "preview") engine.unload(active); return; }
    if (st.origin === "preview" && st.name.includes(data.seed.title)) return; // 検索のときに、すでに載せてある
    engine.loadUrl(active, url, `♪ ${data.seed.title}（試聴30秒）`, true).catch((e) => toast(`試聴音源を読み込めませんでした（${(e as Error).message}）`, 8000));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.seed.id, active, seedFresh]);

  // 「次の候補」の試聴音源を、空いているデッキに載せる（再生はしない。DJのキューと同じ）
  useEffect(() => {
    if (!seedFresh) return;
    const d = (1 - active) as 0 | 1;
    const st = engine.decks[d];
    if (st.origin === "file" || st.origin === "demo") return;
    const url = nextItem?.track.previewUrl;
    if (!url) { if (st.origin === "preview") engine.unload(d); return; }
    engine.loadUrl(d, url, `♪ ${nextItem!.track.title}（試聴30秒）`, false).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextItem?.track.id, active, seedFresh]);

  /* ---------- 曲の選択・つなぐ ---------- */

  const remember = (t: SavedTrack, via: HistoryEntry["via"]) => {
    const e: HistoryEntry = { ...t, at: Date.now(), via };
    setHistory((h) => [e, ...h.filter((x) => trackKey(x) !== trackKey(t))].slice(0, 50));
    void db?.addHistory(e);
  };

  const pick = (t: Cur, deck: 0 | 1 = active, via: HistoryEntry["via"] = "検索", meta?: Pick<SetEntry, "score" | "mode" | "reason">) => {
    engine.ensure();
    if (t.previewUrl && engine.decks[deck].origin !== "file" && engine.decks[deck].origin !== "demo") {
      // 検索結果に試聴音源があれば、推薦を待たずに、すぐ鳴らす
      engine.loadUrl(deck, t.previewUrl, `♪ ${t.title}（試聴30秒）`, true).catch((e) => toast(`試聴音源を読み込めませんでした（${(e as Error).message}）`, 8000));
    } else if (!engine.decks[deck].hasAudio) {
      engine.setPlaying(deck, true); // 音源がないときは、見た目だけ回す
    }
    if (routePlan) { // ルートの次の曲なら進み、それ以外の曲を選んだら、ルートを終える
      const nx = routePlan.tracks[routePlanPos + 1];
      if (nx && trackKey(nx) === trackKey(t)) setRoutePlanPos(routePlanPos + 1);
      else { setRoutePlan(null); setRoutePlanPos(0); toast("ルートから外れたので、ルートDJを終えました"); }
    }
    setCurrent({ title: t.title, artist: t.artist, image: t.image, youtubeUrl: t.youtubeUrl, previewUrl: t.previewUrl, spotifyUrl: t.spotifyUrl });
    setGenre(undefined);
    setResults(null); setQ("");
    remember({ title: t.title, artist: t.artist, image: t.image, youtubeUrl: t.youtubeUrl, at: 0 }, via);
    const entry: SetEntry = { title: t.title, artist: t.artist, image: t.image, youtubeUrl: t.youtubeUrl, at: Date.now(), via, ...meta };
    setSetlist((l) => trackKey(l[l.length - 1] ?? { title: "", artist: "" }) === trackKey(t) ? l : [...l, entry]);
    void db?.addSet(entry); // 直前と同じ曲なら、サーバー側でも足さない
  };

  const nextDeck: Cur | null = nextItem
    ? {
        title: nextItem.track.title, artist: nextItem.track.artist, image: nextItem.track.image,
        youtubeUrl: nextItem.track.youtubeUrl, previewUrl: nextItem.track.previewUrl,
      }
    : null;
  const currentDeck: DeckTrack | null = current ? { ...current, image: data?.seed.image ?? current.image } : null;

  // 次の曲につなぐ: 「次の候補」が載っているデッキが、新しい「いまの曲」になる
  /** 2曲のキー・BPM・タグから、つなぎのフレーズを作る（BPM は、鳴らすときのテンポ） */
  const makeBridge = (a: { tags: Record<string, number> } & { title: string; artist: string }, b: { tags: Record<string, number> } & { title: string; artist: string }, bpm: number) => {
    const fa = feats[trackKey(a)], fb2 = feats[trackKey(b)];
    if (!fa || !fb2) return null;
    const top = (t: { tags: Record<string, number> }) => Object.entries(t.tags).sort((x, y) => y[1] - x[1]).slice(0, 6).map(([n]) => n);
    const plan = planBridge({ tonic: fa.tonic, minor: fa.minor }, { tonic: fb2.tonic, minor: fb2.minor }, bpm, [...top(a), ...top(b)]);
    return { plan, samples: renderBridge(plan) };
  };

  /** 詳細の「つなぎを作る」: いまの曲と、選んでいる候補のあいだのフレーズを作って、鳴らす */
  const composeBridge = (r: Recommendation) => {
    if (!data) return;
    const fa = feats[trackKey(data.seed)];
    if (!fa) { toast("BPM・キーの解析が終わっていません。数秒待ってください"); return; }
    const rate = engine.decks[active].rate > 0.5 ? engine.decks[active].rate : 1;
    const made = makeBridge(data.seed, r.track, fa.bpm * rate);
    if (!made) { toast("この曲はキーを解析できていないため、つなぎを作れません"); return; }
    engine.ensure();
    setBridge({ ...made, id: r.track.id });
    const stop = engine.playBridge(made.samples, 44100, 0.55);
    void stop;
    setBridgePlaying(true);
    window.setTimeout(() => setBridgePlaying(false), (made.samples.length / 44100) * 1000);
  };
  const saveBridge = () => {
    if (!bridge) return;
    const url = URL.createObjectURL(toWav(bridge.samples));
    const a = document.createElement("a");
    a.href = url; a.download = `bridge_${bridge.plan.fromKey}-${bridge.plan.toKey}_${Math.round(bridge.plan.bpm)}bpm.wav`; a.click();
    URL.revokeObjectURL(url);
  };

  const beatInfo = (t?: { title: string; artist: string }) => {
    const f = t ? feats[trackKey(t)] : undefined;
    return f && f.bpm && f.beatOffset !== undefined ? { bpm: f.bpm, offset: f.beatOffset } : null;
  };

  /** 次の曲につなぐ。auto のときは、ビートを合わせた自動ミックス（BPM同期・拍の位置合わせ・ベース交換） */
  const commit = (auto = true, beats = 16) => {
    if (!nextDeck) return;
    const old = active;
    const na = (1 - active) as 0 | 1;
    const meta = nextItem ? {
      score: Math.round(nextItem.score * 100), mode: MODE_LABEL[mode],
      reason: nextItem.reasons[0] ? `${nextItem.reasons[0].source}: ${nextItem.reasons[0].text}` : undefined,
    } : undefined;
    if (auto && autoMix && engine.decks[old].origin === "preview" && engine.decks[na].origin === "preview") { // 自分の音源・デモは、解析したBPMと一致しないので対象外
      const fi = beatInfo(data?.seed), ti = beatInfo(nextItem?.track);
      if (fi && ti) {
        const plan = engine.startAutoMix(old, na, fi, ti, beats);
        if (plan) {
          toast(plan.synced
            ? `オートミックス: ${fi.bpm.toFixed(0)}→${ti.bpm.toFixed(0)} BPM を ${plan.effBpm.toFixed(0)} に合わせ、拍をそろえて16拍でつなぎます（低音は真ん中で交換）`
            : `オートミックス: テンポ差が大きい（${plan.diffPct.toFixed(0)}%）ので、合わせずに16拍でつなぎます`, 8000);
          if (bridgeOn && plan.synced && data && nextItem) {
            const made = makeBridge(data.seed, nextItem.track, plan.effBpm);
            if (made) {
              const delay = (1 - plan.phase) * (60 / plan.effBpm); // 次の拍の頭から始める（拍がそろう）
              engine.playBridge(made.samples, 44100, 0.42, delay);
              toast(`作曲したつなぎも重ねます: ${made.plan.summary}`, 9000);
            }
          }
          setActive(na);
          pick(nextDeck, na, "つなぐ", meta);
          return;
        }
      } else {
        toast("BPM の解析が終わっていないため、ふつうにつなぎます（解析は数秒で終わります）", 5000);
      }
    }
    engine.setPlaying(na, true);
    if (!engine.decks[old].hasAudio) engine.setPlaying(old, false);
    else window.setTimeout(() => { if (engine.decks[old].origin === "preview") engine.setPlaying(old, false); }, 4000);
    setActive(na);
    pick(nextDeck, na, "つなぐ", meta);
  };

  /* ---------- AI DJ（自動で選曲し、ビートを合わせてつなぐ） ---------- */

  const djRef = useRef({ active, nextItem, nextDeck, ready: false, loading, commit });
  djRef.current = { active, nextItem, nextDeck, ready: seedFresh && !loading, loading, commit };
  const startAiDj = () => {
    if (!current) { toast("先に曲を1曲選んでください。そこから AI DJ が続けます"); return; }
    engine.ensure();
    setAutoMix(true); setWorldTrip(true); setDjSort(true);
    djCount.current = 0;
    if (!engine.decks[active].playing) engine.setPlaying(active, true);
    setAutoDj(true);
    toast("AI DJ を始めます。曲の終わりが近づくと、次の曲を選んで、ビートを合わせてつなぎます", 7000);
  };
  const stopAiDj = (msg?: string) => { setAutoDj(false); setDjInfo(null); if (msg) toast(msg, 7000); };
  useEffect(() => {
    if (!autoDj) return;
    let idle = 0;
    const id = window.setInterval(() => {
      const r = djRef.current, d = engine.decks[r.active];
      if (engine.mixing || !r.ready) return;
      if (djCount.current >= DJ_MAX) { stopAiDj(`AI DJ: ${DJ_MAX}曲つないだので終わります。セットリストを見てください`); return; }
      if (!r.nextItem || !r.nextDeck) { if (++idle > 20) stopAiDj("AI DJ: 次の候補（試聴できる曲）が見つからないので止めます"); return; }
      idle = 0;
      if (!d.hasAudio || !d.playing || d.duration <= 0) { const cnt = djCount.current; setDjInfo((p) => (p && p.count === cnt && p.left === null ? p : { count: cnt, left: null })); return; }
      const bpm = feats[trackKey(data?.seed ?? { title: "", artist: "" })]?.bpm ?? 120;
      const dec = decideMix({ duration: d.duration, pos: d.pos, rate: d.rate, bpm }); // 判定は src/audio/aidj.ts（テストあり）
      const wait = Math.ceil(dec.wait), cnt = djCount.current;
      setDjInfo((p) => (p && p.count === cnt && p.left === wait ? p : { count: cnt, left: wait }));
      const nd = engine.decks[1 - r.active];
      if (dec.mix && nd.hasAudio) { djCount.current += 1; r.commit(true, dec.beats); }
    }, 400);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoDj, engine, feats, data]);

  // 手動でクロスフェーダーを動かしたり、デッキを止めたりしたら、AI DJ は止まらず待つだけ（もう一度「AI DJ」を押せば止められる）

  // セットリストの図に使う点（BPM・キーが分かる曲だけ）
  const chartPoints = useMemo<ChartPoint[]>(() => {
    const out: ChartPoint[] = [];
    let prev: Feature | undefined;
    setlist.forEach((e, i) => {
      const f = feats[trackKey(e)];
      if (!f || !f.bpm) return;
      out.push({ n: i + 1, title: e.title, bpm: Math.round(f.bpm), camelot: f.camelot, link: prev ? (compat(prev, f)?.score ?? null) : null });
      prev = f;
    });
    return out;
  }, [setlist, feats]);

  const trackA = active === 0 ? currentDeck : nextDeck;
  const trackB = active === 1 ? currentDeck : nextDeck;

  /* ---------- 検索 ---------- */

  const onSearch = async (e: FormEvent) => {
    e.preventDefault();
    if (!q.trim()) return;
    setSearching(true);
    try { setResults((await searchTracks(q)).items); }
    catch (err) { setError((err as Error).message); }
    finally { setSearching(false); }
  };

  /* ---------- 音源の読み込み ---------- */

  const openLoad = (deck: 0 | 1) => { loadTarget.current = deck; fileRef.current?.click(); };
  const loadFile = async (deck: 0 | 1, file: File) => {
    const name = deck === 0 ? "A" : "B";
    toast(`DECK ${name} に読み込み中…`, 8000);
    try {
      await engine.load(deck, file);
      if (!engine.audible) engine.setPlaying(deck, true); // ほかに鳴っていなければ、すぐ再生する
      toast(`DECK ${name}: ${file.name}${engine.decks[deck].playing ? "（再生中）" : "（PLAY で再生）"}`);
    } catch {
      toast("この音源は読み込めませんでした。mp3・wav・m4a などで試してください。");
    }
  };
  const onDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (!file) return;
    const r = e.currentTarget.getBoundingClientRect();
    void loadFile(e.clientX < r.left + r.width / 2 ? 0 : 1, file); // 画面の左半分 = DECK A、右半分 = DECK B
  };
  const loadDemo = async () => {
    toast("デモ音源を作っています…", 8000);
    try {
      await Promise.all([engine.loadDemo(0), engine.loadDemo(1)]);
      engine.setPlaying(0, true); engine.setPlaying(1, false);
      toast("デモ音源: DECK A を再生中。B は、クロスフェーダーを右へ動かすと聞こえます", 7000);
    } catch {
      toast("デモ音源を作れませんでした");
    }
  };

  /* ---------- 試聴（ミキサーを通さず、すぐ聴く） ---------- */

  const auditionStop = useRef<(() => void) | null>(null);

  const audition = async (t: { previewUrl?: string; title: string; artist: string; youtubeUrl?: string; spotifyUrl?: string }) => {
    const key = trackKey(t);
    if (auditioning === key) { auditionStop.current?.(); setAuditioning(null); return; }
    auditionStop.current?.();
    if (!t.previewUrl) { toast("この曲の試聴音源は見つかりませんでした。MV / Spotify のパネルを開きます。"); openMv(t); return; }
    try {
      // 1. 音源を取る（サーバーが Apple から中継したもの）
      const r = await fetch(t.previewUrl);
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(`試聴音源を取得できませんでした (${r.status}) ${j.error ?? ""}${DEV ? "。/api/selftest で確認してください" : ""}`);
      }
      const data = await r.arrayBuffer();
      // 2. Web Audio で解凍して鳴らす（<audio> のコーデック判定に頼らない。DJデッキと同じ方法）
      const ctx = new AudioContext();
      await ctx.resume();
      const buf = await ctx.decodeAudioData(data.slice(0));
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      let stopped = false;
      const stop = () => { if (stopped) return; stopped = true; try { src.stop(); } catch { /* 既に止まっている */ } void ctx.close(); };
      src.onended = () => { stop(); setAuditioning((k) => (k === key ? null : k)); };
      auditionStop.current = stop;
      src.start();
      setAuditioning(key);
    } catch (err) {
      const e = err as Error;
      toast(`試聴を再生できませんでした: ${e.message || e.name}。代わりに MV / Spotify のパネルを開きます`, 8000);
      openMv(t);
    }
  };

  /* ---------- お気に入り・評価・MV ---------- */

  const isFav = (t: { title: string; artist: string }) => favorites.some((f) => trackKey(f) === trackKey(t));
  const toggleFav = (t: { title: string; artist: string; image?: string; youtubeUrl?: string }) => {
    if (isFav(t)) {
      setFavorites((fs) => fs.filter((f) => trackKey(f) !== trackKey(t)));
      void db?.removeFavorite(t);
    } else {
      const f: SavedTrack = { title: t.title, artist: t.artist, image: t.image, youtubeUrl: t.youtubeUrl, at: Date.now() };
      setFavorites((fs) => [f, ...fs.filter((x) => trackKey(x) !== trackKey(t))]);
      void db?.addFavorite(f);
    }
  };

  const ratingOf = (t: { title: string; artist: string }) =>
    ratings.find((r) => trackKey(r) === trackKey(t) && !!current && trackKey({ title: r.seedTitle, artist: r.seedArtist }) === currentKey.toLowerCase())?.rating;
  const rate = (r: Recommendation, value: Rating) => {
    if (!current) return;
    const key = trackKey(r.track), seedKey = currentKey.toLowerCase();
    const same = (x: RatingEntry) => trackKey(x) === key && trackKey({ title: x.seedTitle, artist: x.seedArtist }) === seedKey;
    const entry: RatingEntry = {
      title: r.track.title, artist: r.track.artist, image: r.track.image, at: Date.now(),
      seedTitle: current.title, seedArtist: current.artist, mode: MODE_LABEL[mode], rating: value, parts: r.parts,
    };
    const cancel = ratings.find(same)?.rating === value; // 同じ評価をもう一度押すと取り消し
    setRatings((rs) => {
      const old = rs.find(same);
      const rest = rs.filter((x) => !same(x));
      return old?.rating === value ? rest : [entry, ...rest];
    });
    void (cancel ? db?.unrate(r.track, current) : db?.rate(entry));
  };

  /** MV・曲を聴くパネルを開く。YouTube の動画か Spotify の埋め込みがあればそれを出し、なければ YouTube の検索を開く */
  const openMv = (t: { youtubeUrl?: string; spotifyUrl?: string; title: string; artist?: string }) => {
    const id = youtubeId(t.youtubeUrl) ?? "";
    const sp = t.spotifyUrl?.match(/track\/([A-Za-z0-9]+)/)?.[1];
    if (id || sp) { setMv({ id, sp, title: t.title, tab: id ? "yt" : "sp" }); return; }
    window.open(`https://www.youtube.com/results?search_query=${encodeURIComponent(`${t.artist ?? ""} ${t.title} official`)}`, "_blank", "noreferrer");
  };

  /** 音の診断: 試聴音源が鳴るまでの各段階を調べて、画面に出す（鳴れば、実際に音も出る） */
  const diagnose = async () => {
    const log: string[] = [];
    const show = () => setDiag([...log]);
    const add = (m: string) => { log.push(m); show(); };
    add("1. サーバーに接続…");
    try {
      const st = await (await fetch("/api/selftest")).json();
      add(`   サーバー版 ${st.version} / キー Last.fm:${st.keys.lastfm ? "OK" : "なし"} YouTube:${st.keys.youtube ? "OK" : "なし"} Spotify:${st.keys.spotify ? "OK" : "なし"}`);
      if (st.error) { add(`✗ 2. iTunes に接続できません: ${st.error}`); add("  → 学校・会社のWi-Fi、VPN、セキュリティソフトが原因のことが多いです。スマホのテザリングで試してください。"); return; }
      if (!st.itunesSearch?.ok) { add("✗ 2. iTunes で曲が見つかりません"); return; }
      add(`✓ 2. iTunes 検索 OK（${st.itunesSearch.ms}ms）`);
      if (!st.previewFetch?.ok) { add("✗ 3. 試聴音源をサーバーが取れません"); return; }
      add(`✓ 3. サーバーが試聴音源を取得 OK（${Math.round(st.previewFetch.bytes / 1024)}KB, ${st.previewFetch.contentType}）`);
      const r = await fetch(st.itunesSearch.previewUrl);
      if (!r.ok) { add(`✗ 4. ブラウザが音源を受け取れません (HTTP ${r.status})`); return; }
      const data = await r.arrayBuffer();
      add(`✓ 4. ブラウザが音源を受信 OK（${Math.round(data.byteLength / 1024)}KB）`);
      const ctx = new AudioContext();
      await ctx.resume();
      add(`   AudioContext の状態: ${ctx.state}`);
      const buf = await ctx.decodeAudioData(data.slice(0));
      add(`✓ 5. 音の解凍 OK（${buf.duration.toFixed(1)}秒）→ 3秒だけ鳴らします。音量を確認してください`);
      const src = ctx.createBufferSource();
      src.buffer = buf; src.connect(ctx.destination); src.start(); src.stop(ctx.currentTime + 3);
      src.onended = () => { void ctx.close(); add("✓ 6. 再生しました。聞こえなければ、PCの音量・出力先（スピーカー/ヘッドホン）を確認してください"); };
    } catch (e) {
      add(`✗ 失敗: ${(e as Error).message || e}`);
    }
  };

  /** 次のデッキのテンポを、いまの曲に合わせる（ピッチフェーダーの範囲 ±8% で足りるときだけ） */
  const syncBpm = () => {
    const cur = feats[trackKey(data?.seed ?? { title: "", artist: "" })];
    const nx = nextItem ? feats[trackKey(nextItem.track)] : undefined;
    if (!cur || !nx) { toast("BPM の解析が終わっていません"); return; }
    const curNow = cur.bpm * (1 + engine.decks[active].pitch * PITCH_RANGE);
    let ratio = curNow / nx.bpm;
    while (ratio > 1.41) ratio /= 2; // 倍・半分のテンポは、同じ拍として扱う
    while (ratio < 0.71) ratio *= 2;
    const v = (ratio - 1) / PITCH_RANGE;
    const nd = (1 - active) as 0 | 1;
    if (Math.abs(v) > 1) { toast(`テンポ差が大きく、ピッチ ±8% では合いません（${cur.bpm.toFixed(0)} → ${nx.bpm.toFixed(0)} BPM）`, 6000); return; }
    engine.setPitch(nd, v);
    toast(`DECK ${nd === 0 ? "A" : "B"} のピッチを ${((ratio - 1) * 100).toFixed(1)}% にして、${curNow.toFixed(0)} BPM に合わせました`, 6000);
  };

  const fb = (t: { title: string; artist: string }) => {
    const f = feats[trackKey(t)];
    return f ? { bpm: Math.round(f.bpm), key: f.camelot, name: f.keyName } : null;
  };
  const exportSetlist = () =>
    downloadCsv("mix-discovery-setlist.csv", [["順番", "曲名", "アーティスト", "BPM(推定)", "キー(Camelot)", "つなぎ方", "推薦スコア", "推薦方式", "推薦理由", "ミックス相性"],
      ...setlist.map((e, i) => {
        const f = feats[trackKey(e)], pf = i > 0 ? feats[trackKey(setlist[i - 1])] : undefined;
        return [i + 1, e.title, e.artist, f ? Math.round(f.bpm) : "", f?.camelot ?? "", e.via, e.score ?? "", e.mode ?? "", e.reason ?? "", compat(pf, f)?.text ?? ""];
      })]);
  const copySetlist = async () => {
    const text = setlist.map((e, i) => `${i + 1}. ${e.artist} - ${e.title}`).join("\n");
    try { await navigator.clipboard.writeText(text); toast("セットリストをコピーしました"); }
    catch { toast("コピーできませんでした。CSV で保存してください"); }
  };

  const exportHistory = () =>
    downloadCsv("mix-discovery-history.csv", [["日時", "選び方", "曲名", "アーティスト"],
      ...history.map((h) => [new Date(h.at).toLocaleString("ja-JP"), h.via, h.title, h.artist])]);
  const exportRatings = () =>
    downloadCsv("mix-discovery-ratings.csv", [["日時", "起点の曲", "起点のアーティスト", "推薦方式", "推薦された曲", "アーティスト", "評価(1=合う/-1=合わない)"],
      ...ratings.map((r) => [new Date(r.at).toLocaleString("ja-JP"), r.seedTitle, r.seedArtist, r.mode, r.title, r.artist, r.rating])]);

  // いまの曲のアーティストの最新ニュース（RSS フィード）
  const newsArtist = current?.artist;
  useEffect(() => {
    if (!newsArtist) { setNews(null); setNewsState("idle"); return; }
    let dead = false;
    setNewsState("loading");
    fetchNews(newsArtist)
      .then((r) => { if (!dead) { setNews(r.items); setNewsState("idle"); } })
      .catch(() => { if (!dead) { setNews(null); setNewsState("error"); } });
    return () => { dead = true; };
  }, [newsArtist]);

  /** 推薦理由を、生成AI（Gemini）に文章にしてもらう */
  const explainWithAi = async (r: Recommendation) => {
    if (!data) return;
    const key = r.track.id;
    setExplaining(key);
    const top = (t: { tags: Record<string, number> }) => Object.entries(t.tags).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n]) => n);
    const c = compat(seedFeat, feats[trackKey(r.track)]);
    try {
      const text = await fetchExplain({
        seed: { title: data.seed.title, artist: data.seed.artist, tags: top(data.seed), genres: data.seed.genres.slice(0, 4) },
        next: { title: r.track.title, artist: r.track.artist, tags: top(r.track), genres: r.track.genres.slice(0, 4) },
        mode: MODE_LABEL[mode], score: Math.round(r.score * 100),
        reasons: r.reasons.map((x) => `${x.source}: ${x.text}`),
        mix: c?.text,
      });
      setExplains((m) => ({ ...m, [key]: text }));
    } catch (e) {
      toast(`AI解説を作れませんでした: ${(e as Error).message}`, 8000);
    } finally { setExplaining(null); }
  };

  // キーボード操作（入力欄にいるときは働かない）
  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandler.current = (e) => {
    const el = e.target as HTMLElement | null;
    if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) {
      if (e.key === "Escape" && el === searchRef.current) { setResults(null); el.blur(); }
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || compareOpen || routeOpen) return;
    // 曲がなくても働くキー
    if (e.key === "Escape") {
      if (helpOpen) setHelpOpen(false);
      else if (tuneOpen) setTuneOpen(false);
      else if (diag) setDiag(null);
      else if (mv) setMv(null);
      else if (results) setResults(null);
      else return;
      e.preventDefault(); return;
    }
    if (e.key === "?") { setHelpOpen((v) => !v); e.preventDefault(); return; }
    if (e.key === "/") { searchRef.current?.focus(); e.preventDefault(); return; }
    if (e.key === " " && el?.tagName !== "BUTTON") { // ボタンにフォーカスがあるときの Space は、そのボタンを押す動きのまま
      engine.ensure();
      const d = engine.decks[active];
      if (!d.hasAudio) { toast("いまのデッキに音源がありません。曲を選ぶか、「音源」メニューから読み込んでください"); }
      else engine.setPlaying(active, !d.playing);
      e.preventDefault(); return;
    }
    if (!items.length) return;
    const it = items[selected];
    switch (e.key.toLowerCase()) {
      case "arrowdown": case "j": setSelected((i) => Math.min(items.length - 1, i + 1)); break;
      case "arrowup": case "k": setSelected((i) => Math.max(0, i - 1)); break;
      case "c": commit(); break;
      case "p": if (it) void audition(it.track); break;
      case "m": if (it) openMv(it.track); break;
      case "f": if (it) toggleFav(it.track); break;
      case "s": syncBpm(); break;
      default: return;
    }
    e.preventDefault();
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyHandler.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  // ブラウザのタブに、いまの曲を出す（ほかのタブを見ていても、何が流れているか分かる）
  useEffect(() => {
    document.title = current ? `♪ ${current.title} — ${current.artist} | MIX DISCOVERY` : "MIX DISCOVERY";
  }, [current]);

  // ジャケットの色を、画面の差し色にする（取れなければ、もとの色のまま）
  const jacket = data?.seed.image ?? current?.image;
  const [accent, setAccent] = useState<string | null>(null);
  useEffect(() => {
    if (!jacket) { setAccent(null); return; }
    let dead = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const c = document.createElement("canvas"); c.width = c.height = 24;
        const g = c.getContext("2d")!; g.drawImage(img, 0, 0, 24, 24);
        const px = g.getImageData(0, 0, 24, 24).data;
        let best = { sat: 0, r: 0, g: 0, b: 0 };
        for (let i = 0; i < px.length; i += 4) {
          const r = px[i], gg = px[i + 1], b = px[i + 2];
          const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
          const sat = (mx - mn) * (mx > 60 ? 1 : 0.3); // 彩度の高い色を選ぶ（暗すぎる色は除く）
          if (sat > best.sat) best = { sat, r, g: gg, b };
        }
        if (best.sat < 40 || dead) { if (!dead) setAccent(null); return; }
        // 明るさをそろえて、暗い背景でも読めるようにする
        const f = 190 / Math.max(best.r, best.g, best.b, 1);
        const cl = (v: number) => Math.min(255, Math.round(v * Math.max(f, 1)));
        setAccent(`rgb(${cl(best.r)}, ${cl(best.g)}, ${cl(best.b)})`);
      } catch { if (!dead) setAccent(null); }
    };
    img.onerror = () => { if (!dead) setAccent(null); };
    img.src = jacket;
    return () => { dead = true; };
  }, [jacket]);

  const w = data?.weights;

  return (
    <div className="app" style={{ ...(accent ? { "--mag": accent } : {}), ...(ambience && ambience.id !== "neutral" ? { "--amb": ambience.css } : {}) } as CSSProperties}>
      <main className="stage" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
        <DjBooth
          trackA={trackA} trackB={trackB} active={active} engine={engine}
          mode={mode} onModeChange={setMode} onCommit={() => commit(false)} onRequestLoad={openLoad}
          lightStyle={lightStyle} lightTune={tune} tour={tour} ambience={ambience}
          nextScore={nextItem ? Math.round(nextItem.score * 100) : undefined}
          nextReason={nextItem?.reasons[0] ? `${nextItem.reasons[0].source}: ${nextItem.reasons[0].text}` : undefined}
        />
        {tuneOpen && (
          <div className="tunepanel" role="group" aria-label="照明の調整">
            <label>明るさ <input type="range" min={0} max={200} step={5} value={Math.round(tune.bright * 100)} onChange={(e) => setTune((t) => normTune({ ...t, bright: Number(e.target.value) / 100 }))} /><output>{Math.round(tune.bright * 100)}%</output></label>
            <label>動きの速さ <input type="range" min={0} max={200} step={5} value={Math.round(tune.speed * 100)} onChange={(e) => setTune((t) => normTune({ ...t, speed: Number(e.target.value) / 100 }))} /><output>{Math.round(tune.speed * 100)}%</output></label>
            <label>色のずらし <input type="range" min={0} max={359} step={5} value={tune.hue} onChange={(e) => setTune((t) => normTune({ ...t, hue: Number(e.target.value) }))} className="huerange" /><output>{Math.round(tune.hue)}°</output></label>
            <div className="tunebtns"><button className="ghost" onClick={() => setTune(DEFAULT_TUNE)}>もとに戻す</button><button className="ghost" onClick={() => setTuneOpen(false)}>閉じる</button></div>
          </div>
        )}
        <div className="stage-right">
        <div className="stage-tools" role="toolbar" aria-label="DJブースの操作">
          <button aria-pressed={autoDj} className={autoDj ? "active aidj" : "aidj"} onClick={() => (autoDj ? stopAiDj("AI DJ を止めました") : startAiDj())} title="選曲から、ビートを合わせたつなぎまで、自動で8曲つなぐ">{autoDj ? "■ AI DJ を止める" : "▶ AI DJ"}</button>
          <button aria-pressed={autoMix} className={autoMix ? "active" : ""} onClick={() => setAutoMix((v) => !v)} title="「つなぐ」で、BPM同期・拍合わせ・ベース交換を自動で行う">オートミックス</button>
          <button aria-pressed={bridgeOn} className={bridgeOn ? "active" : ""} onClick={() => setBridgeOn((v) => !v)} title="オートミックスのとき、2曲のキー・BPM・タグから作曲したつなぎのフレーズを重ねる">作曲ブリッジ</button>
          <button disabled={!current} title="いまの曲の MV / Spotify を開く（M キーは、選んでいる推薦曲）" onClick={() => current && openMv({
            title: current.title, artist: current.artist,
            youtubeUrl: data?.seed.youtubeUrl ?? current.youtubeUrl, spotifyUrl: data?.seed.spotifyUrl ?? current.spotifyUrl,
          })}>MV</button>
          <Menu label="音源" title="手元の音声ファイル・デモ音源をデッキに読み込む">
            <button role="menuitem" onClick={() => openLoad(0)}>ファイルを DECK A に読み込む…</button>
            <button role="menuitem" onClick={() => openLoad(1)}>ファイルを DECK B に読み込む…</button>
            <button role="menuitem" onClick={() => void loadDemo()}>デモ音源を両方のデッキに載せる</button>
            <p className="menu-note">mp3・wav・m4a など。ファイルを画面の左半分（A）・右半分（B）にドロップしても読み込めます。</p>
          </Menu>
          <Menu label="表示" title="照明・雰囲気・地球儀・カメラ" closeOnClick={false}>
            <label className="menu-row" title={LIGHT_STYLES.find((x) => x.id === lightStyle)?.hint}>
              照明
              <select value={lightStyle} onChange={(e) => setLightStyle(e.target.value as LightStyle)} aria-label="照明の種類">
                {LIGHT_STYLES.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
              </select>
            </label>
            <label className="menu-row" title="曲のタグ（ムード）とテンポに合わせて、ブースの色・霧・動きの速さを変える">
              雰囲気
              <select value={ambOn ? "auto" : "off"} onChange={(e) => setAmbOn(e.target.value === "auto")} aria-label="曲調に合わせた雰囲気">
                <option value="auto">曲に合わせる</option>
                <option value="off">標準</option>
              </select>
            </label>
            <button role="menuitemcheckbox" aria-checked={tuneOpen} onClick={() => setTuneOpen((v) => !v)}>{tuneOpen ? "✓ " : ""}照明の調整パネル</button>
            <button role="menuitemcheckbox" aria-checked={globeOn} onClick={() => setGlobeOn((v) => !v)}>{globeOn ? "✓ " : ""}地球儀（世界一周ミックス）</button>
            <button role="menuitemcheckbox" aria-checked={tour} onClick={() => setTour((v) => !v)}>{tour ? "✓ " : ""}カメラツアー</button>
          </Menu>
          <Menu label="ヘルプ" title="キーボード操作・音が出ないとき">
            <button role="menuitem" onClick={() => setHelpOpen(true)}>キーボード操作の一覧（?）</button>
            <button role="menuitem" onClick={() => void diagnose()}>音の診断（音が出ないとき）</button>
          </Menu>
        </div>
        {ambience && ambience.id !== "neutral" && (
          <span className="ambchip" style={{ "--c": ambience.css } as CSSProperties} title={`いまの曲のタグから、「${ambience.label}」の雰囲気にしています（動きの速さ ×${ambience.speed.toFixed(2)}）。「表示」メニューで標準に戻せます`}>{ambience.label}</span>
        )}
        {globeOn && <Globe beat={engine} route={route} next={hasCountry(nextItem?.track.country) ? nextItem!.track.country!.toUpperCase() : undefined} />}
        </div>
        <Spectrum engine={engine} />
        <input ref={fileRef} type="file" accept="audio/*" hidden
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void loadFile(loadTarget.current, f); e.target.value = ""; }} />
        {autoDj && (
          <div className="aidj-bar" role="status">
            <b>AI DJ</b> つないだ {Math.min(djInfo?.count ?? 0, DJ_MAX)}/{DJ_MAX}曲
            {nextItem && <span>　次: <strong>{nextItem.track.title}</strong> / {nextItem.track.artist}{hasCountry(nextItem.track.country) ? `（${countryName(nextItem.track.country!.toUpperCase()) ?? nextItem.track.country}）` : ""}</span>}
            {djInfo?.left != null && <span>　ミックスまで あと {djInfo.left} 秒</span>}
            {nextItem?.reasons[0] && <small>{nextItem.reasons[0].source}: {nextItem.reasons[0].text}</small>}
          </div>
        )}
        {audioMsg && <div className="toast" role="status">{audioMsg}</div>}
        {mv && (
          <div className="mvpanel">
            <div className="mvbar">
              <span>▶ {mv.title}</span>
              {mv.id && <button className={mv.tab === "yt" ? "on" : ""} onClick={() => setMv({ ...mv, tab: "yt" })}>MV</button>}
              {mv.sp && <button className={mv.tab === "sp" ? "on" : ""} onClick={() => setMv({ ...mv, tab: "sp" })}>Spotify</button>}
              <a href={mv.tab === "sp" && mv.sp ? `https://open.spotify.com/track/${mv.sp}` : `https://www.youtube.com/watch?v=${mv.id}`} target="_blank" rel="noreferrer">開く↗</a>
              <button onClick={() => setMv(null)} aria-label="閉じる">×</button>
            </div>
            {mv.tab === "sp" && mv.sp ? (
              <iframe key="sp" title={`${mv.title} (Spotify)`} src={`https://open.spotify.com/embed/track/${mv.sp}`}
                style={{ aspectRatio: "auto", height: 152 }} allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" />
            ) : (
              <iframe key="yt" title={`${mv.title} のMV`} src={`https://www.youtube.com/embed/${mv.id}?autoplay=1&rel=0`}
                referrerPolicy="strict-origin-when-cross-origin"
                allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
            )}
            {mv.tab === "yt" && <p className="mvnote">「再生できません」と出る動画は、公開側が埋め込みを禁止しています。右上の「開く↗」で YouTube で見てください。</p>}
          </div>
        )}
        {diag && (
          <div className="diagpanel" role="status">
            <div className="mvbar"><span>音の診断</span><button onClick={() => setDiag(null)} aria-label="閉じる">×</button></div>
            <pre>{diag.join("\n")}</pre>
          </div>
        )}
        {helpOpen && (
          <div className="diagpanel helppanel" role="dialog" aria-label="キーボード操作">
            <div className="mvbar"><span>キーボード操作</span><button onClick={() => setHelpOpen(false)} aria-label="閉じる">×</button></div>
            <dl>
              {SHORTCUTS.map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}
            </dl>
            <p className="mvnote">マウス: レコード盤をドラッグでスクラッチ、つまみ・フェーダーは上下（左右）にドラッグ、ダブルクリックで初期値。何もない所をドラッグでカメラを回し、ホイールでズーム。入力欄にいるあいだは、キー操作は働きません。</p>
          </div>
        )}
        <div className="deckcap a">
          <span className="cap-label">DECK A · {active === 0 ? "いまの曲" : "次の候補"}</span>
          <strong>{trackA?.title ?? (active === 0 ? "曲を選んでください" : "—")}</strong>
          <span>{trackA?.artist ?? (active === 0 ? "右の検索から、ターンテーブルに載せます" : loading ? "探しています…" : "")}</span>
        </div>
        <div className="deckcap b">
          <span className="cap-label">DECK B · {active === 1 ? "いまの曲" : "次の候補"}</span>
          <strong>{trackB?.title ?? "—"}</strong>
          <span>{trackB?.artist ?? (active === 0 && loading ? "探しています…" : "")}</span>
        </div>
        {!current && (
          <div className="invite">
            <p>最初の1曲を選ぶと、その曲が流れて、次につなぐ曲が空いているターンテーブルに現れます。</p>
            <div className="quick">
              {QUICK.map((t) => (
                <button key={t.title} onClick={() => pick(t)}>{t.artist} — {t.title}</button>
              ))}
            </div>
          </div>
        )}
      </main>

      <aside className="side">
        <header>
          <h1>MIX DISCOVERY</h1>
          <p className="tagline">好きな音楽の、その先へ。<span className="ver">v{APP_VERSION}</span></p>
          {status && status.version !== APP_VERSION && (
            <p className="error" role="alert">
              {DEV
                ? `サーバーが古いままです（画面 ${APP_VERSION} / サーバー ${status.version ?? "旧版"}）。ターミナルで Ctrl+C を押して止め、もう一度 npm run dev を実行してください。`
                : "アプリが更新されました。ページを再読み込みしてください。"}
            </p>
          )}
          {statusErr && <p className="error" role="alert">サーバーに接続できません。{DEV ? "ターミナルで npm run dev が動いているか確認してください。" : "しばらくしてから、ページを再読み込みしてください。"}</p>}
          {status?.env?.hint && (DEV
            ? <p className="warn" role="status">APIキーを読み込めていません。{status.env.hint}</p>
            : !status.lastfm && <p className="warn" role="status">一部の音楽情報サービスにつながっていないため、推薦はサンプルの曲から行います。</p>)}
          {status && (
            <ul className="sources" aria-label="使っている情報資源">
              {(["spotify", "lastfm", "musicbrainz", "youtube", "gemini"] as const).map((k) => (
                <li key={k} className={status[k] ? "on" : "off"} title={status[k] ? "使えます" : k === "gemini" ? "任意です。GEMINI_API_KEY を書くと、推薦理由のAI解説が使えます" : "APIキーが未設定です"}>
                  {{ spotify: "Spotify", lastfm: "Last.fm", musicbrainz: "MusicBrainz", youtube: "YouTube", gemini: "Gemini" }[k]}
                </li>
              ))}
              <li className="on" title="キー不要。アーティストの最新ニュース（RSS）に使います">ニュースRSS</li>
              <li className={status.java ? "on" : "off"} title={status.java ? "Java が動いています。ニュースの感情分析とルート探索を Java で計算します" : "Java が使えないため、ニュースの感情分析とルート探索は TypeScript 版で動いています（JDK 17 以上を入れると Java で動きます）"}>Java</li>
              <li className="on" title="キー不要。ジャケット・試聴音源に使います">iTunes</li>
            </ul>
          )}
        </header>

        <form className="search" onSubmit={onSearch}>
          <input ref={searchRef} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="曲名・アーティスト名で検索" title="/ キーでも、ここに移動できます" aria-label="曲を検索" autoComplete="off" />
          <button disabled={searching}>{searching ? "…" : "検索"}</button>
        </form>
        {results && (
          <ul className="results">
            {results.length === 0 && <li className="muted">見つかりませんでした。別の言葉で試してください。</li>}
            {results.map((r, i) => (
              <li key={i}>
                <button onClick={() => pick(r)}>
                  <Thumb src={r.image} seed={r.title} />
                  <span><strong>{r.title}</strong><small>{r.artist}</small></span>
                </button>
              </li>
            ))}
          </ul>
        )}

        {current && (
          <div className="nowbar">
            <Thumb src={currentDeck?.image} seed={current.title} />
            <span className="meta"><small>いまの曲</small><strong>{current.title}</strong><small>{current.artist}</small></span>
            <button className={"star" + (isFav(current) ? " on" : "")} aria-pressed={isFav(current)}
              aria-label={isFav(current) ? "お気に入りから外す" : "お気に入りに登録"} onClick={() => toggleFav({ ...current, image: currentDeck?.image })}>
              {isFav(current) ? "★" : "☆"}
            </button>
          </div>
        )}

        <section aria-label="選曲モード">
          <div className="seg" role="group">
            {MODES.map((m) => (
              <button key={m} className={m === mode ? "active" : ""} aria-pressed={m === mode} onClick={() => setMode(m)}>
                {MODE_LABEL[m]}
              </button>
            ))}
          </div>
          <p className="help">{MODE_HELP[mode]}</p>
          {mode === "mood" && (
            <div className="chips" role="group" aria-label="ムード">
              {MOODS.map((m) => (
                <button key={m} className={m === mood ? "active" : ""} aria-pressed={m === mood}
                  onClick={() => setMood(m === mood ? undefined : m)}>{MOOD_LABEL[m]}</button>
              ))}
            </div>
          )}
          {data && data.genreOptions.length > 0 && (
            <div className="chips genre" role="group" aria-label="ジャンル指定">
              <span className="chips-label">ジャンル指定</span>
              {data.genreOptions.map((g) => (
                <button key={g} className={g === genre ? "active" : ""} aria-pressed={g === genre}
                  onClick={() => setGenre(g === genre ? undefined : g)}>{g}</button>
              ))}
            </div>
          )}
          <button className="ghost wide" disabled={!current} onClick={() => setCompareOpen(true)}>推薦方式のA/B比較を開く</button>
          <button className="ghost wide" disabled={!current} onClick={() => setRouteOpen(true)} title="ゴールの曲を決めて、そこまで少しずつ変わる曲の道を作る">🧭 ルートDJ（ゴールの曲まで、橋を架ける）</button>
          <label className="djsort">
            <input type="checkbox" checked={personalOn} onChange={(e) => setPersonalOn(e.target.checked)} />
            あなたの好みに合わせる
            <small>
              {profile.n < 3
                ? `（👍/👎 を3件つけると働きます。いま${profile.n}件）`
                : `（評価${profile.n}件から学習：類似${Math.round(profile.weights[0] * 100)}・ジャンル${Math.round(profile.weights[1] * 100)}・雰囲気${Math.round(profile.weights[2] * 100)}・人気${Math.round(profile.weights[3] * 100)}%）`}
            </small>
          </label>
          <label className="djsort">
            <input type="checkbox" checked={worldTrip} onChange={(e) => setWorldTrip(e.target.checked)} />
            世界一周を優先（まだ行っていない国の曲を上に）
            {route.length > 0 && <small>訪れた国 {visited.size}</small>}
          </label>
          <label className="djsort">
            <input type="checkbox" checked={toneOn} onChange={(e) => setToneOn(e.target.checked)} />
            話題の明るさでムードを補正（ニュースの感情分析）
            <small>{mode === "mood" && mood ? "（上位6組のニュースを調べ、最大±6点まで補正）" : "（「雰囲気を変える」でムードを選ぶと働きます）"}</small>
          </label>
          <label className="djsort">
            <input type="checkbox" checked={djSort} onChange={(e) => setDjSort(e.target.checked)} />
            BPM・キーが合う曲を優先（DJミックス向け）
            {analyzing && <small>解析中 {analyzing.done}/{analyzing.total}…</small>}
            {!analyzing && djSort && data && !djReady && <small>一部の曲は解析できませんでした</small>}
          </label>
        </section>

        {routePlan && routeActive && <RoutePlan route={routePlan} pos={routePlanPos} onCancel={() => { setRoutePlan(null); setRoutePlanPos(0); toast("ルートDJを終えました"); }} />}
        <section className="recs" aria-label="推薦された曲" aria-busy={loading}>
          {error && (
            <p className="error" role="alert">
              {error}
              <small>{/fetch|network|Failed|502|接続/i.test(error)
                ? DEV
                  ? " サーバーに届いていないか、外部サービスが応答していません。ターミナルの npm run dev が動いているか、少し待ってからもう一度試してください。"
                  : " 音楽情報サービスが応答していません。少し待ってから、もう一度試してください。"
                : ""}</small>
            </p>
          )}
          {loading && (
            <div className="skeleton" aria-hidden="true">
              <p className="muted">情報資源を集めています… Last.fm → MusicBrainz → YouTube → iTunes の順に調べます（初回は十数秒）</p>
              {[0, 1, 2, 3].map((i) => <div key={i} className="skel" style={{ animationDelay: `${i * 0.12}s` }} />)}
            </div>
          )}
          {!loading && current && !error && items.length === 0 && <p className="muted">候補が見つかりませんでした。</p>}
          <ol>
            {items.map((r, i) => {
              const rt = ratingOf(r.track);
              return (
                <li key={r.track.id} className={i === selected ? "sel" : ""}>
                  <div className="cardrow">
                    <button className="card" onClick={() => setSelected(i)} aria-pressed={i === selected}>
                      <Thumb src={r.track.image} seed={r.track.title} />
                      <span className="meta">
                        <strong>{r.track.title}</strong>
                        <small>{r.track.artist}</small>
                      </span>
                      {hasCountry(r.track.country) && <span className="chip cn">{countryName(r.track.country)}</span>}
                      {fb(r.track) && <span className="chip">{fb(r.track)!.bpm} · {fb(r.track)!.key}</span>}
                      <span className="score">{Math.round(r.score * 100)}</span>
                      {r.discovery && <span className="tag">発見枠</span>}
                      {route.length > 0 && hasCountry(r.track.country) && !visited.has(r.track.country.toUpperCase()) && <span className="tag new">新しい国</span>}
                    </button>
                    <button className={"star" + (isFav(r.track) ? " on" : "")} aria-pressed={isFav(r.track)}
                      aria-label={isFav(r.track) ? `${r.track.title}をお気に入りから外す` : `${r.track.title}をお気に入りに登録`}
                      onClick={() => toggleFav(r.track)}>{isFav(r.track) ? "★" : "☆"}</button>
                  </div>
                  {i === selected && (
                    <div className="detail">
                      <div className="bars">
                        {(Object.keys(PART_LABEL) as (keyof typeof PART_LABEL)[]).map((k) => (
                          <div key={k} title={`${PART_LABEL[k]} ${r.parts[k].toFixed(2)}`}>
                            <span>{PART_LABEL[k]}</span>
                            <i><b style={{ width: `${r.parts[k] * 100}%` }} /></i>
                          </div>
                        ))}
                      </div>
                      {(() => {
                        const c = compat(seedFeat, feats[trackKey(r.track)]);
                        const f = fb(r.track);
                        return c && f ? (
                          <p className={"mixfit " + (c.score >= 0.7 ? "good" : c.score >= 0.4 ? "ok" : "far")}>
                            ミックス相性 {Math.round(c.score * 100)}：{c.text}
                            <small>（BPM・キーは試聴30秒からの推定です）</small>
                          </p>
                        ) : null;
                      })()}
                      <ul className="reasons">
                        {r.reasons.map((x, j) => (
                          <li key={j}><em data-src={x.source}>{x.source}</em>{x.text}</li>
                        ))}
                      </ul>
                      {bridge && bridge.id === r.track.id && (
                        <p className="aitext bridgebox">
                          <em>作曲したつなぎ{bridgePlaying ? "（再生中）" : ""}</em>
                          {bridge.plan.summary}
                          <span className="bridgebtns">
                            <button className="ghost" onClick={() => { engine.playBridge(bridge.samples, 44100, 0.55); setBridgePlaying(true); window.setTimeout(() => setBridgePlaying(false), (bridge.samples.length / 44100) * 1000); }}>▶ もう一度</button>
                            <button className="ghost" onClick={() => { engine.stopBridge(); setBridgePlaying(false); }}>■ 止める</button>
                            <button className="ghost" onClick={saveBridge}>WAVで保存</button>
                          </span>
                        </p>
                      )}
                      {explains[r.track.id] && <p className="aitext"><em>AI解説（Gemini）</em>{explains[r.track.id]}</p>}
                      <div className="actions">
                        <button className="primary" onClick={() => commit()}>{autoMix ? "この曲につなぐ（オートミックス）" : "この曲につなぐ"}</button>
                        {status?.gemini && (
                          <button className="ghost" disabled={explaining === r.track.id} onClick={() => void explainWithAi(r)}>
                            {explaining === r.track.id ? "考え中…" : "✨ AI解説"}
                          </button>
                        )}
                        {i === selected && <button className="ghost" onClick={syncBpm} disabled={!feats[trackKey(r.track)] || !seedFeat}>BPMを合わせる</button>}
                        <button className="ghost" onClick={() => audition(r.track)}>
                          {auditioning === trackKey(r.track) ? "■ 停止" : "▶ 試聴"}
                        </button>
                        <button className="ghost" onClick={() => openMv(r.track)}>▶ MV</button>
                        <button className="ghost" onClick={() => composeBridge(r)} disabled={!seedFeat || !feats[trackKey(r.track)]} title="いまの曲と、この曲のあいだをつなぐ4小節を、その場で作曲して鳴らします">🎹 つなぎを作る</button>
                        {r.track.spotifyUrl && <a href={r.track.spotifyUrl} target="_blank" rel="noreferrer">Spotify</a>}
                        {r.track.itunesUrl && <a href={r.track.itunesUrl} target="_blank" rel="noreferrer">Apple Music</a>}
                      </div>
                      <div className="rate" role="group" aria-label="この推薦の評価">
                        <span>この推薦は？</span>
                        <button className={rt === 1 ? "on" : ""} aria-pressed={rt === 1} onClick={() => rate(r, 1)}>👍 合っている</button>
                        <button className={rt === -1 ? "on" : ""} aria-pressed={rt === -1} onClick={() => rate(r, -1)}>👎 合わない</button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          {items.length > 0 && (
            <p className="keys"><kbd>Space</kbd> 再生/停止　<kbd>↑</kbd><kbd>↓</kbd> 選ぶ　<kbd>C</kbd> つなぐ　<kbd>P</kbd> 試聴　<kbd>M</kbd> MV　<kbd>F</kbd> お気に入り　<kbd>S</kbd> BPMを合わせる　<kbd>?</kbd> 一覧</p>
          )}
        </section>

        {current && (
          <section className="news" aria-label="アーティストの最新ニュース">
            <h3>「{current.artist}」の最新ニュース<small>　Google ニュース RSS</small></h3>
            {news && news.length > 0 && (() => { const t = averageTone(news.map((n) => n.tone ?? 0)); return (
              <p className="tone">話題の温度: <b data-tone={toneLabel(t)}>{toneLabel(t)}</b>（{t > 0 ? "+" : ""}{t.toFixed(2)}） <small>見出しの感情分析（辞書方式の簡易版）</small></p>
            ); })()}
            {newsState === "loading" && <p className="muted">フィードを取得しています…</p>}
            {newsState === "error" && <p className="muted">ニュースを取得できませんでした。</p>}
            {newsState === "idle" && news && news.length === 0 && <p className="muted">タイトルにアーティスト名を含む記事は、いまのところありません。</p>}
            <ul>
              {news?.map((n) => (
                <li key={n.link}>
                  <a href={n.link} target="_blank" rel="noreferrer"><span className="mood" aria-label={toneLabel(n.tone ?? 0)}>{(n.tone ?? 0) > 0 ? "🙂" : (n.tone ?? 0) < 0 ? "☹️" : "😐"}</span> {n.title}</a>
                  <small>{n.date ? new Date(n.date).toLocaleDateString("ja-JP") : ""}</small>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="library" aria-label="履歴とお気に入り">
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={tab === "history"} className={tab === "history" ? "active" : ""} onClick={() => setTab("history")}>履歴 {history.length}</button>
            <button role="tab" aria-selected={tab === "favorites"} className={tab === "favorites" ? "active" : ""} onClick={() => setTab("favorites")}>お気に入り {favorites.length}</button>
            <button role="tab" aria-selected={tab === "setlist"} className={tab === "setlist" ? "active" : ""} onClick={() => setTab("setlist")}>セットリスト {setlist.length}</button>
          </div>
          {tab === "setlist" ? (
            <>
              {setlist.length === 0 && <p className="muted">曲を選ぶと、つないだ順に、ここに並びます。</p>}
              {setlist.length > 1 && <SetChart points={chartPoints} />}
              <ol className="setlist">
                {setlist.map((e, i) => {
                  const f = fb(e), c = i > 0 ? compat(feats[trackKey(setlist[i - 1])], feats[trackKey(e)]) : null;
                  return (
                    <li key={e.at + e.title}>
                      {c && <div className={"trans " + (c.score >= 0.7 ? "good" : c.score >= 0.4 ? "ok" : "far")}>↓ {c.text}</div>}
                      <div className="setrow">
                        <b>{i + 1}</b>
                        <span className="meta"><strong>{e.title}</strong><small>{e.artist}</small></span>
                        {f && <span className="chip">{f.bpm} · {f.key}</span>}
                      </div>
                      {e.reason && <small className="why">{e.mode} {e.score}点 — {e.reason}</small>}
                    </li>
                  );
                })}
              </ol>
              <div className="export">
                <button className="ghost" disabled={!setlist.length} onClick={exportSetlist}>CSVで保存</button>
                <button className="ghost" disabled={!setlist.length} onClick={() => void copySetlist()}>テキストでコピー</button>
                <button className="ghost danger" disabled={!setlist.length} onClick={() => { if (confirm("セットリストを消して、新しく始めますか？")) { setSetlist([]); void db?.clearSetlist(); } }}>新しいセットを始める</button>
              </div>
            </>
          ) : tab === "history" ? (
            <>
              {history.length === 0 && <p className="muted">選んだ曲が、ここに残ります。</p>}
              <ul className="rows">
                {history.slice(0, 12).map((h) => (
                  <li key={h.at + h.title}>
                    <button className="row" onClick={() => pick(h)}>
                      <strong>{h.title}</strong><small>{h.artist}</small>
                      <time>{fmtTime(h.at)} · {h.via}</time>
                    </button>
                    <button className={"star" + (isFav(h) ? " on" : "")} aria-pressed={isFav(h)} aria-label={`${h.title}をお気に入りに${isFav(h) ? "から外す" : "登録"}`} onClick={() => toggleFav(h)}>{isFav(h) ? "★" : "☆"}</button>
                  </li>
                ))}
              </ul>
              <div className="export">
                <button className="ghost" disabled={!history.length} onClick={exportHistory}>履歴をCSVで保存</button>
                <button className="ghost" disabled={!ratings.length} onClick={exportRatings}>評価をCSVで保存（{ratings.length}件）</button>
                <button className="ghost danger" disabled={!history.length} onClick={() => { if (confirm("履歴を消しますか？（お気に入りと評価は残ります）")) { setHistory([]); void db?.clearHistory(); } }}>履歴を消す</button>
              </div>
              {stats && (stats.byMode.length > 0 || stats.topArtists.length > 0) && (
                <div className="libstats" aria-label="記録の集計">
                  <h3>記録の集計</h3>
                  {stats.byMode.length > 0 && (
                    <table>
                      <thead><tr><th>推薦方式</th><th>評価</th><th>「合う」の割合</th></tr></thead>
                      <tbody>
                        {stats.byMode.map((m) => (
                          <tr key={m.mode}>
                            <td>{m.mode}</td><td>{m.total}件</td>
                            <td><span className="bar"><i style={{ width: `${Math.round((m.good / m.total) * 100)}%` }} /></span>{Math.round((m.good / m.total) * 100)}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  {stats.topArtists.length > 0 && (
                    <p className="muted">よく選ぶアーティスト: {stats.topArtists.slice(0, 3).map((a) => `${a.artist}（${a.count}）`).join("、")}</p>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              {favorites.length === 0 && <p className="muted">曲の横の ☆ を押すと、ここに保存されます。</p>}
              <ul className="rows">
                {favorites.map((f) => (
                  <li key={f.at + f.title}>
                    <button className="row" onClick={() => pick(f)}>
                      <strong>{f.title}</strong><small>{f.artist}</small>
                      <time>{fmtTime(f.at)}</time>
                    </button>
                    <button className="star on" aria-pressed aria-label={`${f.title}をお気に入りから外す`} onClick={() => toggleFav(f)}>★</button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="storage-note">
            {storage === "sqlite" ? <>記録の保存先: データベース（SQLite{DEV ? " ・ data/mix.db" : ""}）。ブラウザを変えても残ります</>
              : storage === "local" ? <>記録の保存先: このブラウザ{DEV ? "（サーバーが SQLite を使えません。Node.js 22.13 以上にしてください）" : ""}</>
              : "記録を読み込み中…"}
          </p>
        </section>

        <footer>
          {w && (
            <p className="formula">
              S = {w[0]}M + {w[1]}G + {w[2]}V + {w[3]}P
              <small>（{MODE_LABEL[mode]}モードの重み）</small>
            </p>
          )}
          {data?.warnings.map((m, i) => <p key={i} className="warn">{m}</p>)}
          <p className="credit">試聴音源・ジャケット: iTunes Search API（Apple）／音楽情報: Last.fm・MusicBrainz・YouTube・Spotify</p>
        </footer>
      </aside>

      {routeOpen && current && (
        <RouteDialog
          start={{ title: current.title, artist: current.artist, image: data?.seed.image ?? current.image }}
          onClose={() => setRouteOpen(false)}
          onGo={(r) => {
            rememberCountries(r.tracks);
            setRoutePlan(r); setRoutePlanPos(0); setSelected(0); setRouteOpen(false);
            toast(`ルートDJを始めます。ゴールは「${r.tracks[r.tracks.length - 1].title}」。「つなぐ」か AI DJ で、順に進みます`, 8000);
          }}
        />
      )}
      {compareOpen && current && (
        <CompareDialog
          seed={current} genre={genre} onClose={() => setCompareOpen(false)}
          initialA={{ mode, mood: mode === "mood" ? mood : undefined }}
          initialB={{ mode: mode === "discover" ? "similar" : "discover" }}
        />
      )}
    </div>
  );
}

function Thumb({ src, seed }: { src?: string; seed: string }) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) % 360;
  return src
    ? <img className="thumb" src={src} alt="" loading="lazy" />
    : <span className="thumb ph" style={{ background: `linear-gradient(135deg, hsl(${h} 60% 50%), hsl(${(h + 60) % 360} 60% 28%))` }}>{[...seed][0]}</span>;
}
