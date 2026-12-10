// セットリストの図: ①BPM の推移（つなぎの相性で色分け） ②Camelot ホイール上のキーの動き。
// 「曲順の流れを設計した」ことが、ひと目で分かるようにする。BPM・キーは、試聴音源の解析結果（推定）。
export interface ChartPoint {
  n: number; // セットの中の順番（1から）
  title: string;
  bpm: number;
  camelot: string; // 例: "8A"
  link: number | null; // 前の曲とのつなぎの相性 0〜1（最初の曲は null）
}

const color = (s: number | null) => (s === null ? "var(--teal)" : s >= 0.7 ? "#3ddc97" : s >= 0.4 ? "var(--amber)" : "#ff5d6c");

/** Camelot ホイールの上の位置（外側 = B 長調、内側 = A 短調。1 が真上、時計回り） */
function wheelPos(c: string, cx: number, cy: number, rOut: number, rIn: number): [number, number] {
  const n = parseInt(c), minor = c.endsWith("A");
  const ang = ((n - 1) * 30 - 90) * (Math.PI / 180), r = minor ? rIn : rOut;
  return [cx + r * Math.cos(ang), cy + r * Math.sin(ang)];
}

export default function SetChart({ points }: { points: ChartPoint[] }) {
  if (points.length < 2) return <p className="muted">BPM・キーが分かる曲が2曲以上になると、流れの図が出ます。</p>;
  const W = 320, H = 118, padX = 22, padT = 22, padB = 24;
  const lo = Math.min(...points.map((p) => p.bpm)), hi = Math.max(...points.map((p) => p.bpm));
  const span = Math.max(20, hi - lo), mid = (hi + lo) / 2;
  const y = (b: number) => padT + (1 - (b - (mid - span / 2)) / span) * (H - padT - padB);
  const x = (i: number) => padX + (points.length === 1 ? 0 : (i / (points.length - 1)) * (W - padX * 2));
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.bpm).toFixed(1)}`).join(" ");

  const CX = 75, CY = 75, RO = 56, RI = 34;
  const wp = points.map((p) => wheelPos(p.camelot, CX, CY, RO, RI));

  return (
    <div className="setchart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`BPM の推移: ${points.map((p) => `${p.n}曲目 ${p.bpm}`).join("、")}`}>
        <path d={line} fill="none" stroke="var(--line)" strokeWidth="2" />
        {points.map((p, i) => i > 0 && (
          <line key={"s" + i} x1={x(i - 1)} y1={y(points[i - 1].bpm)} x2={x(i)} y2={y(p.bpm)} stroke={color(p.link)} strokeWidth="3" strokeLinecap="round" />
        ))}
        {points.map((p, i) => (
          <g key={p.n}>
            <circle cx={x(i)} cy={y(p.bpm)} r="4.5" fill={color(p.link)} stroke="var(--bg, #0e0b17)" strokeWidth="1.5"><title>{`${p.n}. ${p.title} / ${p.bpm} BPM / ${p.camelot}`}</title></circle>
            <text x={x(i)} y={y(p.bpm) - 8} textAnchor="middle" fontSize="9.5" fill="var(--text)">{p.bpm}</text>
            <text x={x(i)} y={H - 8} textAnchor="middle" fontSize="9.5" fill="var(--muted)">{p.camelot}</text>
          </g>
        ))}
      </svg>
      <div className="wheelrow">
        <svg viewBox="0 0 150 150" role="img" aria-label={`Camelot ホイール上のキーの動き: ${points.map((p) => p.camelot).join(" → ")}`}>
          <circle cx={CX} cy={CY} r={RO + 12} fill="none" stroke="var(--line)" />
          <circle cx={CX} cy={CY} r={RI - 12} fill="none" stroke="var(--line)" />
          {Array.from({ length: 12 }, (_, k) => {
            const n = k + 1, used = (letter: string) => points.some((p) => p.camelot === `${n}${letter}`);
            const [bx, by] = wheelPos(`${n}B`, CX, CY, RO, RI), [ax, ay] = wheelPos(`${n}A`, CX, CY, RO, RI);
            return (
              <g key={n} fontSize="8" textAnchor="middle">
                <circle cx={bx} cy={by} r="9" fill={used("B") ? "var(--mag)" : "none"} stroke="var(--line)" />
                <text x={bx} y={by + 3} fill={used("B") ? "#1a0316" : "var(--muted)"}>{n}B</text>
                <circle cx={ax} cy={ay} r="8" fill={used("A") ? "var(--teal)" : "none"} stroke="var(--line)" />
                <text x={ax} y={ay + 3} fill={used("A") ? "#06161a" : "var(--muted)"}>{n}A</text>
              </g>
            );
          })}
          {wp.map((p, i) => i > 0 && (wp[i - 1][0] !== p[0] || wp[i - 1][1] !== p[1]) && (
            <line key={i} x1={wp[i - 1][0]} y1={wp[i - 1][1]} x2={p[0]} y2={p[1]} stroke={color(points[i].link)} strokeWidth="2" opacity="0.9" />
          ))}
          <circle cx={wp[wp.length - 1][0]} cy={wp[wp.length - 1][1]} r="3" fill="#fff" />
        </svg>
        <ul className="legend">
          <li><i style={{ background: "#3ddc97" }} />相性がよい</li>
          <li><i style={{ background: "var(--amber)" }} />ふつう</li>
          <li><i style={{ background: "#ff5d6c" }} />BPM かキーが遠い</li>
          <li className="muted">外側 B = 長調、内側 A = 短調。隣どうしは混ぜやすいキーです。</li>
        </ul>
      </div>
    </div>
  );
}
