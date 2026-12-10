// 世界一周ミックス: セットリストの曲の出身国を、地球儀の上に弧でつなぐ。
// 国の情報は MusicBrainz から。「新しい出会い」を、地図の上の旅として見せる。
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { COUNTRIES, arcPoints, countryName, landDots, toVec } from "../geo";

interface Props {
  route: string[]; // 訪れた国のコード（順番どおり。同じ国が続くときはまとめてある）
  next?: string; // 選んでいる「次の候補」の国
  beat?: { kick: number; bass: number }; // 音の強さ（DjEngine）。地球儀をビートに合わせて光らせる
}

interface Api { set: (route: string[], next?: string) => void }

export default function Globe({ route, next, beat }: Props) {
  const beatRef = useRef(beat);
  beatRef.current = beat;
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<Api | null>(null);
  const [ok, setOk] = useState(true);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    } catch { setOk(false); return; }
    const size = el.clientWidth || 190;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(size, size);
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 20);
    camera.position.set(0, 0, 4.6);
    const globe = new THREE.Group();
    scene.add(globe);

    // 球（陸地の点が裏側から透けないように、暗い球で隠す）
    globe.add(new THREE.Mesh(new THREE.SphereGeometry(0.985, 40, 28), new THREE.MeshBasicMaterial({ color: 0x0b1030, transparent: true, opacity: 0.92 })));
    // 経線・緯線（30度おき）
    const lines: number[] = [];
    for (let lat = -60; lat <= 60; lat += 30) for (let lon = 0; lon < 360; lon += 6) {
      lines.push(...toVec(lat, lon), ...toVec(lat, lon + 6));
    }
    for (let lon = 0; lon < 360; lon += 30) for (let lat = -90; lat < 90; lat += 6) {
      lines.push(...toVec(lat, lon), ...toVec(lat + 6, lon));
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute("position", new THREE.Float32BufferAttribute(lines, 3));
    globe.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x2c3c8a, transparent: true, opacity: 0.45 })));
    // 陸地の点
    const dots = landDots(3).flatMap(([la, lo]) => toVec(la, lo));
    const dg = new THREE.BufferGeometry();
    dg.setAttribute("position", new THREE.Float32BufferAttribute(dots, 3));
    const dotMat = new THREE.PointsMaterial({ color: 0x4fd8ff, size: 0.028, transparent: true, opacity: 0.9 });
    globe.add(new THREE.Points(dg, dotMat));
    // 縁の光
    const rimMat = new THREE.MeshBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.07, side: THREE.BackSide, blending: THREE.AdditiveBlending });
    scene.add(new THREE.Mesh(new THREE.SphereGeometry(1.1, 40, 28), rimMat));

    // 旅のしるし（国の点・弧・いまの位置）。経路が変わるたびに作り直す
    const trip = new THREE.Group();
    globe.add(trip);
    const pulse = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 12), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    let pulsePath: THREE.Vector3[] = [];
    let targetY = 0, targetX = 0, hasTarget = false;
    const disposeTrip = () => {
      trip.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | undefined;
        mat?.dispose();
      });
      trip.clear();
    };
    const pos = (code: string) => { const c = COUNTRIES[code.toUpperCase()]; return c ? toVec(c[0], c[1]) : null; };

    api.current = {
      set: (r, nx) => {
        disposeTrip();
        const pts = r.map(pos).filter((p): p is [number, number, number] => !!p);
        for (let i = 0; i < pts.length; i++) {
          const last = i === pts.length - 1;
          const dot = new THREE.Mesh(new THREE.SphereGeometry(last ? 0.045 : 0.03, 12, 12), new THREE.MeshBasicMaterial({ color: last ? 0xffb23e : 0xff2bd6 }));
          dot.position.set(...pts[i]);
          trip.add(dot);
          if (i > 0) {
            const a = arcPoints(pts[i - 1], pts[i]).map((v) => new THREE.Vector3(...v));
            trip.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(a), new THREE.LineBasicMaterial({ color: 0xff2bd6 })));
            if (last) pulsePath = a;
          }
        }
        if (pts.length < 2) pulsePath = [];
        // 次の候補までの、点線の弧
        const np = nx ? pos(nx) : null;
        if (np && pts.length) {
          const a = arcPoints(pts[pts.length - 1], np).map((v) => new THREE.Vector3(...v));
          const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(a), new THREE.LineDashedMaterial({ color: 0x00e5ff, dashSize: 0.05, gapSize: 0.04 }));
          line.computeLineDistances();
          trip.add(line);
          const mk = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 12), new THREE.MeshBasicMaterial({ color: 0x00e5ff }));
          mk.position.set(...np);
          trip.add(mk);
        } else if (np) {
          const mk = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 12), new THREE.MeshBasicMaterial({ color: 0x00e5ff }));
          mk.position.set(...np);
          trip.add(mk);
        }
        if (pulsePath.length) trip.add(pulse);
        // いちばん新しい国が、正面に来るように回す
        const focus = r.length ? COUNTRIES[r[r.length - 1].toUpperCase()] : undefined;
        if (focus) { hasTarget = true; targetY = (-focus[1] * Math.PI) / 180; targetX = ((focus[0] * Math.PI) / 180) * 0.7; }
        else hasTarget = false;
      },
    };
    api.current.set(route, next);

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const clock = new THREE.Clock();
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(clock.getDelta(), 0.05), t = clock.elapsedTime;
      if (hasTarget) {
        const TAU = Math.PI * 2;
        const dy = ((((targetY - globe.rotation.y + Math.PI) % TAU) + TAU) % TAU) - Math.PI; // 近いほうの向きに回る
        globe.rotation.y += dy * Math.min(1, dt * 3);
        globe.rotation.x += (targetX - globe.rotation.x) * Math.min(1, dt * 3);
      } else if (!reduce) {
        globe.rotation.y += dt * 0.25;
      }
      if (pulsePath.length) {
        const k = (t * 0.35) % 1;
        pulse.position.copy(pulsePath[Math.min(pulsePath.length - 1, Math.floor(k * pulsePath.length))]);
      }
      // ビートに合わせて、球がわずかに膨らみ、点と縁が明るくなる
      const kick = beatRef.current?.kick ?? 0, bass = beatRef.current?.bass ?? 0;
      globe.scale.setScalar(1 + 0.045 * kick);
      dotMat.size = 0.028 + 0.016 * kick;
      dotMat.opacity = 0.75 + 0.25 * Math.min(1, bass + kick * 0.5);
      rimMat.opacity = 0.07 + 0.22 * kick;
      pulse.scale.setScalar(1 + 1.5 * kick);
      renderer.render(scene, camera);
    };
    tick();

    return () => {
      cancelAnimationFrame(raf);
      disposeTrip();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | undefined;
        mat?.dispose();
      });
      renderer.dispose();
      renderer.domElement.remove();
      api.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const key = route.join(",") + ">" + (next ?? "");
  useEffect(() => { api.current?.set(route, next); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const visited = new Set(route).size;
  return (
    <aside className="globe" aria-label="世界一周ミックス">
      {ok
        ? <div ref={host} className="globe-canvas" role="img" aria-label="地球儀。曲の出身国が弧でつながります" />
        : <div className="globe-cap"><span>3D の地球儀（WebGL）を開始できませんでした。ブラウザのハードウェアアクセラレーションを確認してください。国のつながりは、下に文字で出します。</span></div>}
      <div className="globe-cap">
        <strong>世界一周ミックス</strong>
        {route.length === 0
          ? <span>曲を選ぶと、出身国が地球儀に現れます</span>
          : <span>{route.slice(-4).map((c) => countryName(c) ?? c).join(" → ")}　<b>{visited}か国</b></span>}
        {next && (route.length === 0 || !route.includes(next)) && <em>次の候補: {countryName(next) ?? next}（新しい国）</em>}
        {next && route.includes(next) && <em>次の候補: {countryName(next) ?? next}</em>}
      </div>
    </aside>
  );
}
