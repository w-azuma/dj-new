// 音に反応する演出: 画面の下にスペクトラムを出し、低音のキックに合わせて画面全体をうっすら光らせる。
// 値は DjEngine が、再生中の音（マスター出力）から取っている。音が鳴っていなければ、何も描かない。
import { useEffect, useRef } from "react";
import type { DjEngine } from "../audio/DjEngine";

export default function Spectrum({ engine }: { engine: DjEngine }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const g = cv.getContext("2d");
    if (!g) return;
    const root = cv.closest(".app") as HTMLElement | null;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0, color = "#ff2bd6", n = 0;
    const BARS = 56;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const w = cv.clientWidth, h = cv.clientHeight, dpr = Math.min(window.devicePixelRatio, 2);
      if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      if (n++ % 20 === 0 && root) color = getComputedStyle(root).getPropertyValue("--mag").trim() || color; // 差し色が変わったら追う
      if (root && !reduce) root.style.setProperty("--beat", engine.kick.toFixed(3));
      g.clearRect(0, 0, cv.width, cv.height);
      const f = engine.spectrum();
      if (!engine.audible) return;
      g.save();
      g.scale(dpr, dpr);
      g.fillStyle = color;
      const bw = w / BARS;
      for (let i = 0; i < BARS; i++) {
        // 低い周波数ほど細かく、高いほど粗く拾う（対数に近い割り当て）
        const a = Math.floor(Math.pow(i / BARS, 1.8) * 120) + 1, z = Math.max(a + 1, Math.floor(Math.pow((i + 1) / BARS, 1.8) * 120) + 1);
        let s = 0; for (let k = a; k < z; k++) s += f[k] ?? 0;
        const v = s / (z - a) / 255;
        const bh = Math.max(2, v * v * h * 1.1);
        g.globalAlpha = 0.25 + 0.55 * v;
        g.fillRect(i * bw + 1, h - bh, Math.max(1, bw - 2), bh);
      }
      g.restore();
    };
    tick();
    return () => { cancelAnimationFrame(raf); root?.style.removeProperty("--beat"); };
  }, [engine]);

  return <canvas ref={ref} className="spectrum" aria-hidden="true" />;
}
