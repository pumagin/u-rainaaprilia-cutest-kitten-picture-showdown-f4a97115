// Cutest Kitten Picture Showdown — procedural kitten, drawn from scratch.
// A small software rasterizer (shapes, shading, fur texture) renders a
// 1024x1024 picture of a ginger tabby kitten sitting on a rug, then encodes
// it as a PNG with node:zlib. Node 22, stdlib only, fully deterministic.
import * as fs from "node:fs";
import * as path from "node:path";
import { deflateSync } from "node:zlib";

const W = 1024;
const H = 1024;

const OUT_DIR = process.argv[2] ?? "/output";
const OUT_FILE = path.join(OUT_DIR, "entry.png");

// ---- deterministic RNG -------------------------------------------------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20261202);

// ---- framebuffer --------------------------------------------------------
const fb = new Uint8Array(W * H * 3);
const furMask = new Uint8Array(W * H); // 1 where fur pixels live

type RGB = [number, number, number];

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}
function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
function mixColor(c1: RGB, c2: RGB, t: number): RGB {
  return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
}

function blend(x: number, y: number, c: RGB, a: number): void {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || iy < 0 || ix >= W || iy >= H) return;
  const i = (iy * W + ix) * 3;
  const inv = 1 - a;
  fb[i] = clamp255(c[0] * a + fb[i] * inv);
  fb[i + 1] = clamp255(c[1] * a + fb[i + 1] * inv);
  fb[i + 2] = clamp255(c[2] * a + fb[i + 2] * inv);
}

// ---- primitives ---------------------------------------------------------
const TAU = Math.PI * 2;

function ellipse(
  cx: number, cy: number, rx: number, ry: number,
  c: RGB, alpha = 1, rot = 0, feather = 0.035, markFur = false,
): void {
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const x0 = Math.max(0, Math.floor(cx - rx - 4));
  const x1 = Math.min(W - 1, Math.ceil(cx + rx + 4));
  const y0 = Math.max(0, Math.floor(cy - ry - 4));
  const y1 = Math.min(H - 1, Math.ceil(cy + ry + 4));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const px = dx * cos + dy * sin;
      const py = -dx * sin + dy * cos;
      const d = (px / rx) * (px / rx) + (py / ry) * (py / ry);
      if (d > 1.05) continue;
      let cov = (1.02 - d) / feather;
      cov = cov < 0 ? 0 : cov > 1 ? 1 : cov;
      const a = alpha * cov;
      if (a <= 0) continue;
      blend(x, y, c, a);
      if (markFur && cov > 0.6) furMask[y * W + x] = 1;
    }
  }
}

function ellipseRing(
  cx: number, cy: number, rx: number, ry: number,
  thickness: number, c: RGB, alpha = 1, rot = 0,
): void {
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const pad = thickness + 4;
  const x0 = Math.max(0, Math.floor(cx - rx - pad));
  const x1 = Math.min(W - 1, Math.ceil(cx + rx + pad));
  const y0 = Math.max(0, Math.floor(cy - ry - pad));
  const y1 = Math.min(H - 1, Math.ceil(cy + ry + pad));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const px = dx * cos + dy * sin;
      const py = -dx * sin + dy * cos;
      const r = Math.sqrt((px / rx) * (px / rx) + (py / ry) * (py / ry));
      const dist = Math.abs(r - 1) * Math.min(rx, ry);
      if (dist > thickness / 2 + 1.5) continue;
      let cov = (thickness / 2 + 1 - dist) / 2;
      cov = cov < 0 ? 0 : cov > 1 ? 1 : cov;
      blend(x, y, c, alpha * cov);
    }
  }
}

function polygon(points: Array<[number, number]>, c: RGB, alpha = 1): void {
  let x0 = W;
  let y0 = H;
  let x1 = 0;
  let y1 = 0;
  for (const [px, py] of points) {
    x0 = Math.min(x0, px);
    y0 = Math.min(y0, py);
    x1 = Math.max(x1, px);
    y1 = Math.max(y1, py);
  }
  x0 = Math.max(0, Math.floor(x0) - 2);
  y0 = Math.max(0, Math.floor(y0) - 2);
  x1 = Math.min(W - 1, Math.ceil(x1) + 2);
  y1 = Math.min(H - 1, Math.ceil(y1) + 2);
  const n = points.length;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      let inside = false;
      let minDist = Infinity;
      for (let i = 0; i < n; i++) {
        const [ax, ay] = points[i];
        const [bx, by] = points[(i + 1) % n];
        if ((ay > py) !== (by > py)) {
          const xi = ax + ((py - ay) / (by - ay)) * (bx - ax);
          if (px < xi) inside = !inside;
        }
        const ex = bx - ax;
        const ey = by - ay;
        const len2 = ex * ex + ey * ey;
        let t = ((px - ax) * ex + (py - ay) * ey) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const dx = px - (ax + t * ex);
        const dy = py - (ay + t * ey);
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < minDist) minDist = d;
      }
      if (!inside && minDist > 1.5) continue;
      const cov = inside
        ? Math.min(1, minDist / 1.2 + 0.35)
        : Math.max(0, 1 - (minDist - 0.5) / 1.2);
      blend(x, y, c, alpha * cov);
    }
  }
}

function segDist(
  px: number, py: number,
  x1: number, y1: number, x2: number, y2: number,
): number {
  const ex = x2 - x1;
  const ey = y2 - y1;
  const len2 = ex * ex + ey * ey;
  let t = len2 === 0 ? 0 : ((px - x1) * ex + (py - y1) * ey) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = px - (x1 + t * ex);
  const dy = py - (y1 + t * ey);
  return Math.sqrt(dx * dx + dy * dy);
}

function thickLine(
  x1: number, y1: number, x2: number, y2: number,
  width: number, c: RGB, alpha = 1,
): void {
  const pad = width / 2 + 2;
  const x0 = Math.max(0, Math.floor(Math.min(x1, x2) - pad));
  const x1b = Math.min(W - 1, Math.ceil(Math.max(x1, x2) + pad));
  const y0 = Math.max(0, Math.floor(Math.min(y1, y2) - pad));
  const y1b = Math.min(H - 1, Math.ceil(Math.max(y1, y2) + pad));
  for (let y = y0; y <= y1b; y++) {
    for (let x = x0; x <= x1b; x++) {
      const d = segDist(x + 0.5, y + 0.5, x1, y1, x2, y2);
      const cov = (width / 2 + 1 - d) / 2;
      if (cov <= 0) continue;
      blend(x, y, c, alpha * Math.min(1, cov));
    }
  }
}

function quadBezier(
  x1: number, y1: number, cx: number, cy: number,
  x2: number, y2: number, width: number, c: RGB, alpha = 1,
): void {
  const steps = 24;
  let px = x1;
  let py = y1;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const qx = u * u * x1 + 2 * u * t * cx + t * t * x2;
    const qy = u * u * y1 + 2 * u * t * cy + t * t * y2;
    thickLine(px, py, qx, qy, width, c, alpha);
    px = qx;
    py = qy;
  }
}

function circle(cx: number, cy: number, r: number, c: RGB, alpha = 1): void {
  ellipse(cx, cy, r, r, c, alpha);
}

// ---- palette ------------------------------------------------------------
const FUR: RGB = [242, 166, 90];
const FUR_DARK: RGB = [216, 127, 46];
const FUR_LIGHT: RGB = [250, 205, 140];
const CREAM: RGB = [251, 231, 200];
const PINK: RGB = [242, 160, 168];
const NOSE: RGB = [229, 139, 160];
const DARK: RGB = [90, 58, 30];
const EYE_GREEN_DARK: RGB = [78, 122, 58];
const EYE_GREEN_MID: RGB = [111, 158, 79];
const EYE_GREEN_LIGHT: RGB = [157, 187, 110];

// ---- scene --------------------------------------------------------------
function drawBackground(): void {
  for (let y = 0; y < H; y++) {
    let c: RGB;
    if (y < 760) {
      const t = y / 760;
      c = mixColor(mixColor([249, 231, 201], [247, 217, 174], t), [243, 205, 150], t * t);
    } else {
      const t = (y - 760) / 264;
      c = mixColor([220, 174, 116], [201, 154, 94], t);
    }
    const i = y * W * 3;
    for (let x = 0; x < W; x++) {
      fb[i + x * 3] = c[0];
      fb[i + x * 3 + 1] = c[1];
      fb[i + x * 3 + 2] = c[2];
    }
  }
  // warm sun glow, top right
  ellipse(700, 170, 520, 400, [255, 243, 208], 0.5, 0, 0.25);
  // soft bokeh dots
  const bokeh: Array<[number, number, number, number]> = [
    [150, 180, 70, 0.16], [880, 120, 50, 0.14], [120, 420, 40, 0.11],
    [920, 380, 60, 0.13], [250, 90, 35, 0.14], [700, 90, 28, 0.11],
    [60, 640, 46, 0.1], [960, 620, 38, 0.1],
  ];
  for (const [bx, by, br, ba] of bokeh) {
    ellipse(bx, by, br, br, [255, 248, 224], ba, 0, 0.3);
  }
}

function drawRugAndShadow(): void {
  ellipse(512, 880, 400, 95, [201, 116, 79], 1);
  ellipseRing(512, 880, 340, 72, 10, [251, 231, 200], 0.55);
  ellipseRing(512, 880, 385, 88, 6, [168, 92, 60], 0.5);
  ellipse(512, 878, 250, 42, [60, 30, 10], 0.16);
}

function drawTail(): void {
  // thick curving tail, emerging from behind the body on the right
  quadBezier(680, 790, 845, 800, 864, 872, 52, FUR, 1);
  quadBezier(864, 872, 878, 938, 800, 950, 52, FUR, 1);
  // tail rings
  quadBezier(840, 812, 846, 836, 850, 860, 14, FUR_DARK, 0.8);
  quadBezier(866, 888, 866, 912, 862, 934, 14, FUR_DARK, 0.8);
  // ring just before the tip, so the tip reads as the tail's end
  quadBezier(840, 916, 836, 932, 830, 948, 13, FUR_DARK, 0.8);
  // cream tip, centred on the tail's end point, kept small so it sits
  // inside the band instead of hanging off it
  ellipse(798, 948, 24, 20, CREAM, 1);
}

function drawYarnBall(): void {
  circle(845, 875, 46, [217, 79, 61], 1);
  // thread arcs across the ball
  ellipseRing(845, 875, 46, 46, 5, [176, 52, 40], 0.85);
  quadBezier(806, 852, 845, 830, 884, 852, 5, [176, 52, 40], 0.8);
  quadBezier(806, 898, 845, 876, 884, 898, 5, [176, 52, 40], 0.8);
  quadBezier(822, 836, 845, 868, 822, 916, 5, [176, 52, 40], 0.7);
  // loose thread to the paw
  quadBezier(804, 892, 720, 932, 648, 902, 4, [176, 52, 40], 0.9);
  quadBezier(648, 902, 620, 890, 596, 876, 4, [176, 52, 40], 0.9);
}

function drawBody(): void {
  ellipse(512, 705, 212, 188, FUR, 1, 0, 0.035, true);
  // chest patch
  ellipse(512, 680, 118, 128, CREAM, 1, 0, 0.05, true);
  // flank stripes
  quadBezier(332, 620, 318, 680, 336, 742, 13, FUR_DARK, 0.7);
  quadBezier(360, 600, 348, 668, 364, 736, 11, FUR_DARK, 0.55);
  quadBezier(692, 620, 706, 680, 688, 742, 13, FUR_DARK, 0.7);
  quadBezier(664, 600, 676, 668, 660, 736, 11, FUR_DARK, 0.55);
}

function drawEars(): void {
  // outer ears: tall triangles whose tips clear the head circle, bases
  // tucked inside it (drawn before the head so the head overlaps the bases)
  polygon([[352, 310], [398, 148], [498, 262]], FUR, 1);
  polygon([[672, 310], [626, 148], [526, 262]], FUR, 1);
  // inner ears
  polygon([[392, 292], [416, 196], [468, 262]], PINK, 1);
  polygon([[632, 292], [608, 196], [556, 262]], PINK, 1);
  // soft highlight inside each inner ear
  quadBezier(420, 252, 428, 224, 424, 202, 4, [255, 210, 214], 0.7);
  quadBezier(604, 252, 596, 224, 600, 202, 4, [255, 210, 214], 0.7);
}

function drawHead(): void {
  ellipse(512, 385, 192, 182, FUR, 1, 0, 0.035, true);
  // forehead stripes
  quadBezier(470, 232, 474, 262, 478, 292, 12, FUR_DARK, 0.75);
  quadBezier(512, 224, 512, 256, 512, 288, 12, FUR_DARK, 0.75);
  quadBezier(554, 232, 550, 262, 546, 292, 12, FUR_DARK, 0.75);
  // cheek stripes
  quadBezier(330, 420, 348, 436, 362, 452, 9, FUR_DARK, 0.5);
  quadBezier(694, 420, 676, 436, 662, 452, 9, FUR_DARK, 0.5);
}

function drawEye(cx: number, cy: number): void {
  // outline
  circle(cx, cy, 57, DARK, 1);
  // iris: concentric rings, darker rim to lighter centre
  for (let r = 50; r >= 0; r -= 2) {
    const t = 1 - r / 50;
    const c = mixColor(mixColor(EYE_GREEN_DARK, EYE_GREEN_MID, t), EYE_GREEN_LIGHT, t * t);
    circle(cx, cy, r, c, 1);
  }
  // pupil: tall vertical ellipse
  ellipse(cx, cy - 2, 13, 31, [20, 12, 8], 1);
  // highlights
  circle(cx - 17, cy - 19, 11, [255, 255, 255], 0.95);
  circle(cx + 15, cy + 15, 5, [255, 255, 255], 0.8);
  // upper eyelid line
  quadBezier(cx - 54, cy - 26, cx, cy - 56, cx + 54, cy - 26, 6, [138, 90, 42], 0.9);
  // soft lower lid
  quadBezier(cx - 40, cy + 46, cx, cy + 58, cx + 40, cy + 46, 4, [138, 90, 42], 0.3);
}

function drawFace(): void {
  drawEye(430, 380);
  drawEye(594, 380);
  // blush
  ellipse(372, 478, 34, 20, [242, 160, 160], 0.28);
  ellipse(652, 478, 34, 20, [242, 160, 160], 0.28);
  // nose
  polygon([[512, 438], [488, 462], [536, 462]], NOSE, 1);
  circle(512, 446, 10, NOSE, 1);
  circle(505, 448, 4, [255, 220, 225], 0.9);
  // philtrum + mouth
  thickLine(512, 464, 512, 482, 3, [122, 74, 40], 0.85);
  quadBezier(512, 482, 496, 500, 478, 498, 4, [122, 74, 40], 0.85);
  quadBezier(512, 482, 528, 500, 546, 498, 4, [122, 74, 40], 0.85);
  // whiskers
  const whisker: RGB = [255, 246, 224];
  quadBezier(468, 462, 400, 448, 330, 448, 2.5, whisker, 0.75);
  quadBezier(468, 476, 398, 474, 326, 482, 2.5, whisker, 0.75);
  quadBezier(468, 490, 402, 500, 340, 512, 2.5, whisker, 0.75);
  quadBezier(556, 462, 624, 448, 694, 448, 2.5, whisker, 0.75);
  quadBezier(556, 476, 626, 474, 698, 482, 2.5, whisker, 0.75);
  quadBezier(556, 490, 622, 500, 684, 512, 2.5, whisker, 0.75);
}

function drawPaws(): void {
  ellipse(438, 838, 58, 42, FUR, 1, 0, 0.04, true);
  ellipse(586, 838, 58, 42, FUR, 1, 0, 0.04, true);
  ellipse(438, 846, 40, 28, CREAM, 1, 0, 0.06, true);
  ellipse(586, 846, 40, 28, CREAM, 1, 0, 0.06, true);
  // toe lines
  thickLine(424, 860, 424, 876, 3, DARK, 0.45);
  thickLine(452, 860, 452, 876, 3, DARK, 0.45);
  thickLine(572, 860, 572, 876, 3, DARK, 0.45);
  thickLine(600, 860, 600, 876, 3, DARK, 0.45);
}

function drawButterfly(): void {
  const wing: RGB = [156, 195, 224];
  const wingDark: RGB = [110, 150, 190];
  ellipse(782, 190, 34, 18, wing, 0.95, -0.5);
  ellipse(818, 190, 34, 18, wing, 0.95, 0.5);
  ellipse(788, 216, 22, 14, wingDark, 0.95, -0.35);
  ellipse(812, 216, 22, 14, wingDark, 0.95, 0.35);
  circle(782, 188, 5, [255, 255, 255], 0.85);
  circle(818, 188, 5, [255, 255, 255], 0.85);
  thickLine(800, 182, 800, 224, 5, [74, 74, 74], 1);
  quadBezier(798, 184, 790, 172, 782, 166, 2, [74, 74, 74], 0.9);
  quadBezier(802, 184, 810, 172, 818, 166, 2, [74, 74, 74], 0.9);
}

function furStrokes(): void {
  // fluffy edge strokes around the head and body silhouettes
  const outlines: Array<[number, number, number, number]> = [
    [512, 385, 192, 182], // head
    [512, 705, 212, 188], // body
  ];
  for (const [cx, cy, rx, ry] of outlines) {
    for (let a = 0; a < 360; a += 5) {
      const rad = (a * Math.PI) / 180;
      const ex = cx + Math.cos(rad) * rx;
      const ey = cy + Math.sin(rad) * ry;
      const len = 4 + rnd() * 5;
      const nx = Math.cos(rad);
      const ny = Math.sin(rad);
      const c = rnd() < 0.5 ? FUR_LIGHT : FUR_DARK;
      thickLine(ex, ey, ex + nx * len, ey + ny * len, 2, c, 0.35);
    }
  }
  // short fur streaks inside the body and head
  for (let i = 0; i < 160; i++) {
    const x = 330 + rnd() * 364;
    const y = 540 + rnd() * 300;
    if (!furMask[Math.floor(y) * W + Math.floor(x)]) continue;
    const len = 10 + rnd() * 16;
    const ang = (Math.PI / 2) + (rnd() - 0.5) * 0.9;
    const c = rnd() < 0.5 ? FUR_LIGHT : FUR_DARK;
    thickLine(x, y, x + Math.cos(ang) * len, y + Math.sin(ang) * len, 2, c, 0.12);
  }
}

function hashNoise(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

function furNoise(): void {
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!furMask[y * W + x]) continue;
      const n = (hashNoise(x, y) - 0.5) * 11;
      const i = (y * W + x) * 3;
      fb[i] = clamp255(fb[i] + n);
      fb[i + 1] = clamp255(fb[i + 1] + n);
      fb[i + 2] = clamp255(fb[i + 2] + n);
    }
  }
}

function vignette(): void {
  for (let y = 0; y < H; y++) {
    const dy = (y - 512) / 512;
    for (let x = 0; x < W; x++) {
      const dx = (x - 512) / 512;
      const r2 = dx * dx + dy * dy;
      if (r2 <= 0.45) continue;
      const f = 1 - 0.1 * (r2 - 0.45);
      const i = (y * W + x) * 3;
      fb[i] = clamp255(fb[i] * f);
      fb[i + 1] = clamp255(fb[i + 1] * f);
      fb[i + 2] = clamp255(fb[i + 2] * f);
    }
  }
}

// ---- PNG encoding -------------------------------------------------------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function encodePNG(): Buffer {
  const raw = Buffer.alloc(H * (1 + W * 3));
  // per-row filter choice among None(0), Sub(1), Up(2): smallest |signed| sum
  for (let y = 0; y < H; y++) {
    const rowStart = y * W * 3;
    const scores = [0, 0, 0];
    const filtered: Array<Buffer> = [];
    for (let f = 0; f < 3; f++) {
      const buf = Buffer.alloc(W * 3);
      let s = 0;
      for (let x = 0; x < W * 3; x++) {
        let v = fb[rowStart + x];
        if (f === 1) {
          const left = x >= 3 ? fb[rowStart + x - 3] : 0;
          v = (v - left) & 0xff;
        } else if (f === 2) {
          const up = y > 0 ? fb[rowStart - W * 3 + x] : 0;
          v = (v - up) & 0xff;
        }
        buf[x] = v;
        const sv = v > 127 ? v - 256 : v;
        s += Math.abs(sv);
      }
      scores[f] = s;
      filtered.push(buf);
    }
    let best = 0;
    if (scores[1] < scores[best]) best = 1;
    if (scores[2] < scores[best]) best = 2;
    const off = y * (1 + W * 3);
    raw[off] = best;
    filtered[best].copy(raw, off + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---- main ---------------------------------------------------------------
function main(): void {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // never remove the output dir itself: clear only its children
  for (const child of fs.readdirSync(OUT_DIR)) {
    fs.rmSync(path.join(OUT_DIR, child), { recursive: true, force: true });
  }

  drawBackground();
  drawRugAndShadow();
  drawTail();
  drawYarnBall();
  drawBody();
  drawEars();
  drawHead();
  drawFace();
  drawPaws();
  drawButterfly();
  furStrokes();
  furNoise();
  vignette();

  const png = encodePNG();
  fs.writeFileSync(OUT_FILE, png);
  console.log(`wrote ${OUT_FILE} (${png.length} bytes, ${W}x${H})`);
}

main();
