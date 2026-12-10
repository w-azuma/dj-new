import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { Reflector } from "three/addons/objects/Reflector.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { type Ambience, DEFAULT_TUNE, type LightTune, NEUTRAL } from "../../shared/ambience";
import type { Mode } from "../../shared/types";
import { MODE_LABEL } from "../../shared/types";
import { type DjEngine, OMEGA0, PITCH_RANGE, eqDb } from "../audio/DjEngine";

export interface DeckTrack { title: string; artist: string; image?: string }

interface Props {
  lightTune?: LightTune; // 照明の調整（明るさ・動きの速さ・色のずらし）。なければ、そのまま
  ambience?: Ambience | null; // 曲調に合わせた雰囲気（色・霧・動きの速さ）。なければ標準
  trackA: DeckTrack | null; // 左のターンテーブルに載っている曲
  trackB: DeckTrack | null; // 右のターンテーブルに載っている曲
  active: 0 | 1; // 「いまの曲」が載っているデッキ。もう一方に「次の候補」が載る
  mode: Mode;
  onModeChange: (m: Mode) => void;
  onCommit: () => void; // クロスフェーダーを「次の候補」側へ振り切った = 次の曲につなぐ
  onRequestLoad: (deck: 0 | 1) => void; // LOADボタン: 音源ファイルを選ぶ
  engine: DjEngine;
  lightStyle: LightStyle; // ステージの照明の種類
  tour: boolean; // カメラの自動周回
  nextScore?: number; // 次の候補のスコア（0〜100）
  nextReason?: string; // 次の候補の推薦理由（1つ）
}

/** 照明の種類。"off" は、照明なしで、ネオンの輪と画面の光だけで見せる */
export type LightStyle = "off" | "beams" | "fan" | "strobe" | "sunset" | "rainbow" | "laser";
export const LIGHT_STYLES: { id: LightStyle; label: string; hint: string }[] = [
  { id: "off", label: "なし", hint: "照明を消して、ネオンの輪と画面の光だけで見せる" },
  { id: "beams", label: "ビーム", hint: "ムービングヘッドが、水色とピンクの光を振る" },
  { id: "fan", label: "ファン", hint: "4台が、左右対称に外へ広がり、また閉じる" },
  { id: "strobe", label: "ストロボ", hint: "真下に向けて、キックに合わせて瞬く" },
  { id: "sunset", label: "サンセット", hint: "夕焼け色の、ゆっくりした広い光" },
  { id: "rainbow", label: "レインボー", hint: "色がゆっくり、虹のように変わる" },
  { id: "laser", label: "レーザー", hint: "細い緑の線が、円すい状に回る" },
];

const CYAN = 0x00e5ff;
const MAG = 0xff2bd6;
const AMB = 0xffb23e;
const VIOLET = 0x7c5cff;
const BG = 0x05040c;
const MODES: Mode[] = ["similar", "mood", "discover"];
const FADER_HALF = 0.7; // クロスフェーダーの動く範囲（-0.7〜+0.7）
const CH_Z0 = 0.65, CH_LEN = 0.7; // チャンネルフェーダー: 手前(z=0.65)=0、奥(z=-0.05)=1
const PITCH_Z0 = 0.5, PITCH_LEN = 0.7; // ピッチフェーダー: 中央(z=0.5)=0、奥=+、手前=-
const FLOOR_Y = -2.3;
const DECK_X = [-2.9, 2.9];
const DECK_Z = 0.1;
const PLATTER_Y = 0.34; // 盤の上面の高さ
const BPM = 124; // 音がないときの、見た目のビートの速さ
const BAND_NAME = ["LOW", "MID", "HIGH"];

const css = (hex: number) => "#" + hex.toString(16).padStart(6, "0");
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

type Kind = "xfader" | "chfader" | "pitch" | "eq" | "platter" | "pad" | "play" | "load";
interface Ctl { kind: Kind; ch?: 0 | 1; band?: 0 | 1 | 2; mode?: Mode }
interface Drag { kind: Kind; ch: 0 | 1; band?: 0 | 1 | 2; offset?: number; startY?: number; startV?: number; lastAngle?: number }

/* ------------------------------------------------------------------ */
/* テクスチャ・文字の部品                                              */
/* ------------------------------------------------------------------ */

function loadImage(url: string, done: (img: HTMLImageElement) => void) {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => done(img);
  img.onerror = () => {}; // 読み込めなければ色のラベルのまま
  img.src = url;
}

const hueOf = (s: string) => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };

/** レコードの中央ラベル。ジャケット画像があれば貼り、なければ曲名から作った色で描く */
function makeLabel(track: DeckTrack | null): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const draw = (img?: HTMLImageElement) => {
    g.clearRect(0, 0, 256, 256);
    g.save(); g.beginPath(); g.arc(128, 128, 128, 0, Math.PI * 2); g.clip();
    if (img) {
      g.drawImage(img, 0, 0, 256, 256);
    } else {
      const h = hueOf((track?.title ?? "") + (track?.artist ?? ""));
      const grad = g.createLinearGradient(0, 0, 256, 256);
      grad.addColorStop(0, `hsl(${h} 75% 55%)`);
      grad.addColorStop(1, `hsl(${(h + 70) % 360} 75% 28%)`);
      g.fillStyle = grad; g.fillRect(0, 0, 256, 256);
      g.fillStyle = "rgba(255,255,255,.92)";
      g.font = "bold 110px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText(track ? [...track.title][0] ?? "♪" : "♪", 128, 138);
    }
    g.restore();
    g.fillStyle = "#0a0a10"; g.beginPath(); g.arc(128, 128, 8, 0, Math.PI * 2); g.fill();
    tex.needsUpdate = true;
  };
  draw();
  if (track?.image) loadImage(track.image, draw);
  return tex;
}

/** 溝と光の筋を描いたレコード盤 */
function makeVinylTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 512;
  const g = c.getContext("2d")!;
  g.fillStyle = "#0b0a12"; g.fillRect(0, 0, 512, 512);
  for (let r = 70; r < 250; r += 2.5) {
    g.strokeStyle = `rgba(255,255,255,${0.02 + ((r * 7) % 5) * 0.01})`;
    g.beginPath(); g.arc(256, 256, r, 0, Math.PI * 2); g.stroke();
  }
  for (const a of [0.4, 3.54]) {
    const grad = g.createConicGradient(a, 256, 256);
    grad.addColorStop(0, "rgba(160,230,255,.22)");
    grad.addColorStop(0.06, "rgba(160,230,255,0)");
    grad.addColorStop(1, "rgba(160,230,255,0)");
    g.fillStyle = grad; g.beginPath(); g.arc(256, 256, 250, 0, Math.PI * 2); g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** 文字のスプライト。明るすぎるとブルームでにじむので、既定の色は少し抑えてある */
function textSprite(text: string, color = "#b4aed0", w = 1.2): THREE.Sprite {
  const c = document.createElement("canvas");
  c.width = 256; c.height = 64;
  const g = c.getContext("2d")!;
  g.font = "600 30px 'Hiragino Sans','Yu Gothic UI',sans-serif";
  g.fillStyle = color; g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(text, 128, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, fog: false }));
  s.scale.set(w, w / 4, 1);
  s.renderOrder = 10;
  return s;
}

/** 幅に収まるように文字の大きさを下げながら描く */
function fitText(g: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number, size: number, weight = "700") {
  let s = size;
  g.font = `${weight} ${s}px 'Hiragino Sans','Yu Gothic UI',sans-serif`;
  while (g.measureText(text).width > maxW && s > 12) {
    s -= 2;
    g.font = `${weight} ${s}px 'Hiragino Sans','Yu Gothic UI',sans-serif`;
  }
  g.fillText(text, x, y);
}

const timeStr = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/* ------------------------------------------------------------------ */
/* 上部モニター                                                        */
/* ------------------------------------------------------------------ */

interface Screen { mesh: THREE.Group; g: CanvasRenderingContext2D; tex: THREE.CanvasTexture }

function makeScreen(w: number, h: number, accent: number): Screen {
  const canvas = document.createElement("canvas");
  canvas.width = 512; canvas.height = Math.round(512 * (h / w));
  const g = canvas.getContext("2d")!;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const grp = new THREE.Group();
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(w + 0.12, h + 0.12), new THREE.MeshBasicMaterial({ color: accent }));
  glow.position.z = -0.03; grp.add(glow);
  const back = new THREE.Mesh(new THREE.BoxGeometry(w + 0.3, h + 0.3, 0.1), new THREE.MeshStandardMaterial({ color: 0x0d0b18, roughness: 0.5, metalness: 0.4 }));
  back.position.z = -0.1; grp.add(back);
  const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex }));
  grp.add(face);
  return { mesh: grp, g, tex };
}

interface Foot { left?: string; big?: string; note?: string; progress?: number }

function drawTrackScreen(
  s: Screen, accent: number, heading: string, track: DeckTrack | null, img: HTMLImageElement | null, foot: Foot = {},
) {
  const { g } = s;
  const W = g.canvas.width, H = g.canvas.height;
  g.fillStyle = "#05040c"; g.fillRect(0, 0, W, H);
  g.fillStyle = css(accent); g.globalAlpha = 0.12; g.fillRect(0, 0, W, 44); g.globalAlpha = 1;
  g.fillStyle = css(accent); g.font = "700 22px 'Hiragino Sans','Yu Gothic UI',sans-serif";
  g.textAlign = "left"; g.textBaseline = "middle";
  g.fillText(heading, 20, 23);
  if (foot.left) { g.textAlign = "right"; g.fillStyle = "#c9c3e0"; g.fillText(foot.left, W - 20, 23); g.textAlign = "left"; }

  const jx = 24, jy = 66, js = 150;
  if (img) {
    g.drawImage(img, jx, jy, js, js);
  } else {
    const h = hueOf((track?.title ?? "") + (track?.artist ?? ""));
    const grad = g.createLinearGradient(jx, jy, jx + js, jy + js);
    grad.addColorStop(0, track ? `hsl(${h} 75% 55%)` : "#1b1830");
    grad.addColorStop(1, track ? `hsl(${(h + 70) % 360} 75% 28%)` : "#0d0b18");
    g.fillStyle = grad; g.fillRect(jx, jy, js, js);
    g.fillStyle = "rgba(255,255,255,.9)"; g.font = "bold 80px sans-serif"; g.textAlign = "center";
    g.fillText(track ? [...track.title][0] ?? "♪" : "–", jx + js / 2, jy + js / 2 + 4);
    g.textAlign = "left";
  }
  g.strokeStyle = css(accent); g.lineWidth = 2; g.strokeRect(jx, jy, js, js);

  g.fillStyle = "#ffffff"; g.textBaseline = "alphabetic";
  fitText(g, track?.title ?? "No track", 196, 120, W - 216, 40);
  g.fillStyle = "#a8a2c4";
  fitText(g, track?.artist ?? "", 196, 160, W - 216, 26, "500");

  if (foot.big) {
    g.fillStyle = css(accent); g.textAlign = "right";
    g.font = "800 64px 'Hiragino Sans','Yu Gothic UI',sans-serif";
    g.fillText(foot.big, W - 24, H - 30);
    g.font = "600 16px 'Hiragino Sans','Yu Gothic UI',sans-serif"; g.fillStyle = "#a8a2c4";
    g.fillText("SCORE", W - 24, H - 96);
    g.textAlign = "left";
  }
  if (foot.note) {
    g.fillStyle = "#d9d4ee";
    fitText(g, foot.note, 24, H - 32, W - (foot.big ? 190 : 48), 22, "500");
  }
  if (foot.progress !== undefined) { // 再生位置のバー
    g.fillStyle = "#1b1830"; g.fillRect(24, H - 16, W - 48, 5);
    g.fillStyle = css(accent); g.fillRect(24, H - 16, (W - 48) * clamp(foot.progress, 0, 1), 5);
  }
  s.tex.needsUpdate = true;
}

/* ------------------------------------------------------------------ */
/* 本体                                                                */
/* ------------------------------------------------------------------ */

export default function DjBooth(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const autoRef = useRef<number | null>(null); // 「この曲につなぐ」ボタンのとき、フェーダーを自動で動かす先
  const apiRef = useRef<{
    setLabel: (deck: 0 | 1, t: DeckTrack | null) => void;
    setScreens: () => void;
  } | null>(null);

  useEffect(() => {
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch (e) {
      el.textContent = "3D表示（WebGL）を開始できませんでした。ブラウザのハードウェアアクセラレーションを確認してください。";
      console.error(e);
      return;
    }
    const dpr = Math.min(window.devicePixelRatio, 2);
    renderer.setPixelRatio(dpr);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    el.appendChild(renderer.domElement);
    renderer.domElement.style.touchAction = "none";

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(BG);
    scene.fog = new THREE.FogExp2(BG, 0.011);
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);

    // 金属や盤面が自然に光るように、部屋の環境光を使う
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    scene.environmentIntensity = 0.35;

    const engine = propsRef.current.engine;

    /* --- ライト --- */
    scene.add(new THREE.AmbientLight(0x8d86c8, 0.35));
    const key = new THREE.DirectionalLight(0xdfe6ff, 0.8);
    key.position.set(3, 10, 6);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: 1, far: 30 });
    key.shadow.camera.updateProjectionMatrix();
    key.shadow.bias = -0.0004; key.shadow.normalBias = 0.03;
    scene.add(key);
    const lightA = new THREE.PointLight(CYAN, 12, 11); lightA.position.set(-3, 1.8, 1); scene.add(lightA);
    const lightB = new THREE.PointLight(MAG, 12, 11); lightB.position.set(3, 1.8, 1); scene.add(lightB);

    /* --- 床（反射） --- */
    const floor = new Reflector(new THREE.PlaneGeometry(60, 60), {
      color: 0x8a86b0, textureWidth: 1024, textureHeight: 1024, clipBias: 0.003,
    });
    floor.rotation.x = -Math.PI / 2; floor.position.y = FLOOR_Y; scene.add(floor);
    const floorTint = new THREE.Mesh(
      new THREE.PlaneGeometry(60, 60),
      new THREE.MeshBasicMaterial({ color: BG, transparent: true, opacity: 0.8, depthWrite: false }),
    );
    floorTint.rotation.x = -Math.PI / 2; floorTint.position.y = FLOOR_Y + 0.01; scene.add(floorTint);
    const grid = new THREE.GridHelper(60, 60, CYAN, 0x2a2a55);
    grid.position.y = FLOOR_Y + 0.02;
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.28;
    scene.add(grid);

    /* --- 奥の壁とネオンのリング --- */
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(60, 24), new THREE.MeshBasicMaterial({ color: 0x07050f }));
    wall.position.set(0, 5, -9); scene.add(wall);
    const ringMagMat = new THREE.MeshBasicMaterial({ color: MAG });
    const ringCyanMat = new THREE.MeshBasicMaterial({ color: CYAN });
    const ringMag = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.05, 12, 120), ringMagMat);
    ringMag.position.set(0, 3.6, -6.2); scene.add(ringMag);
    const ringCyan = new THREE.Mesh(new THREE.TorusGeometry(2.8, 0.035, 12, 120), ringCyanMat);
    ringCyan.position.set(0, 3.6, -6.1); scene.add(ringCyan);
    [CYAN, MAG, VIOLET].forEach((c, i) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(18, 0.05, 0.05), new THREE.MeshBasicMaterial({ color: c }));
      m.position.set(0, -0.6 + i * 0.45, -8.9); scene.add(m);
    });

    /* --- ブース本体 --- */
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x14111f, roughness: 0.5, metalness: 0.35 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(9.0, 2.2, 4.6), bodyMat);
    body.position.set(0, -1.2, 0); scene.add(body);
    const top = new THREE.Mesh(new THREE.BoxGeometry(9.4, 0.1, 4.9), new THREE.MeshStandardMaterial({ color: 0x1b1730, roughness: 0.4, metalness: 0.5 }));
    top.position.y = -0.075; scene.add(top);
    for (const [x, c] of [[-2.35, CYAN], [2.35, MAG]] as const) {
      const e = new THREE.Mesh(new THREE.BoxGeometry(4.7, 0.045, 0.045), new THREE.MeshBasicMaterial({ color: c }));
      e.position.set(x, -0.03, 2.46); scene.add(e);
    }
    for (const x of [-4.7, 4.7]) {
      const e = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.045, 4.9), new THREE.MeshBasicMaterial({ color: x < 0 ? CYAN : MAG }));
      e.position.set(x, -0.03, 0); scene.add(e);
    }
    for (let i = 0; i < 11; i++) {
      const slit = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.2, 0.02), new THREE.MeshBasicMaterial({ color: i % 2 ? MAG : CYAN }));
      slit.position.set(-4 + i * 0.8, -1.15, 2.31); scene.add(slit);
    }

    /* --- 操作できる部品の登録 --- */
    const interactive: THREE.Mesh[] = [];
    // 見えない当たり判定。つまみより少し大きくして、掴みやすくする
    const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
    const addHit = (parent: THREE.Object3D, geo: THREE.BufferGeometry, data: Ctl, y = 0) => {
      const m = new THREE.Mesh(geo, hitMat);
      m.position.y = y; m.userData = data; parent.add(m); interactive.push(m);
    };
    const mark = (m: THREE.Mesh, data: Ctl) => { m.userData = data; interactive.push(m); };

    /* --- ターンテーブル --- */
    const vinylTex = makeVinylTexture();
    const makeDeck = (i: 0 | 1, accent: number) => {
      const g = new THREE.Group(); g.position.set(DECK_X[i], 0, DECK_Z);
      const base = new THREE.Mesh(
        new THREE.BoxGeometry(3.4, 0.24, 3.6),
        new THREE.MeshStandardMaterial({ color: 0x1d1930, roughness: 0.45, metalness: 0.5 }),
      );
      base.position.y = 0.12; g.add(base);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.5, 0.03, 12, 80), new THREE.MeshBasicMaterial({ color: accent }));
      ring.rotation.x = Math.PI / 2; ring.position.y = 0.25; g.add(ring);
      const platter = new THREE.Group(); platter.position.y = 0.26; g.add(platter);
      const metal = new THREE.Mesh(
        new THREE.CylinderGeometry(1.42, 1.42, 0.08, 72),
        new THREE.MeshStandardMaterial({ color: 0x9a97b8, roughness: 0.3, metalness: 0.8 }),
      );
      platter.add(metal); mark(metal, { kind: "platter", ch: i });
      const disc = new THREE.Mesh(
        new THREE.CylinderGeometry(1.3, 1.3, 0.04, 72),
        [new THREE.MeshStandardMaterial({ color: 0x0b0a12, roughness: 0.35 }),
         new THREE.MeshStandardMaterial({ map: vinylTex, roughness: 0.3, metalness: 0.2 }),
         new THREE.MeshStandardMaterial({ color: 0x0b0a12 })],
      );
      disc.position.y = 0.06; platter.add(disc); mark(disc, { kind: "platter", ch: i });
      const label = new THREE.Mesh(new THREE.CircleGeometry(0.5, 48), new THREE.MeshBasicMaterial({ map: makeLabel(null) }));
      label.rotation.x = -Math.PI / 2; label.position.y = 0.085; platter.add(label); mark(label, { kind: "platter", ch: i });
      const dots = new THREE.InstancedMesh(new THREE.SphereGeometry(0.02, 6, 6), new THREE.MeshBasicMaterial({ color: 0xe8e8e8 }), 72);
      const m4 = new THREE.Matrix4();
      for (let k = 0; k < 72; k++) {
        const a = (k / 72) * Math.PI * 2;
        m4.makeTranslation(Math.cos(a) * 1.37, 0.045, Math.sin(a) * 1.37);
        dots.setMatrixAt(k, m4);
      }
      dots.instanceMatrix.needsUpdate = true;
      platter.add(dots);
      // トーンアーム
      const arm = new THREE.Group(); arm.position.set(1.55, 0.42, -1.15); g.add(arm);
      const pivot = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.2, 20), new THREE.MeshStandardMaterial({ color: 0xc9c6e0, metalness: 0.8, roughness: 0.3 }));
      pivot.position.y = -0.1; arm.add(pivot);
      const tube = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 1.5), new THREE.MeshStandardMaterial({ color: 0xd8d5ee, metalness: 0.9, roughness: 0.25 }));
      tube.position.z = 0.75; arm.add(tube);
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.06, 0.22), new THREE.MeshStandardMaterial({ color: 0x22202e, metalness: 0.5 }));
      head.position.z = 1.55; arm.add(head);
      const cw = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.16, 16), new THREE.MeshStandardMaterial({ color: 0x14111f, metalness: 0.7 }));
      cw.rotation.x = Math.PI / 2; cw.position.z = -0.2; arm.add(cw);
      // PLAY / LOAD ボタン
      const playMat = new THREE.MeshStandardMaterial({ color: 0x103a36, emissive: 0x00ffc8, emissiveIntensity: 0.05, roughness: 0.4 });
      const playBtn = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.08, 0.3), playMat);
      playBtn.position.set(-0.55, 0.28, 1.66); g.add(playBtn); mark(playBtn, { kind: "play", ch: i });
      const loadBtn = new THREE.Mesh(
        new THREE.BoxGeometry(0.8, 0.08, 0.3),
        new THREE.MeshStandardMaterial({ color: 0x2a2450, emissive: VIOLET, emissiveIntensity: 0.25, roughness: 0.4 }),
      );
      loadBtn.position.set(0.55, 0.28, 1.66); g.add(loadBtn); mark(loadBtn, { kind: "load", ch: i });
      const lp = textSprite("▶ PLAY / STOP", "#9fd8d0", 1.0); lp.position.set(-0.55, 0.5, 1.66); g.add(lp);
      const ll = textSprite("LOAD 音源", "#b4a8f0", 0.8); ll.position.set(0.55, 0.5, 1.66); g.add(ll);
      const edge = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.03, 0.03), new THREE.MeshBasicMaterial({ color: accent }));
      edge.position.set(0, 0.04, 1.8); g.add(edge);
      const name = textSprite(i === 0 ? "DECK A" : "DECK B", css(accent), 1.0); name.position.set(0, 0.5, 2.15); g.add(name);
      scene.add(g);
      return { group: g, platter, label, arm, playMat, ringMat: ring.material as THREE.MeshBasicMaterial, baseColor: new THREE.Color(accent) };
    };
    const deckA = makeDeck(0, CYAN);
    const deckB = makeDeck(1, MAG);
    const decks = [deckA, deckB];

    // ピッチフェーダー（盤の左側）。奥が速く、手前が遅い
    const pitchKnobs: THREE.Group[] = [];
    ([0, 1] as const).forEach((i) => {
      const x = DECK_X[i] - 1.55;
      const slot = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.02, PITCH_LEN * 2), new THREE.MeshBasicMaterial({ color: 0x07060d }));
      slot.position.set(x, 0.27, PITCH_Z0); scene.add(slot);
      const k = new THREE.Group(); k.position.set(x, 0.31, PITCH_Z0); scene.add(k);
      k.add(new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.1, 0.12), new THREE.MeshStandardMaterial({ color: 0xece8f6, metalness: 0.5, roughness: 0.3 })));
      addHit(k, new THREE.BoxGeometry(0.4, 0.25, 0.4), { kind: "pitch", ch: i });
      pitchKnobs.push(k);
    });
    {
      const l = textSprite("PITCH", "#8d86a8", 0.5); l.position.set(DECK_X[0] - 1.55, 0.5, PITCH_Z0 + PITCH_LEN + 0.15); scene.add(l);
      const r = textSprite("PITCH", "#8d86a8", 0.5); r.position.set(DECK_X[1] - 1.55, 0.5, PITCH_Z0 + PITCH_LEN + 0.15); scene.add(r);
    }

    /* --- ミキサー --- */
    const mixer = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.3, 4), new THREE.MeshStandardMaterial({ color: 0x241f3c, roughness: 0.45, metalness: 0.4 }));
    mixer.position.set(0, 0, 0.1); scene.add(mixer);

    // VUメーター（実際の音量）
    const vuSegs: THREE.Mesh[][] = [[], []];
    [-0.95, 0.95].forEach((x, ch) => {
      for (let i = 0; i < 10; i++) {
        const seg = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.05, 0.07), new THREE.MeshBasicMaterial({ color: 0x202030 }));
        seg.position.set(x, 0.175, -1.7 + i * 0.1);
        scene.add(seg); vuSegs[ch].push(seg);
      }
    });

    // EQノブ: 奥から HIGH / MID / LOW。上下にドラッグして回す。ダブルクリックで0dBに戻す
    const bandColor = [AMB, MAG, CYAN];
    const eqGroups: THREE.Group[][] = [[], []];
    for (let row = 0; row < 3; row++) {
      const band = (2 - row) as 0 | 1 | 2;
      for (const ch of [0, 1] as const) {
        const g = new THREE.Group(); g.position.set(ch === 0 ? -0.45 : 0.45, 0.15, -1.4 + row * 0.55);
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.008, 8, 40), new THREE.MeshBasicMaterial({ color: bandColor[band] }));
        ring.rotation.x = Math.PI / 2; ring.position.y = 0.012; g.add(ring);
        const skirt = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.03, 28), new THREE.MeshStandardMaterial({ color: 0x0c0a14, roughness: 0.6, metalness: 0.3 }));
        skirt.position.y = 0.02; g.add(skirt);
        const knobBody = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 0.13, 28), new THREE.MeshStandardMaterial({ color: 0x1a1726, roughness: 0.55, metalness: 0.35 }));
        knobBody.position.y = 0.09; g.add(knobBody);
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.02, 28), new THREE.MeshStandardMaterial({ color: 0x5a5675, roughness: 0.3, metalness: 0.8 }));
        cap.position.y = 0.16; g.add(cap);
        const ind = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.012, 0.1), new THREE.MeshBasicMaterial({ color: 0xdcdcdc }));
        ind.position.set(0, 0.176, -0.055); g.add(ind);
        addHit(g, new THREE.CylinderGeometry(0.25, 0.25, 0.3, 14), { kind: "eq", ch, band }, 0.1);
        scene.add(g);
        eqGroups[ch][band] = g;
      }
      const l = textSprite(BAND_NAME[band], "#8d86a8", 0.4);
      l.position.set(0, 0.28, -1.4 + row * 0.55); scene.add(l);
    }

    // チャンネルフェーダー: 奥が大きい、手前が小さい
    const chKnobs: THREE.Group[] = [];
    ([0, 1] as const).forEach((ch) => {
      const x = ch === 0 ? -0.85 : 0.85;
      const s = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.02, 0.9), new THREE.MeshBasicMaterial({ color: 0x07060d }));
      s.position.set(x, 0.16, 0.3); scene.add(s);
      const k = new THREE.Group(); k.position.set(x, 0.2, CH_Z0 - CH_LEN); scene.add(k);
      k.add(new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.09, 0.13), new THREE.MeshStandardMaterial({ color: 0xece8f6, metalness: 0.5, roughness: 0.3 })));
      addHit(k, new THREE.BoxGeometry(0.4, 0.25, 0.4), { kind: "chfader", ch });
      chKnobs.push(k);
      const l = textSprite(ch === 0 ? "CH A" : "CH B", "#8d86a8", 0.4); l.position.set(x, 0.3, 0.8); scene.add(l);
    });

    // クロスフェーダー
    const faderY = 0.2;
    const slot = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.03, 0.12), new THREE.MeshBasicMaterial({ color: 0x07060d }));
    slot.position.set(0, 0.16, 1.75); scene.add(slot);
    const slotGlow = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.01, 0.02), new THREE.MeshBasicMaterial({ color: VIOLET }));
    slotGlow.position.set(0, 0.17, 1.84); scene.add(slotGlow);
    const knob = new THREE.Mesh(
      new THREE.BoxGeometry(0.28, 0.2, 0.42),
      new THREE.MeshStandardMaterial({ color: 0xece8f6, roughness: 0.3, metalness: 0.5, emissive: 0x7c5cff, emissiveIntensity: 0.35 }),
    );
    knob.position.set(-FADER_HALF, faderY + 0.05, 1.75); scene.add(knob);
    addHit(knob, new THREE.BoxGeometry(0.55, 0.3, 0.7), { kind: "xfader" });
    const faderHint = textSprite("A ← クロスフェーダー → B", "#a8a2c4", 1.9);
    faderHint.position.set(0, 0.62, 2.28); scene.add(faderHint);

    // モード切替パッド
    const padColors = [CYAN, VIOLET, AMB];
    const pads = MODES.map((m, i) => {
      const x = (i - 1) * 0.7;
      const mat = new THREE.MeshStandardMaterial({ color: padColors[i], emissive: padColors[i], emissiveIntensity: 0.1 });
      const pad = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.1, 0.42), mat);
      pad.position.set(x, 0.2, 1.15); scene.add(pad); mark(pad, { kind: "pad", mode: m });
      const lab = textSprite(MODE_LABEL[m], "#c9c3e0", 0.78);
      lab.position.set(x, 0.42, 0.88); scene.add(lab);
      return { pad, mode: m };
    });

    /* --- 上部モニター 3枚 --- */
    const screenGroup = new THREE.Group(); screenGroup.position.set(0, 2.75, -2.9); scene.add(screenGroup);
    const SW = 2.3, SH = 1.3;
    const scrL = makeScreen(SW, SH, CYAN); scrL.mesh.position.set(-2.75, 0, 0); screenGroup.add(scrL.mesh);
    const scrC = makeScreen(SW, SH, VIOLET); screenGroup.add(scrC.mesh);
    const scrR = makeScreen(SW, SH, MAG); scrR.mesh.position.set(2.75, 0, 0); screenGroup.add(scrR.mesh);
    for (const x of [-4.1, 4.1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 3.6, 0.12), bodyMat);
      post.position.set(x, -1.0, -0.25); screenGroup.add(post);
    }
    const screens = [scrL, scrR];
    const imgs: (HTMLImageElement | null)[] = [null, null];
    const imgKeys = ["", ""];
    const renderScreens = () => {
      const p = propsRef.current;
      const tracks = [p.trackA, p.trackB];
      ([0, 1] as const).forEach((i) => {
        const st = p.engine.decks[i];
        const isActive = p.active === i;
        const foot: Foot = {};
        if (st.hasAudio) { foot.progress = st.duration ? st.pos / st.duration : 0; foot.left = `${timeStr(st.pos)} / ${timeStr(st.duration)}`; }
        if (isActive) {
          foot.note = st.hasAudio ? `♪ ${st.name}` : "LOAD で手元の音源を読み込めます";
        } else {
          foot.big = p.nextScore !== undefined ? String(p.nextScore) : undefined;
          foot.note = p.nextReason;
        }
        const heading = `DECK ${i === 0 ? "A" : "B"} · ${isActive ? "NOW" : "NEXT · " + MODE_LABEL[p.mode]}`;
        drawTrackScreen(screens[i], i === 0 ? CYAN : MAG, heading, tracks[i], imgs[i], foot);
      });
    };

    /* --- スピーカー --- */
    const woofers: THREE.Mesh[] = [];
    const speakerRings: THREE.MeshBasicMaterial[] = [];
    for (const sx of [-6.0, 6.0]) {
      const sp = new THREE.Group(); sp.position.set(sx, FLOOR_Y + 1.7, -1.2); sp.rotation.y = sx < 0 ? 0.3 : -0.3; scene.add(sp);
      sp.add(new THREE.Mesh(new THREE.BoxGeometry(1.6, 3.4, 1.4), new THREE.MeshStandardMaterial({ color: 0x100e1a, roughness: 0.55, metalness: 0.3 })));
      const woofer = new THREE.Mesh(
        new THREE.CylinderGeometry(0.55, 0.38, 0.18, 36).rotateX(Math.PI / 2),
        new THREE.MeshStandardMaterial({ color: 0x07060d, roughness: 0.8 }),
      );
      woofer.position.set(0, -0.5, 0.72); sp.add(woofer); woofers.push(woofer);
      const wring = new THREE.Mesh(new THREE.TorusGeometry(0.6, 0.03, 8, 40), new THREE.MeshBasicMaterial({ color: CYAN }));
      wring.position.set(0, -0.5, 0.72); sp.add(wring); speakerRings.push(wring.material as THREE.MeshBasicMaterial);
      const tw = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.16, 0.12, 24).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x07060d, roughness: 0.7 }));
      tw.position.set(0, 0.85, 0.71); sp.add(tw);
      const twr = new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.02, 8, 32), new THREE.MeshBasicMaterial({ color: MAG }));
      twr.position.set(0, 0.85, 0.71); sp.add(twr);
    }

    /* --- トラスとムービングヘッド --- */
    const trussMat = new THREE.MeshStandardMaterial({ color: 0x2a2640, roughness: 0.5, metalness: 0.7 });
    for (const z of [-3.6, -3.95]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(11, 0.1, 0.1), trussMat);
      bar.position.set(0, 5.9, z); scene.add(bar);
    }
    for (const x of [-5.5, 5.5]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, 8.2, 0.14), trussMat);
      post.position.set(x, 1.8, -3.78); scene.add(post);
    }
    const headsGroup = new THREE.Group(); scene.add(headsGroup);
    const heads = [-3.9, -1.3, 1.3, 3.9].map((x, i) => {
      const color = i % 2 ? MAG : CYAN;
      const g = new THREE.Group(); g.position.set(x, 5.75, -3.78); headsGroup.add(g);
      const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.26, 0.4, 20), new THREE.MeshStandardMaterial({ color: 0x15121f, metalness: 0.6, roughness: 0.4 }));
      housing.position.y = -0.2; g.add(housing);
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.18, 20), new THREE.MeshBasicMaterial({ color }));
      lens.rotation.x = Math.PI / 2; lens.position.y = -0.41; g.add(lens);
      const geo = new THREE.ConeGeometry(1.15, 7.2, 36, 1, true);
      geo.translate(0, -3.6, 0); // 先端が器具の位置、下に向かって広がる
      const beam = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false,
      }));
      beam.position.y = -0.4; g.add(beam);
      return { g, beam, lens, phase: i * 1.7 };
    });

    /* --- レーザー（円すい状に回る細い線） --- */
    const lasersGroup = new THREE.Group(); scene.add(lasersGroup);
    const lasers = [-3.9, -1.3, 1.3, 3.9].map((x, i) => {
      const g = new THREE.Group(); g.position.set(x, 5.4, -3.78); lasersGroup.add(g);
      const pts: number[] = [];
      const K = 9;
      for (let k = 0; k < K; k++) {
        const phi = (k / K) * Math.PI * 2, th = 0.42;
        pts.push(0, 0, 0, Math.sin(th) * Math.cos(phi) * 11, -Math.cos(th) * 11, Math.sin(th) * Math.sin(phi) * 11);
      }
      const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
      const mat = new THREE.LineBasicMaterial({ color: i % 2 ? 0x39ff88 : 0x00ffd0, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
      g.add(new THREE.LineSegments(geo, mat));
      return { g, mat, phase: i * 1.3 };
    });
    lasersGroup.visible = false;

    /* --- ただよう粒子 --- */
    const N = 260;
    const pos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) { pos[i * 3] = (Math.random() - 0.5) * 22; pos[i * 3 + 1] = FLOOR_Y + Math.random() * 9; pos[i * 3 + 2] = (Math.random() - 0.5) * 16 - 1; }
    const pg = new THREE.BufferGeometry(); pg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const dust = new THREE.Points(pg, new THREE.PointsMaterial({ color: 0x9fb8ff, size: 0.05, transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false }));
    scene.add(dust);

    // 影を落とす・受ける（光を受ける素材だけ）
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.material instanceof THREE.MeshStandardMaterial) { m.castShadow = true; m.receiveShadow = true; }
    });

    /* --- 後処理（ブルーム） --- */
    const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: 4 }));
    composer.setPixelRatio(dpr);
    composer.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(2, 2), 0.5, 0.35, 0.72);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());

    /* --- 表示メッセージ（操作中の数値） --- */
    let hudTimer = 0;
    const showHud = (text: string, ms = 1100) => {
      const h = hudRef.current;
      if (!h) return;
      h.textContent = text; h.style.opacity = "1";
      window.clearTimeout(hudTimer);
      hudTimer = window.setTimeout(() => { h.style.opacity = "0"; }, ms);
    };
    const deckName = (ch: number) => (ch === 0 ? "DECK A" : "DECK B");

    /* --- 操作 --- */
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const hit = new THREE.Vector3();
    const planeAt = (y: number) => new THREE.Plane(new THREE.Vector3(0, 1, 0), -y);
    const rayPoint = (y: number): THREE.Vector3 | null => raycaster.ray.intersectPlane(planeAt(y), hit);
    let faderT = 0; // クロスフェーダー。0 = A、1 = B
    let lastCross = -1;
    let drag: Drag | null = null;
    let controls: OrbitControls | null = null;
    let lastKey = "", lastTime = 0;

    const setPointer = (e: PointerEvent) => {
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
    };
    const faderText = (ch: 0 | 1) => `${deckName(ch)}  FADER  ${Math.round(engine.decks[ch].fader * 100)}%`;
    const eqText = (ch: 0 | 1, band: 0 | 1 | 2) => {
      const db = eqDb(engine.decks[ch].eq[band]);
      return `${deckName(ch)}  ${BAND_NAME[band]}  ${db <= -39.5 ? "KILL" : (db >= 0 ? "+" : "") + db.toFixed(1) + " dB"}`;
    };
    const pitchText = (ch: 0 | 1) => {
      const v = engine.decks[ch].pitch * PITCH_RANGE * 100;
      return `${deckName(ch)}  PITCH  ${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;
    };

    const onDown = (e: PointerEvent) => {
      setPointer(e);
      const h = raycaster.intersectObjects(interactive, false)[0];
      if (!h) return;
      const u = h.object.userData as Ctl;
      if (controls) controls.enabled = false; // つまみを掴んでいる間は、カメラを動かさない
      engine.ensure(); // 音を出す準備（ブラウザの仕様で、操作のあとに必要）
      const key = `${u.kind}:${u.ch ?? ""}:${u.band ?? ""}`;
      const now = performance.now();
      const dbl = key === lastKey && now - lastTime < 350; // ダブルクリックで初期値に戻す
      lastKey = key; lastTime = now;
      const ch = (u.ch ?? 0) as 0 | 1;
      const pp = propsRef.current;

      switch (u.kind) {
        case "pad": pp.onModeChange(u.mode!); return;
        case "play": engine.setPlaying(ch, !engine.decks[ch].playing); return;
        case "load": pp.onRequestLoad(ch); return;
        case "eq": {
          const band = u.band!;
          if (dbl) { engine.setEq(ch, band, 0.5); showHud(eqText(ch, band)); return; }
          drag = { kind: "eq", ch, band, startY: e.clientY, startV: engine.decks[ch].eq[band] };
          break;
        }
        case "chfader": {
          if (dbl) { engine.setFader(ch, 1); showHud(faderText(ch)); return; }
          const pt = rayPoint(0.25); if (!pt) return;
          drag = { kind: "chfader", ch, offset: chKnobs[ch].position.z - pt.z };
          break;
        }
        case "pitch": {
          if (dbl) { engine.setPitch(ch, 0); showHud(pitchText(ch)); return; }
          const pt = rayPoint(0.31); if (!pt) return;
          drag = { kind: "pitch", ch, offset: pitchKnobs[ch].position.z - pt.z };
          break;
        }
        case "xfader": {
          const pt = rayPoint(faderY + 0.05); if (!pt) return;
          autoRef.current = null; // 手で動かすときは、自動スライドをやめる
          engine.cancelMix();
          drag = { kind: "xfader", ch: 0, offset: knob.position.x - pt.x };
          break;
        }
        case "platter": {
          const pt = rayPoint(PLATTER_Y); if (!pt) return;
          engine.scratchBegin(ch);
          drag = { kind: "platter", ch, lastAngle: Math.atan2(pt.z - DECK_Z, pt.x - DECK_X[ch]) };
          break;
        }
      }
      if (drag) renderer.domElement.setPointerCapture(e.pointerId);
    };

    const onMove = (e: PointerEvent) => {
      setPointer(e);
      if (!drag) {
        const h = raycaster.intersectObjects(interactive, false)[0];
        const k = (h?.object.userData as Ctl | undefined)?.kind;
        renderer.domElement.style.cursor = !k ? "default" : k === "eq" ? "ns-resize" : k === "platter" ? "grab" : "pointer";
        return;
      }
      const ch = drag.ch;
      switch (drag.kind) {
        case "eq": {
          const v = drag.startV! + (drag.startY! - e.clientY) / 160; // 上へ動かすと大きくなる
          engine.setEq(ch, drag.band!, v);
          showHud(eqText(ch, drag.band!));
          break;
        }
        case "chfader": {
          const pt = rayPoint(0.25); if (!pt) break;
          engine.setFader(ch, (CH_Z0 - (pt.z + drag.offset!)) / CH_LEN);
          showHud(faderText(ch));
          break;
        }
        case "pitch": {
          const pt = rayPoint(0.31); if (!pt) break;
          engine.setPitch(ch, (PITCH_Z0 - (pt.z + drag.offset!)) / PITCH_LEN);
          showHud(pitchText(ch));
          break;
        }
        case "xfader": {
          const pt = rayPoint(faderY + 0.05); if (!pt) break;
          faderT = clamp((pt.x + drag.offset! + FADER_HALF) / (FADER_HALF * 2), 0, 1);
          showHud(`CROSSFADER  A ${Math.round((1 - faderT) * 100)} : ${Math.round(faderT * 100)} B`);
          break;
        }
        case "platter": {
          const pt = rayPoint(PLATTER_Y); if (!pt) break;
          const a = Math.atan2(pt.z - DECK_Z, pt.x - DECK_X[ch]);
          let d = a - drag.lastAngle!;
          d = Math.atan2(Math.sin(d), Math.cos(d)); // -π〜π にそろえる
          drag.lastAngle = a;
          decks[ch].platter.rotation.y -= d; // 盤が指に付いてくる
          engine.scratchAdd(ch, d);
          showHud(`${deckName(ch)}  SCRATCH  ${engine.decks[ch].rate >= 0 ? "" : "◀ "}${Math.abs(engine.decks[ch].rate).toFixed(1)}x`);
          break;
        }
      }
    };

    const onUp = (e: PointerEvent) => {
      if (controls) controls.enabled = true;
      if (!drag) return;
      const d = drag; drag = null;
      if (renderer.domElement.hasPointerCapture(e.pointerId)) renderer.domElement.releasePointerCapture(e.pointerId);
      if (d.kind === "platter") engine.scratchEnd(d.ch);
      if (d.kind === "xfader") {
        // 「次の候補」側へ振り切ったら、次の曲につなぐ
        const p = propsRef.current;
        const idle = p.active === 0 ? p.trackB : p.trackA;
        const toIdle = p.active === 0 ? faderT > 0.92 : faderT < 0.08;
        if (idle && toIdle) p.onCommit();
      }
    };
    // 自分のイベントを先に登録する（OrbitControls より先に動かすため）
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointermove", onMove);
    renderer.domElement.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointercancel", onUp);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.5, 0);
    controls.enableDamping = true; controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.minDistance = 4; controls.maxDistance = 24;
    controls.minPolarAngle = 0.2; controls.maxPolarAngle = Math.PI * 0.49;
    controls.autoRotateSpeed = 0.7;

    /* --- サイズ --- */
    let firstFit = true;
    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (w < 2 || h < 2) return;
      renderer.setSize(w, h);
      composer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      if (firstFit) { // 最初だけ、画面の形に合わせてカメラの距離を決める
        firstFit = false;
        const k = Math.max(1, 1.5 / camera.aspect);
        camera.position.set(0, 5.4 * k, 11.8 * k);
        controls!.update();
      }
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);

    /* --- 曲の変更をシーンへ反映 --- */
    apiRef.current = {
      setLabel: (deck, t) => {
        const mat = decks[deck].label.material as THREE.MeshBasicMaterial;
        mat.map?.dispose();
        mat.map = makeLabel(t);
        mat.needsUpdate = true;
      },
      setScreens: () => {
        const p = propsRef.current;
        ([0, 1] as const).forEach((i) => {
          const url = (i === 0 ? p.trackA : p.trackB)?.image ?? "";
          if (url !== imgKeys[i]) {
            imgKeys[i] = url; imgs[i] = null;
            if (url) loadImage(url, (img) => { if (imgKeys[i] === url) { imgs[i] = img; renderScreens(); } });
          }
        });
        renderScreens();
      },
    };
    apiRef.current.setLabel(0, propsRef.current.trackA);
    apiRef.current.setLabel(1, propsRef.current.trackB);
    apiRef.current.setScreens();

    /* --- アニメーション --- */
    const clock = new THREE.Clock();
    let raf = 0, frame = 0, lastHint = 0;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // 曲調に合わせた雰囲気。いまの色・霧・速さを、目標へ2秒ほどかけて近づける（曲が変わっても、急に色が変わらない）
    const amb = {
      mag: new THREE.Color(NEUTRAL.ring1), cyan: new THREE.Color(NEUTRAL.ring2), bg: new THREE.Color(NEUTRAL.bg), fog: new THREE.Color(NEUTRAL.fog),
      dust: new THREE.Color(NEUTRAL.dust), density: NEUTRAL.fogDensity, speed: NEUTRAL.speed, glow: NEUTRAL.glow,
    };
    const hsl = { h: 0, s: 0, l: 0 };
    const ambTo = { mag: new THREE.Color(), cyan: new THREE.Color(), bg: new THREE.Color(), fog: new THREE.Color(), dust: new THREE.Color() };
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(clock.getDelta(), 0.05);
      const t = clock.elapsedTime;
      const p = propsRef.current;
      frame++;

      engine.update(dt);
      if (engine.mixing) { faderT = engine.cross; autoRef.current = null; lastCross = faderT; } // オートミックス中は、エンジンの動きにフェーダーを合わせる
      if (!drag && autoRef.current !== null) { // ボタンで曲をつないだとき、フェーダーがゆっくり動く
        faderT += (autoRef.current - faderT) * Math.min(1, dt * 2.5);
        if (Math.abs(autoRef.current - faderT) < 0.004) { faderT = autoRef.current; autoRef.current = null; }
      }
      if (Math.abs(faderT - lastCross) > 0.0005) { engine.setCross(faderT); lastCross = faderT; }
      knob.position.x = -FADER_HALF + faderT * FADER_HALF * 2;

      // 「再生しているのに聞こえない」ときは、理由を伝える（クロスフェーダーが逆側にある、など）
      if (frame % 30 === 0 && performance.now() - lastHint > 8000) {
        for (const i of [0, 1] as const) {
          const st = engine.decks[i];
          if (st.hasAudio && st.playing && engine.audibility(i) < 0.03) {
            const why = st.fader < 0.2 ? "チャンネルフェーダーが下がっています" : `クロスフェーダーが ${i === 0 ? "B" : "A"} 側です`;
            showHud(`${deckName(i)} は再生中ですが、聞こえません。${why}`, 3500);
            lastHint = performance.now();
            break;
          }
        }
      }

      // 雰囲気（曲調）: 目標の色・霧・速さへ近づける
      const ambTarget = p.ambience ?? NEUTRAL;
      const ak = 1 - Math.exp(-dt * 1.5);
      amb.mag.lerp(ambTo.mag.setHex(ambTarget.ring1), ak); amb.cyan.lerp(ambTo.cyan.setHex(ambTarget.ring2), ak);
      amb.bg.lerp(ambTo.bg.setHex(ambTarget.bg), ak); amb.fog.lerp(ambTo.fog.setHex(ambTarget.fog), ak); amb.dust.lerp(ambTo.dust.setHex(ambTarget.dust), ak);
      amb.density += (ambTarget.fogDensity - amb.density) * ak; amb.speed += (ambTarget.speed - amb.speed) * ak; amb.glow += (ambTarget.glow - amb.glow) * ak;
      (scene.background as THREE.Color).copy(amb.bg);
      (scene.fog as THREE.FogExp2).color.copy(amb.fog); (scene.fog as THREE.FogExp2).density = amb.density;
      (dust.material as THREE.PointsMaterial).color.copy(amb.dust);
      const tune = p.lightTune ?? DEFAULT_TUNE;
      const spd = amb.speed * tune.speed; // 動きの速さ（雰囲気 × 調整）
      const hueShift = (c: THREE.Color) => { if (tune.hue) { c.getHSL(hsl); c.setHSL((hsl.h + tune.hue / 360) % 1, hsl.s, hsl.l); } return c; };

      // 音があるときは実際の低音、ないときは弱い見た目のビート
      const audible = engine.audible;
      const fake = reduceMotion ? 0.3 : Math.exp(-(((t * BPM * spd) / 60) % 1) * 4.5);
      const beat = audible ? clamp((engine.bass - 0.4) / 0.45, 0, 1) : fake * 0.3;
      const activity = audible ? 1 : p.trackA || p.trackB ? 0.4 : 0.15;

      // 操作部品の見た目を、エンジンの状態に合わせる
      ([0, 1] as const).forEach((i) => {
        const st = engine.decks[i];
        chKnobs[i].position.z = CH_Z0 - st.fader * CH_LEN;
        pitchKnobs[i].position.z = PITCH_Z0 - st.pitch * PITCH_LEN;
        for (let b = 0; b < 3; b++) eqGroups[i][b].rotation.y = -(st.eq[b] - 0.5) * 4.7;
        const d = decks[i];
        d.playMat.emissiveIntensity += ((st.playing ? 1.2 : 0.05) - d.playMat.emissiveIntensity) * Math.min(1, dt * 12);
        // 盤の回転: 再生速度と同じ。つかんでいる間は、指の動きがそのまま回転になる
        if (!st.scratching && !reduceMotion) d.platter.rotation.y -= st.rate * OMEGA0 * dt;
        // トーンアーム: 再生中は盤に降り、曲の進みに合わせて内側へ
        const on = st.playing || Math.abs(st.rate) > 0.05;
        const progress = st.hasAudio && st.duration ? st.pos / st.duration : (t * 0.012 + i * 0.4) % 1;
        const target = on ? -0.2 - 0.4 * progress : 0.55;
        d.arm.rotation.y += (target - d.arm.rotation.y) * Math.min(1, dt * 3);
      });

      // デッキのネオン（クロスフェーダーの位置に合わせて明るさが変わる）
      const wA = 1 - faderT, wB = faderT;
      const aGlow = 0.45 + wA * 0.8 + (engine.decks[0].playing ? beat * 0.5 : 0);
      const bGlow = 0.45 + wB * 0.8 + (engine.decks[1].playing ? beat * 0.5 : 0);
      deckA.ringMat.color.copy(deckA.baseColor).multiplyScalar(aGlow);
      deckB.ringMat.color.copy(deckB.baseColor).multiplyScalar(bGlow);
      lightA.intensity = 5 + wA * 10 + beat * 6;
      lightB.intensity = 5 + wB * 10 + beat * 6;

      // 背面のネオンのリングとスピーカー
      const neon = p.lightStyle === "off" ? 0.35 : 0; // 照明なしのときは、ネオンの輪を少し明るく
      hueShift(ringMagMat.color.copy(amb.mag)).multiplyScalar((0.7 + neon + beat * 0.9 * activity) * amb.glow * tune.bright);
      hueShift(ringCyanMat.color.copy(amb.cyan)).multiplyScalar((0.7 + neon + beat * 0.7 * activity) * amb.glow * tune.bright);
      const wScale = 1 + 0.07 * beat * activity;
      woofers.forEach((w) => w.scale.set(wScale, wScale, 1 + 0.4 * beat * activity));
      speakerRings.forEach((m) => hueShift(m.color.copy(amb.cyan)).multiplyScalar((0.6 + beat * activity) * amb.glow * tune.bright));

      // VUメーター（各チャンネルの実際の音量）
      ([0, 1] as const).forEach((ch) => {
        const lit = engine.level(ch) * 10;
        vuSegs[ch].forEach((s, i) => {
          const m = s.material as THREE.MeshBasicMaterial;
          if (i < lit) m.color.setHex(i < 6 ? CYAN : i < 8 ? AMB : MAG).multiplyScalar(1.3);
          else m.color.setHex(0x1a1a28);
        });
      });

      // パッド
      pads.forEach(({ pad, mode }) => {
        const on = mode === p.mode;
        const m = pad.material as THREE.MeshStandardMaterial;
        m.emissiveIntensity += ((on ? 1.4 : 0.08) - m.emissiveIntensity) * Math.min(1, dt * 10);
        pad.position.y = on ? 0.17 : 0.2;
      });

      // 左右のモニター（再生位置の更新）
      if (frame % 8 === 0 && (engine.decks[0].hasAudio || engine.decks[1].hasAudio)) renderScreens();

      // 中央モニター（スペクトラム）
      if (frame % 2 === 0) {
        const g = scrC.g, W = g.canvas.width, H = g.canvas.height;
        g.fillStyle = "#05040c"; g.fillRect(0, 0, W, H);
        g.fillStyle = css(VIOLET); g.globalAlpha = 0.14; g.fillRect(0, 0, W, 44); g.globalAlpha = 1;
        g.fillStyle = css(VIOLET); g.font = "700 22px 'Hiragino Sans','Yu Gothic UI',sans-serif";
        g.textAlign = "left"; g.textBaseline = "middle"; g.fillText(audible ? "SPECTRUM" : "SPECTRUM · NO SIGNAL", 20, 23);
        const spec = engine.spectrum();
        const bars = 32, bw = (W - 48) / bars;
        for (let i = 0; i < bars; i++) {
          const bin = 1 + Math.floor(Math.pow(i / bars, 1.8) * 110);
          const v = audible ? spec[bin] / 255 : 0.05 + 0.04 * (0.5 + 0.5 * Math.sin(i * 0.7 + t * 2));
          const bh = clamp(v, 0, 1) * (H - 90);
          const grad = g.createLinearGradient(0, H - 20 - bh, 0, H - 20);
          grad.addColorStop(0, css(MAG)); grad.addColorStop(1, css(CYAN));
          g.fillStyle = grad;
          g.fillRect(24 + i * bw + 1.5, H - 20 - bh, bw - 3, bh);
        }
        scrC.tex.needsUpdate = true;
      }

      // 照明（種類は LIGHT_STYLES）
      const ls = p.lightStyle;
      const sway = reduceMotion ? 0 : 1;
      const useHeads = ls !== "off" && ls !== "laser";
      headsGroup.visible = useHeads;
      lasersGroup.visible = ls === "laser";
      bloom.strength = (ls === "off" ? 0.72 : 0.5) * (0.85 + 0.15 * amb.glow) * (0.4 + 0.6 * tune.bright); // 照明がないときは、ネオンの光を少し強く
      const kick = engine.audible ? engine.kick : 0;
      if (useHeads) {
        const tmp = new THREE.Color();
        heads.forEach((h, i) => {
          const mat = h.beam.material as THREE.MeshBasicMaterial;
          let rz = 0, rx = 0, op = 0.07 + 0.09 * beat * activity, w = 1;
          const left = i < 2 ? -1 : 1;
          if (ls === "beams") {
            rz = Math.sin(t * 0.8 * spd + h.phase) * 0.5 * sway; rx = Math.cos(t * 0.6 * spd + h.phase * 1.3) * 0.32 * sway;
            tmp.copy(i % 2 ? amb.mag : amb.cyan);
          } else if (ls === "fan") {
            const open = (0.55 + 0.5 * Math.sin(t * 0.7 * spd)) * sway + 0.15; // 0.15〜1.2
            rz = left * open * (i % 2 ? 0.55 : 1); rx = 0.1 * Math.sin(t * 0.5 + i) * sway;
            tmp.copy(i % 2 ? amb.mag : amb.cyan);
          } else if (ls === "strobe") {
            const flick = Math.floor(t * 14 * Math.max(0.3, tune.speed)) % 2 ? 0.06 : 0;
            op = 0.02 + flick * activity + 0.5 * kick * activity; w = 0.7;
            tmp.setHex(0xe8f0ff);
          } else if (ls === "sunset") {
            rz = Math.sin(t * 0.35 * tune.speed + h.phase) * 0.38 * sway; rx = Math.cos(t * 0.27 * tune.speed + h.phase) * 0.2 * sway;
            tmp.setHSL(i % 2 ? 0.93 : 0.08, 0.9, 0.55); op = 0.07 + 0.07 * beat * activity; w = 1.5;
          } else { // rainbow
            rz = Math.sin(t * 0.6 * tune.speed + h.phase) * 0.45 * sway; rx = Math.cos(t * 0.5 * tune.speed + h.phase * 1.3) * 0.3 * sway;
            tmp.setHSL((t * 0.06 * tune.speed + i * 0.25) % 1, 0.85, 0.55);
          }
          h.g.rotation.z = rz; h.g.rotation.x = rx;
          hueShift(tmp);
          mat.color.copy(tmp); mat.opacity = Math.min(1, op * tune.bright);
          h.beam.scale.set(w, 1, w);
          (h.lens.material as THREE.MeshBasicMaterial).color.copy(tmp);
        });
      } else if (ls === "laser") {
        lasers.forEach((l, i) => {
          l.g.rotation.y = t * (0.5 + 0.15 * i) * tune.speed * (i % 2 ? -1 : 1) * sway + l.phase;
          l.g.rotation.x = Math.sin(t * 0.4 + l.phase) * 0.25 * sway;
          l.mat.opacity = Math.min(1, (0.45 + 0.4 * Math.min(1, beat * activity + kick * 0.5)) * tune.bright);
        });
      }

      dust.rotation.y += dt * 0.015 * spd;
      controls!.autoRotate = p.tour && !reduceMotion;
      controls!.update();
      composer.render(dt);
    };
    tick();

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(hudTimer);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointermove", onMove);
      renderer.domElement.removeEventListener("pointerup", onUp);
      renderer.domElement.removeEventListener("pointercancel", onUp);
      engine.scratchEnd(0); engine.scratchEnd(1);
      controls?.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose?.();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => {
          (x as THREE.MeshBasicMaterial).map?.dispose?.();
          x.dispose();
        });
      });
      envTex.dispose(); pmrem.dispose();
      floor.getRenderTarget().dispose();
      composer.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      apiRef.current = null;
    };
  }, []);

  // 曲が変わったら、ターンテーブルのラベルとモニターを差し替える
  const keyA = props.trackA ? `${props.trackA.artist}|${props.trackA.title}|${props.trackA.image ?? ""}` : "";
  const keyB = props.trackB ? `${props.trackB.artist}|${props.trackB.title}|${props.trackB.image ?? ""}` : "";
  useEffect(() => { apiRef.current?.setLabel(0, props.trackA); apiRef.current?.setScreens(); }, [keyA]);
  useEffect(() => { apiRef.current?.setLabel(1, props.trackB); apiRef.current?.setScreens(); }, [keyB]);
  useEffect(() => { apiRef.current?.setScreens(); }, [props.active, props.mode, props.nextScore, props.nextReason]);
  useEffect(() => { autoRef.current = props.active; }, [props.active]);

  return (
    <>
      <div ref={host} className="booth" role="img" aria-label="3D DJブース。ターンテーブル、ミキサー、クロスフェーダーを操作できます。" />
      <div ref={hudRef} className="hud" aria-live="polite" />
    </>
  );
}
