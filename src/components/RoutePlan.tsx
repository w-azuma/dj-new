// 進行中のルートの表示（おすすめ欄の上）。いまどこにいて、あと何曲でゴールか。
import type { RouteResponse } from "../../shared/types";
import { ROUTE_SHAPE_LABEL } from "../../shared/types";
import RouteChart from "./RouteChart";

export default function RoutePlan({ route, pos, onCancel }: { route: RouteResponse; pos: number; onCancel: () => void }) {
  const goal = route.tracks[route.tracks.length - 1];
  const left = route.tracks.length - 1 - pos;
  return (
    <section className="routeplan" aria-label="ルートDJ">
      <header>
        <strong>ルートDJ</strong>
        <span>残り {left} 曲 → ゴール「{goal.title}」</span>
        <button className="ghost" onClick={onCancel}>やめる</button>
      </header>
      <RouteChart route={route} pos={pos} />
      <small className="muted">形: {ROUTE_SHAPE_LABEL[route.shape]}</small>
    </section>
  );
}
