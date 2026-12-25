/**
 * Procedural 3D Architectural Canvas Engine — "The Floating Stoa Colonnade"
 * High-density classical Greek Stoa & NieR Copied City sculptural architecture:
 * - Fine stepped entablature cornices & slender classical Stoa colonnades
 * - Delicate tall vertical fenestration slits (never chunky square holes)
 * - Tapered inverted gothic/classical spires & floating marble fragments
 * - Concentric engraved astrolabe rings with 72 degree ticks
 * - Soft atmospheric radial horizon mist & vertical-streaked still water reflection
 */

export type AtmosphereId = "day" | "night" | "cerulean" | "dawn";

export interface AtmospherePalette {
  id: AtmosphereId;
  labelZh: string;
  labelEn: string;
  isDark: boolean;
  skyTop: string;
  skyMid: string;
  skyLow: string;
  horizonGlow: string;
  waterTop: string;
  waterMid: string;
  waterBottom: string;
  vortex: string;
  litFace: [number, number, number];
  midFace: [number, number, number];
  darkFace: [number, number, number];
  windowFill: string;
  edgeStroke: string;
  ringStroke: string;
  fragmentLit: string;
  fragmentDark: string;
  accentTint?: [number, number, number];
}

export const ATMOSPHERES: Record<AtmosphereId, AtmospherePalette> = {
  day: {
    id: "day",
    labelZh: "明",
    labelEn: "Day",
    isDark: false,
    skyTop: "#d2d1cd",
    skyMid: "#e4e3df",
    skyLow: "#f2f1ed",
    horizonGlow: "#fcfbf8",
    waterTop: "#ecebe6",
    waterMid: "#dfded9",
    waterBottom: "#c9c8c2",
    vortex: "rgba(28, 27, 25, 0.055)",
    litFace: [253, 252, 249],
    midFace: [222, 220, 215],
    darkFace: [132, 130, 126],
    windowFill: "rgba(38, 38, 36, 0.76)",
    edgeStroke: "rgba(24, 24, 22, 0.14)",
    ringStroke: "rgba(24, 24, 22, 0.22)",
    fragmentLit: "#ffffff",
    fragmentDark: "#a8a6a0",
  },
  night: {
    id: "night",
    labelZh: "暗",
    labelEn: "Night",
    isDark: true,
    skyTop: "#070709",
    skyMid: "#131417",
    skyLow: "#34363b",
    horizonGlow: "#b8bbc2",
    waterTop: "#54575e",
    waterMid: "#222428",
    waterBottom: "#0a0b0d",
    vortex: "rgba(255, 255, 255, 0.04)",
    litFace: [248, 248, 246],
    midFace: [182, 185, 190],
    darkFace: [48, 50, 56],
    windowFill: "rgba(16, 17, 20, 0.86)",
    edgeStroke: "rgba(14, 15, 18, 0.34)",
    ringStroke: "rgba(240, 240, 236, 0.28)",
    fragmentLit: "#f4f4f2",
    fragmentDark: "#45484f",
  },
  cerulean: {
    id: "cerulean",
    labelZh: "霁",
    labelEn: "Mist",
    isDark: false,
    skyTop: "#5884c2",
    skyMid: "#9cbbe2",
    skyLow: "#dce8f6",
    horizonGlow: "#f7faff",
    waterTop: "#dde8f5",
    waterMid: "#b2cae6",
    waterBottom: "#6f96c7",
    vortex: "rgba(22, 52, 108, 0.075)",
    litFace: [252, 254, 255],
    midFace: [206, 220, 242],
    darkFace: [58, 86, 146],
    windowFill: "rgba(24, 46, 92, 0.78)",
    edgeStroke: "rgba(24, 46, 92, 0.17)",
    ringStroke: "rgba(24, 46, 92, 0.25)",
    fragmentLit: "#ffffff",
    fragmentDark: "#4668aa",
    accentTint: [42, 74, 146],
  },
  dawn: {
    id: "dawn",
    labelZh: "曦",
    labelEn: "Dawn",
    isDark: false,
    skyTop: "#e2c57e",
    skyMid: "#f0deb1",
    skyLow: "#f9f2df",
    horizonGlow: "#fdfbf4",
    waterTop: "#e6ecee",
    waterMid: "#cedbe0",
    waterBottom: "#adc1cb",
    vortex: "rgba(128, 92, 32, 0.055)",
    litFace: [255, 254, 250],
    midFace: [226, 222, 212],
    darkFace: [96, 110, 144],
    windowFill: "rgba(38, 48, 76, 0.76)",
    edgeStroke: "rgba(38, 48, 76, 0.15)",
    ringStroke: "rgba(58, 54, 46, 0.22)",
    fragmentLit: "#fffdf8",
    fragmentDark: "#586c9e",
    accentTint: [72, 94, 150],
  },
};

export const ATMOSPHERE_ORDER: readonly AtmosphereId[] = ["day", "night", "cerulean", "dawn"];
export const STORAGE_ATMO_KEY = "stoa.web.atmosphere.v1";

export function loadAtmosphere(): AtmosphereId {
  const saved = localStorage.getItem(STORAGE_ATMO_KEY);
  if (saved === "day" || saved === "night" || saved === "cerulean" || saved === "dawn") {
    return saved;
  }
  const ranTheme = document.documentElement.getAttribute("data-ran-theme");
  if (ranTheme === "dark") return "night";
  if (ranTheme === "light") return "day";
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "night" : "day";
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface Box3D {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  d: number;
  slits?: number;
  slitRows?: number;
  accent?: boolean;
  bobAmp?: number;
  bobPhase?: number;
}

interface Fragment {
  angle: number;
  radius: number;
  y: number;
  size: number;
  speed: number;
  rotSpeed: number;
  phase: number;
  dark: boolean;
}

interface FacePoly {
  pts: Array<{ x: number; y: number }>;
  depth: number;
  fill: string;
  stroke: string;
  slits?: Array<Array<{ x: number; y: number }>>;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildSanctuaryGeometry(): { boxes: Box3D[]; fragments: Fragment[] } {
  const rand = mulberry32(20261225);
  const boxes: Box3D[] = [];

  // 1. Upper Classical Stoa Entablature & Stepped Crown (layered fine cornices)
  boxes.push({ x: 0, y: -1.48, z: 0, w: 2.38, h: 0.08, d: 2.38 });
  boxes.push({ x: 0, y: -1.36, z: 0, w: 2.18, h: 0.16, d: 2.18, slits: 6, slitRows: 1 });
  boxes.push({ x: 0, y: -1.24, z: 0, w: 2.3, h: 0.07, d: 2.3 });

  // Perimeter Slender Classical Stoa Columns (dense Greek portico rhythm)
  const colPos = [-0.94, -0.63, -0.31, 0, 0.31, 0.63, 0.94];
  for (const cx of colPos) {
    for (const cz of [-0.94, 0.94]) {
      boxes.push({ x: cx, y: -0.82, z: cz, w: 0.075, h: 0.76, d: 0.075 });
    }
  }
  for (const cz of [-0.63, -0.31, 0, 0.31, 0.63]) {
    for (const cx of [-0.94, 0.94]) {
      boxes.push({ x: cx, y: -0.82, z: cz, w: 0.075, h: 0.76, d: 0.075 });
    }
  }
  // Inner sanctuary hall behind the colonnade
  boxes.push({ x: 0, y: -0.82, z: 0, w: 1.56, h: 0.76, d: 1.56, slits: 5, slitRows: 2 });

  // Sculptural Copied-City cantilevered architectural volumes (fine density, delicate fenestration)
  for (let i = 0; i < 38; i++) {
    const angle = (i / 38) * Math.PI * 2 + (rand() - 0.5) * 0.18;
    const tier = i % 3;
    const rad = tier === 0 ? 0.92 + rand() * 0.42 : tier === 1 ? 0.68 + rand() * 0.42 : 0.42 + rand() * 0.36;
    const w = 0.22 + rand() * 0.32;
    const h = 0.26 + rand() * 0.48;
    const d = 0.22 + rand() * 0.32;
    const y = tier === 0 ? -1.22 + rand() * 0.62 : tier === 1 ? -0.58 + rand() * 0.66 : 0.04 + rand() * 0.54;
    boxes.push({
      x: Math.cos(angle) * rad,
      y,
      z: Math.sin(angle) * rad,
      w,
      h,
      d,
      slits: rand() > 0.35 ? (w > 0.38 ? 4 : 3) : 0,
      slitRows: h > 0.48 ? 2 : 1,
      accent: rand() > 0.8,
    });
  }

  // Stepped Inverted Stoa Gallery Cornices tapering gracefully to a needle spire
  const tiers: Array<{ y: number; w: number; h: number; slits?: number; rows?: number; accent?: boolean }> = [
    { y: -0.36, w: 1.88, h: 0.08 },
    { y: -0.1, w: 1.44, h: 0.42, slits: 5, rows: 2 },
    { y: 0.15, w: 1.54, h: 0.06 },
    { y: 0.42, w: 1.06, h: 0.46, slits: 4, rows: 2 },
    { y: 0.69, w: 1.14, h: 0.05 },
    { y: 0.96, w: 0.74, h: 0.46, slits: 3, rows: 2, accent: true },
    { y: 1.24, w: 0.52, h: 0.34, slits: 3, rows: 1 },
    { y: 1.54, w: 0.32, h: 0.34, slits: 2, rows: 1 },
    { y: 1.84, w: 0.18, h: 0.32 },
    { y: 2.12, w: 0.09, h: 0.28, accent: true },
    { y: 2.34, w: 0.038, h: 0.22 },
  ];
  for (const t of tiers) {
    boxes.push({
      x: 0,
      y: t.y,
      z: 0,
      w: t.w,
      h: t.h,
      d: t.w,
      slits: t.slits,
      slitRows: t.rows,
      accent: t.accent,
    });
  }

  // 2. Flanking Hanging Architectural Spires (widely spaced so labels float in clear negative space)
  const satellites: Array<{ x: number; y: number; z: number; s: number; spire: number }> = [
    { x: -4.25, y: -1.25, z: -0.6, s: 0.74, spire: 1.1 },
    { x: -2.85, y: -0.92, z: 0.2, s: 0.56, spire: 1.45 },
    { x: 2.95, y: -0.96, z: 0.15, s: 0.58, spire: 1.25 },
    { x: 4.3, y: -1.22, z: -0.55, s: 0.72, spire: 1.55 },
  ];
  satellites.forEach((sat, idx) => {
    const phase = idx * 1.55;
    const s = sat.s;
    // Cornice cap
    boxes.push({ x: sat.x, y: sat.y - 0.34 * s, z: sat.z, w: 0.74 * s, h: 0.08 * s, d: 0.74 * s, accent: idx % 2 === 1, bobAmp: 0.045, bobPhase: phase });
    // Main pavilion drum with fine vertical lancet slits
    boxes.push({ x: sat.x, y: sat.y, z: sat.z, w: 0.58 * s, h: 0.6 * s, d: 0.58 * s, slits: 4, slitRows: 1, bobAmp: 0.045, bobPhase: phase });
    // Stepped lower inverted taper
    boxes.push({ x: sat.x, y: sat.y + 0.35 * s, z: sat.z, w: 0.64 * s, h: 0.06 * s, d: 0.64 * s, bobAmp: 0.045, bobPhase: phase });
    boxes.push({ x: sat.x, y: sat.y + 0.56 * s, z: sat.z, w: 0.36 * s, h: 0.34 * s, d: 0.36 * s, slits: 2, slitRows: 1, bobAmp: 0.045, bobPhase: phase });
    boxes.push({ x: sat.x, y: sat.y + 0.88 * s, z: sat.z, w: 0.18 * s, h: 0.34 * s, d: 0.18 * s, bobAmp: 0.045, bobPhase: phase });
    boxes.push({ x: sat.x, y: sat.y + 0.88 * s + sat.spire * 0.42, z: sat.z, w: 0.055 * s, h: sat.spire * 0.7, d: 0.055 * s, bobAmp: 0.045, bobPhase: phase });
  });

  // 3. Horizon Still-Water City Silhouette Cluster
  for (let i = -9; i <= 9; i++) {
    const bw = 0.12 + rand() * 0.2;
    const bh = 0.08 + rand() * 0.28 * (1 - Math.abs(i) / 11);
    boxes.push({
      x: i * 0.21 + (rand() - 0.5) * 0.06,
      y: 2.66 - bh * 0.5,
      z: -0.5 + (rand() - 0.5) * 0.4,
      w: bw,
      h: bh,
      d: bw,
      accent: rand() > 0.7,
    });
  }

  // 4. Drifting Fine Stone Slivers
  const fragments: Fragment[] = [];
  for (let i = 0; i < 48; i++) {
    fragments.push({
      angle: rand() * Math.PI * 2,
      radius: 1.65 + rand() * 4.1,
      y: -2.1 + rand() * 4.4,
      size: 0.036 + rand() * 0.085,
      speed: (0.035 + rand() * 0.07) * (rand() > 0.5 ? 1 : -1),
      rotSpeed: (rand() - 0.5) * 0.55,
      phase: rand() * Math.PI * 2,
      dark: rand() > 0.7,
    });
  }

  return { boxes, fragments };
}

export interface StoaSceneHandle {
  setAtmosphere: (id: AtmosphereId) => void;
  setSubdued: (subdued: boolean) => void;
  destroy: () => void;
}

export function mountStoaScene(
  canvas: HTMLCanvasElement,
  initialAtmo: AtmosphereId,
): StoaSceneHandle {
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return { setAtmosphere: () => undefined, setSubdued: () => undefined, destroy: () => undefined };
  }

  const { boxes, fragments } = buildSanctuaryGeometry();
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

  let atmo: AtmospherePalette = ATMOSPHERES[initialAtmo];
  let subdued = false;
  let targetMouseX = 0;
  let targetMouseY = 0;
  let smoothMouseX = 0;
  let smoothMouseY = 0;
  let rafId = 0;
  let hidden = document.hidden;
  const startTime = performance.now();
  let width = 0;
  let height = 0;
  let dpr = 1;

  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = canvas.clientWidth || window.innerWidth;
    height = canvas.clientHeight || window.innerHeight;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
  };

  const onMouseMove = (e: MouseEvent) => {
    targetMouseX = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
    targetMouseY = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
  };

  const onVisChange = () => {
    hidden = document.hidden;
    if (!hidden && !reducedMotion) {
      rafId = requestAnimationFrame(frame);
    }
  };

  resize();
  window.addEventListener("resize", resize);
  window.addEventListener("mousemove", onMouseMove, { passive: true });
  document.addEventListener("visibilitychange", onVisChange);

  const lightDir = { x: -0.54, y: -0.62, z: 0.57 };

  function shadeColor(normal: Vec3, accent?: boolean): string {
    const dot = Math.max(
      0,
      Math.min(1, normal.x * lightDir.x + normal.y * lightDir.y + normal.z * lightDir.z),
    );
    const baseDark = accent && atmo.accentTint ? atmo.accentTint : atmo.darkFace;
    const baseMid = accent && atmo.accentTint ? atmo.accentTint : atmo.midFace;
    let r: number;
    let g: number;
    let b: number;
    if (dot > 0.52) {
      const t = (dot - 0.52) / 0.48;
      r = baseMid[0] + (atmo.litFace[0] - baseMid[0]) * t;
      g = baseMid[1] + (atmo.litFace[1] - baseMid[1]) * t;
      b = baseMid[2] + (atmo.litFace[2] - baseMid[2]) * t;
    } else {
      const t = dot / 0.52;
      r = baseDark[0] + (baseMid[0] - baseDark[0]) * t;
      g = baseDark[1] + (baseMid[1] - baseDark[1]) * t;
      b = baseDark[2] + (baseMid[2] - baseDark[2]) * t;
    }
    return `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`;
  }

  function renderFrame(tSec: number): void {
    if (!ctx) return;
    smoothMouseX += (targetMouseX - smoothMouseX) * 0.045;
    smoothMouseY += (targetMouseY - smoothMouseY) * 0.045;

    ctx.save();
    ctx.scale(dpr, dpr);

    const horizonY = height * 0.765;
    const cx = width * 0.5;
    const cy = height * 0.415;
    const scale = Math.min(width, height) * 0.155;

    // 1. Multi-stop Atmospheric Sky & Dreamy Still-Water Mirror
    const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
    skyGrad.addColorStop(0, atmo.skyTop);
    skyGrad.addColorStop(0.54, atmo.skyMid);
    skyGrad.addColorStop(0.84, atmo.skyLow);
    skyGrad.addColorStop(1, atmo.horizonGlow);
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, width, horizonY + 2);

    const waterGrad = ctx.createLinearGradient(0, horizonY, 0, height);
    waterGrad.addColorStop(0, atmo.horizonGlow);
    waterGrad.addColorStop(0.12, atmo.waterTop);
    waterGrad.addColorStop(0.45, atmo.waterMid);
    waterGrad.addColorStop(1, atmo.waterBottom);
    ctx.fillStyle = waterGrad;
    ctx.fillRect(0, horizonY, width, height - horizonY);

    // Soft radial horizon luminescence bloom centered under the spire
    const bloom = ctx.createRadialGradient(cx, horizonY, 10, cx, horizonY, width * 0.48);
    bloom.addColorStop(0, atmo.isDark ? "rgba(235, 238, 245, 0.34)" : "rgba(255, 255, 255, 0.55)");
    bloom.addColorStop(0.5, atmo.isDark ? "rgba(180, 185, 195, 0.08)" : "rgba(255, 255, 255, 0.14)");
    bloom.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = bloom;
    ctx.fillRect(0, horizonY - height * 0.25, width, height * 0.5);

    // 2. Subtle Atmospheric Vortex Arcs in Upper Sky
    ctx.save();
    ctx.translate(cx + smoothMouseX * 14, cy - scale * 1.48);
    ctx.strokeStyle = atmo.vortex;
    ctx.lineWidth = 1.1;
    for (let r = 0; r < 7; r++) {
      const rx = scale * (1.7 + r * 0.68);
      const ry = rx * 0.34;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, Math.sin(tSec * 0.1 + r) * 0.05, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // 3. 3D Perspective Projection
    const yaw = Math.sin(tSec * 0.13) * 0.22 + smoothMouseX * 0.24;
    const pitch = 0.11 + smoothMouseY * 0.07;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const camZ = 9.8;

    const project = (vx: number, vy: number, vz: number): { x: number; y: number; z: number } => {
      const rx = vx * cosY - vz * sinY;
      const rz1 = vx * sinY + vz * cosY;
      const ry = vy * cosP - rz1 * sinP;
      const rz = vy * sinP + rz1 * cosP;
      const persp = camZ / (camZ - rz);
      return {
        x: cx + rx * scale * persp,
        y: cy + ry * scale * persp,
        z: rz,
      };
    };

    // 4. Vertical Architectural Axis & Concentric Engraved Astrolabe Rings
    ctx.save();
    ctx.strokeStyle = atmo.ringStroke;
    ctx.globalAlpha = 0.4;
    ctx.lineWidth = 0.75;
    ctx.setLineDash([2.5, 5]);
    ctx.beginPath();
    ctx.moveTo(cx, 24);
    ctx.lineTo(cx, height - 24);
    ctx.stroke();
    ctx.restore();

    const drawAstrolabeRing = (radius: number, yOff: number, ticks: number, phaseOffset: number) => {
      ctx.save();
      ctx.strokeStyle = atmo.ringStroke;
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      const steps = 96;
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2 + tSec * 0.045 + phaseOffset;
        const p = project(Math.cos(a) * radius, yOff, Math.sin(a) * radius);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();

      for (let i = 0; i < ticks; i++) {
        const a = (i / ticks) * Math.PI * 2 + tSec * 0.045 + phaseOffset;
        const len = i % 6 === 0 ? 0.13 : 0.05;
        const p1 = project(Math.cos(a) * radius, yOff, Math.sin(a) * radius);
        const p2 = project(Math.cos(a) * (radius + len), yOff, Math.sin(a) * (radius + len));
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      }
      ctx.restore();
    };

    drawAstrolabeRing(2.45, -0.32, 72, 0);
    drawAstrolabeRing(1.42, 1.38, 36, 0.45);

    // 5. Build & Depth-Sort 3D Architectural Faces
    const faces: FacePoly[] = [];
    const faceDefs: Array<{ idx: [number, number, number, number]; normal: Vec3; allowSlits?: boolean }> = [
      { idx: [0, 1, 2, 3], normal: { x: 0, y: 0, z: 1 }, allowSlits: true },
      { idx: [5, 4, 7, 6], normal: { x: 0, y: 0, z: -1 }, allowSlits: true },
      { idx: [4, 0, 3, 7], normal: { x: -1, y: 0, z: 0 }, allowSlits: true },
      { idx: [1, 5, 6, 2], normal: { x: 1, y: 0, z: 0 }, allowSlits: true },
      { idx: [4, 5, 1, 0], normal: { x: 0, y: -1, z: 0 } },
      { idx: [3, 2, 6, 7], normal: { x: 0, y: 1, z: 0 } },
    ];

    const breathe = Math.sin(tSec * 0.6) * 0.035;

    for (const box of boxes) {
      const bob = box.bobAmp ? Math.sin(tSec * 0.78 + (box.bobPhase ?? 0)) * box.bobAmp : breathe;
      const hw = box.w * 0.5;
      const hh = box.h * 0.5;
      const hd = box.d * 0.5;
      const by = box.y + bob;

      const corners: Vec3[] = [
        { x: box.x - hw, y: by - hh, z: box.z + hd },
        { x: box.x + hw, y: by - hh, z: box.z + hd },
        { x: box.x + hw, y: by + hh, z: box.z + hd },
        { x: box.x - hw, y: by + hh, z: box.z + hd },
        { x: box.x - hw, y: by - hh, z: box.z - hd },
        { x: box.x + hw, y: by - hh, z: box.z - hd },
        { x: box.x + hw, y: by + hh, z: box.z - hd },
        { x: box.x - hw, y: by + hh, z: box.z - hd },
      ];
      const proj = corners.map((c) => project(c.x, c.y, c.z));

      for (const fd of faceDefs) {
        const p0 = proj[fd.idx[0]];
        const p1 = proj[fd.idx[1]];
        const p2 = proj[fd.idx[2]];
        const p3 = proj[fd.idx[3]];

        const cross = (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x);
        if (cross <= 0) continue;

        const nx = fd.normal.x * cosY - fd.normal.z * sinY;
        const nz1 = fd.normal.x * sinY + fd.normal.z * cosY;
        const ny = fd.normal.y * cosP - nz1 * sinP;
        const nz = fd.normal.y * sinP + nz1 * cosP;

        const depth = (p0.z + p1.z + p2.z + p3.z) * 0.25;
        let slitPolys: Array<Array<{ x: number; y: number }>> | undefined;

        // Delicate tall classical vertical fenestration slits (fine architectural rhythm)
        if (box.slits && box.slits > 0 && fd.allowSlits) {
          slitPolys = [];
          const cols = box.slits;
          const rows = box.slitRows ?? 1;
          for (let r = 0; r < rows; r++) {
            const vPad = rows === 1 ? 0.22 : 0.16;
            const vBand = (1 - vPad * 2) / rows;
            const v0 = vPad + r * vBand + vBand * 0.14;
            const v1 = vPad + (r + 1) * vBand - vBand * 0.14;
            for (let c = 0; c < cols; c++) {
              const uMargin = 0.12;
              const uStep = (1 - uMargin * 2) / cols;
              const u0 = uMargin + c * uStep + uStep * 0.3;
              const u1 = uMargin + (c + 1) * uStep - uStep * 0.3;
              const bilerp = (u: number, v: number) => {
                const topX = p0.x + (p1.x - p0.x) * u;
                const topY = p0.y + (p1.y - p0.y) * u;
                const botX = p3.x + (p2.x - p3.x) * u;
                const botY = p3.y + (p2.y - p3.y) * u;
                return { x: topX + (botX - topX) * v, y: topY + (botY - topY) * v };
              };
              slitPolys.push([bilerp(u0, v0), bilerp(u1, v0), bilerp(u1, v1), bilerp(u0, v1)]);
            }
          }
        }

        faces.push({
          pts: [p0, p1, p2, p3],
          depth,
          fill: shadeColor({ x: nx, y: ny, z: nz }, box.accent),
          stroke: atmo.edgeStroke,
          slits: slitPolys,
        });
      }
    }

    faces.sort((a, b) => a.depth - b.depth);

    // 6. Soft Mirror Water Reflection + Gentle Ripples
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, horizonY, width, height - horizonY);
    ctx.clip();
    ctx.globalAlpha = atmo.isDark ? 0.22 : 0.18;
    ctx.translate(0, horizonY * 2);
    ctx.scale(1, -0.55);
    for (const f of faces) {
      ctx.beginPath();
      ctx.moveTo(f.pts[0].x, f.pts[0].y);
      ctx.lineTo(f.pts[1].x, f.pts[1].y);
      ctx.lineTo(f.pts[2].x, f.pts[2].y);
      ctx.lineTo(f.pts[3].x, f.pts[3].y);
      ctx.closePath();
      ctx.fillStyle = f.fill;
      ctx.fill();
    }
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = atmo.ringStroke;
    ctx.lineWidth = 0.75;
    for (let i = 0; i < 3; i++) {
      const prog = (tSec * 0.14 + i * 0.33) % 1;
      ctx.globalAlpha = (1 - prog) * 0.24;
      ctx.beginPath();
      ctx.ellipse(
        cx,
        horizonY + 24 + i * 13,
        scale * (0.65 + prog * 2.4),
        scale * (0.08 + prog * 0.25),
        0,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
    }
    ctx.restore();

    // 7. Paint Crisp 3D Architecture
    for (const f of faces) {
      ctx.beginPath();
      ctx.moveTo(f.pts[0].x, f.pts[0].y);
      ctx.lineTo(f.pts[1].x, f.pts[1].y);
      ctx.lineTo(f.pts[2].x, f.pts[2].y);
      ctx.lineTo(f.pts[3].x, f.pts[3].y);
      ctx.closePath();
      ctx.fillStyle = f.fill;
      ctx.fill();
      ctx.strokeStyle = f.stroke;
      ctx.lineWidth = 0.55;
      ctx.stroke();

      if (f.slits) {
        ctx.fillStyle = atmo.windowFill;
        for (const sp of f.slits) {
          ctx.beginPath();
          ctx.moveTo(sp[0].x, sp[0].y);
          ctx.lineTo(sp[1].x, sp[1].y);
          ctx.lineTo(sp[2].x, sp[2].y);
          ctx.lineTo(sp[3].x, sp[3].y);
          ctx.closePath();
          ctx.fill();
        }
      }
    }

    // 8. Drifting Fine Marble Slivers
    for (const frag of fragments) {
      const a = frag.angle + tSec * frag.speed;
      const fy = frag.y + Math.sin(tSec * 0.65 + frag.phase) * 0.16;
      const p = project(Math.cos(a) * frag.radius, fy, Math.sin(a) * frag.radius);
      const sz = frag.size * scale * (camZ / (camZ - p.z));
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(frag.phase + tSec * frag.rotSpeed);
      ctx.globalAlpha = Math.max(0.22, Math.min(0.88, (p.z + 4.5) / 7));
      ctx.fillStyle = frag.dark ? atmo.fragmentDark : atmo.fragmentLit;
      ctx.fillRect(-sz * 0.5, -sz * 0.5, sz, sz * 0.66);
      ctx.strokeStyle = atmo.edgeStroke;
      ctx.lineWidth = 0.45;
      ctx.strokeRect(-sz * 0.5, -sz * 0.5, sz, sz * 0.66);
      ctx.restore();
    }

    // 9. Atmospheric Reading Veil (used in active chat & /download monograph)
    if (subdued) {
      ctx.fillStyle = atmo.isDark ? "rgba(15, 16, 19, 0.7)" : "rgba(248, 247, 243, 0.72)";
      ctx.fillRect(0, 0, width, height);
    }

    ctx.restore();
  }

  function frame(now: number): void {
    const tSec = (now - startTime) * 0.001;
    renderFrame(tSec);
    if (!reducedMotion && !hidden) {
      rafId = requestAnimationFrame(frame);
    }
  }

  renderFrame(0);
  if (!reducedMotion) {
    rafId = requestAnimationFrame(frame);
  }

  return {
    setAtmosphere(id: AtmosphereId) {
      atmo = ATMOSPHERES[id];
      if (reducedMotion || hidden) renderFrame(0);
    },
    setSubdued(next: boolean) {
      subdued = next;
      if (reducedMotion || hidden) renderFrame(0);
    },
    destroy() {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      window.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("visibilitychange", onVisChange);
    },
  };
}
