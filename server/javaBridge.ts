// Java との橋渡し。java/ の下の Java プログラム（ニュースの取得と感情分析、ルート探索）を、手元（127.0.0.1）の
// ポートで起動して、HTTP で呼ぶ。Java が使えない（入っていない・コンパイルに失敗・起動しない）ときは、
// javaUp() が false になり、呼び出し側が TypeScript 版に切り替える。環境変数 MIX_JAVA=off で、Java を使わない。

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { TrackFeature } from "../shared/types";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "java");
const SRC = path.join(ROOT, "src", "mix");
const OUT = path.join(ROOT, "out");
export const JAVA_PORT = Number(process.env.JAVA_PORT) || 8788;
const NODE_PORT = () => Number(process.env.PORT) || 8787;
const BASE = () => `http://127.0.0.1:${JAVA_PORT}`;

let up = false;
let proc: ChildProcess | undefined;
let version = "";
export const javaUp = () => up;
export const javaVersion = () => version;

const ran = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: "utf8", timeout: 60000 });

/** ソースのほうが新しい（または、コンパイル済みがない）ときは、javac でコンパイルし直す */
function compile(): string | undefined {
  const srcs = fs.readdirSync(SRC).filter((f) => f.endsWith(".java")).map((f) => path.join(SRC, f));
  const main = path.join(OUT, "mix", "Main.class");
  const built = fs.existsSync(main) ? fs.statSync(main).mtimeMs : 0;
  if (built && srcs.every((f) => fs.statSync(f).mtimeMs <= built)) return undefined;
  fs.mkdirSync(OUT, { recursive: true });
  const r = ran("javac", ["-encoding", "UTF-8", "-d", OUT, ...srcs]);
  return r.status === 0 ? undefined : `javac に失敗: ${(r.stderr || r.stdout || String(r.error)).split("\n").filter((l) => !l.startsWith("Picked up")).slice(0, 3).join(" ")}`;
}

async function waitHealthy(ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(`${BASE()}/health`, { signal: AbortSignal.timeout(500) });
      if (r.ok) { version = String(((await r.json()) as { java?: string }).java ?? ""); return true; }
    } catch { /* まだ起動していない */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

/** Java のサービスを起動する。使えるときは true。使えない理由は、ターミナルに出す */
export async function startJava(extraEnv: Record<string, string> = {}): Promise<boolean> {
  if (up) return true;
  if (process.env.MIX_JAVA === "off") { console.log("[java] MIX_JAVA=off のため、Java は使わず TypeScript 版で動かします"); return false; }
  const jv = ran("java", ["-version"]);
  if (jv.status !== 0) { console.log("[java] java が見つからないため、TypeScript 版で動かします（JDK 17 以上を入れると、ニュースの感情分析とルート探索が Java で動きます）"); return false; }
  const err = ran("javac", ["-version"]).status !== 0 && !fs.existsSync(path.join(OUT, "mix", "Main.class")) ? "javac が見つかりません（JDK が必要です）" : compile();
  if (err) { console.warn(`[java] ${err}。TypeScript 版で動かします`); return false; }
  proc = spawn("java", ["-cp", OUT, "mix.Main", String(JAVA_PORT)], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, ...extraEnv } });
  let errText = "";
  proc.stderr?.on("data", (d) => { errText += String(d); });
  proc.on("exit", () => { up = false; });
  process.on("exit", () => { proc?.kill(); });
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { proc?.kill(); process.exit(0); }); // npm run dev の再起動で、Java が残らないように
  up = await waitHealthy(10000);
  if (!up) {
    console.warn(`[java] 起動できませんでした（${errText.split("\n").filter((l) => l && !l.startsWith("Picked up"))[0] ?? "応答なし"}）。TypeScript 版で動かします`);
    proc.kill();
    return false;
  }
  console.log(`[java] 起動しました（Java ${version}、ポート ${JAVA_PORT}）: ニュースの感情分析・ルート探索は Java で動きます`);
  return true;
}

export function stopJava(): void { proc?.kill(); up = false; }

async function jfetch<T>(p: string, init: RequestInit | undefined, timeoutMs: number): Promise<T> {
  const res = await fetch(`${BASE()}${p}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const j = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(`Java: ${j.error ?? `HTTP ${res.status}`}`);
  return j;
}

const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export interface JavaNewsItem { title: string; link: string; date?: string; source?: string; tone: number }

/** Java でニュースを取り、見出しの極性を付ける */
export async function javaNews(artist: string): Promise<JavaNewsItem[]> {
  return (await jfetch<{ items: JavaNewsItem[] }>(`/news?artist=${encodeURIComponent(artist)}`, undefined, 15000)).items;
}

/** 見出しの極性（検証用） */
export const javaTone = (titles: string[]) => jfetch<{ tones: number[]; average: number; label: string }>("/tone", post({ titles }), 5000);

/** フィードの解析（検証用） */
export const javaFeed = (xml: string, keyword: string) => jfetch<{ items: JavaNewsItem[] }>("/feed", post({ xml, keyword }), 5000);

export interface JavaRoute { ids: string[]; dists: number[]; energy: number[]; energyKnown: boolean[]; target: number[]; cost: number; maxHop: number; gapIndex: number }

// ---- ルート探索: Java が、類似曲を Node に問い合わせる（Last.fm のキーとキャッシュは Node にある）----
type Expand = (t: TrackFeature) => Promise<TrackFeature[]>;
const sessions = new Map<string, { expand: Expand; known: Map<string, TrackFeature> }>();

/** Java からの「この曲の類似曲は？」に答える（index.ts の /api/_expand から呼ぶ） */
export async function answerExpand(token: string, track: TrackFeature): Promise<TrackFeature[] | undefined> {
  const s = sessions.get(token);
  if (!s) return undefined;
  const out = await s.expand(track);
  for (const t of out) s.known.set(t.id, t);
  return out;
}

/** Java でルートを探す。道がないときは null。Java と通信できないときは、例外 */
export async function javaRoute(
  start: TrackFeature, goal: TrackFeature, steps: number, shape: string, expand: Expand, beam?: number,
): Promise<{ route: JavaRoute; tracks: TrackFeature[] } | null> {
  const token = crypto.randomBytes(12).toString("hex");
  const known = new Map<string, TrackFeature>([[start.id, start], [goal.id, goal]]);
  sessions.set(token, { expand, known });
  try {
    const r = await jfetch<{ route: JavaRoute | null }>("/route", post({
      start, goal, steps, shape, beam, expandUrl: `http://127.0.0.1:${NODE_PORT()}/api/_expand?k=${token}`,
    }), 180000);
    if (!r.route) return null;
    const tracks = r.route.ids.map((id) => known.get(id));
    if (tracks.some((t) => !t)) throw new Error("Java の結果に、知らない曲が含まれていました");
    return { route: r.route, tracks: tracks as TrackFeature[] };
  } finally {
    sessions.delete(token);
  }
}
