// ルートの図: 目標のエネルギー曲線（点線）と、選ばれた曲の推定エネルギー（実線）、一歩ごとの距離（色）。
// エネルギーは Last.fm のタグから推定した値で、実際の BPM や音量ではない。
import type { RouteResponse } from "../../shared/types";

const hopColor = (d: number) => (d <= 0.45 ? "#3ddc97" : d <= 0.7 ? "var(--amber)" : "#ff5d6c");

export default function RouteChart({ route, pos = 0 }: { route: Pick<RouteResponse, "tracks" | "energy" | "target" | "dists" | "energyKnown">; pos?: number }) {
  const n = route.tracks.length, W = 320, H = 96, px = 16, top = 10, bot = 16;
  const x = (i: number) => px + (i / Math.max(1, n - 1)) * (W - px * 2);
  const y = (e: number) => top + (1 - e) * (H - top - bot);
  const line = (v: number[]) => v.map((e, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(e).toFixed(1)}`).join(" ");
  return (
    <svg className="routechart" viewBox={`0 0 ${W} ${H}`} role="img"
      aria-label={`推定エネルギーの流れ: ${route.energy.map((e, i) => `${i + 1}曲目 ${Math.round(e * 100)}%`).join("、")}`}>
      <path d={line(route.target)} fill="none" stroke="var(--muted)" strokeWidth="1.5" strokeDasharray="4 4" />
      {route.dists.map((d, i) => (
        <line key={i} x1={x(i)} y1={y(route.energy[i])} x2={x(i + 1)} y2={y(route.energy[i + 1])} stroke={hopColor(d)} strokeWidth="3" strokeLinecap="round" />
      ))}
      {route.tracks.map((t, i) => (
        <g key={t.id}>
          <circle cx={x(i)} cy={y(route.energy[i])} r={i === pos ? 6 : 4} fill={i < pos ? "var(--muted)" : i === pos ? "#fff" : "var(--text)"} stroke={route.energyKnown[i] ? "none" : "var(--amber)"} strokeWidth="1.5">
            <title>{`${i + 1}. ${t.title} / 推定エネルギー ${Math.round(route.energy[i] * 100)}%${route.energyKnown[i] ? "" : "（ムードのタグが少ない）"}`}</title>
          </circle>
          <text x={x(i)} y={H - 3} textAnchor="middle" fontSize="9" fill="var(--muted)">{i === 0 ? "出発" : i === n - 1 ? "ゴール" : i}</text>
        </g>
      ))}
    </svg>
  );
}
