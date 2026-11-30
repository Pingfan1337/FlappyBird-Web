// Port of src/Core/Presentation.hpp and src/Core/FramePacingStats.hpp.
//
// Fixed 60 Hz simulation with per-entity linear interpolation, full-screen
// adaptive layout (vertical sky/ground extension on portrait, tiled parallax
// sky/ground + clipped playfield on landscape), and P99 frame-pacing stats.
import { RECT, SPR } from './atlas.js';
import { BIRD_ENTITY, LAND_ENTITY } from './game.js';

const W = id => RECT[id * 4 + 2];
const H = id => RECT[id * 4 + 3];
const U = id => RECT[id * 4] / 1024;
const V = id => RECT[id * 4 + 1] / 1024;
const UW = id => RECT[id * 4 + 2] / 1024;
const VH = id => RECT[id * 4 + 3] / 1024;

function insertionSort(arr, n) {
  for (let i = 1; i < n; i++) {
    const v = arr[i];
    let j = i - 1;
    while (j >= 0 && arr[j] > v) {
      arr[j + 1] = arr[j];
      j--;
    }
    arr[j + 1] = v;
  }
}

// Fixed 60 Hz simulation with continuous alpha-beta VSync phase-locked loop
// and mid-phase offset — filters 1ms Safari quantization & main-thread rAF wakeup
// jitter while adapting smoothly across 60Hz, 80Hz, 120Hz ProMotion, 144Hz, 240Hz.
export class PresentationClock {
  static step = 1 / 60;
  static initialPhase = (1 / 60) * 0.125;
  constructor() {
    this.lastRaw = 0;
    this.vTime = 0;
    this.period = 1 / 60;
    this.periodPrimed = false;
    this.remainder = PresentationClock.initialPhase;
    this.primed = false;
  }
  reset() {
    this.lastRaw = 0;
    this.vTime = 0;
    this.period = 1 / 60;
    this.periodPrimed = false;
    this.remainder = PresentationClock.initialPhase;
    this.primed = false;
  }
  advance(timestampSec) {
    if (!this.primed) {
      this.primed = true;
      this.lastRaw = timestampSec;
      this.vTime = timestampSec;
      this.remainder = PresentationClock.initialPhase;
      return 1;
    }
    const rawDt = timestampSec - this.lastRaw;
    if (rawDt <= 0) return 0;
    this.lastRaw = timestampSec;

    let dt;
    if (rawDt > 0.25) {
      this.vTime = timestampSec;
      this.periodPrimed = false;
      dt = 0.1;
    } else if (!this.periodPrimed) {
      if (rawDt >= 0.003 && rawDt <= 0.035) {
        this.period = rawDt;
        this.periodPrimed = true;
      }
      this.vTime = timestampSec;
      dt = rawDt > 0.1 ? 0.1 : rawDt;
    } else {
      const pred = this.vTime + this.period;
      const err = timestampSec - pred;
      const absErr = err < 0 ? -err : err;
      const u = absErr >= 0.008 ? 1 : absErr / 0.008;
      const u2 = u * u;
      const u4 = u2 * u2;
      const alpha = 0.06 + 0.94 * u4;

      let nextVTime = pred + err * alpha;
      if (rawDt >= 0.0035 && rawDt <= 0.025) {
        // Low-pass the period estimate with constant small gain unless phase error itself is large,
        // so wake-up jitter doesn't feed back as derivative wobble into this.period.
        const periodGain = 0.04 + 0.30 * u4;
        const nextPeriod = this.period + (rawDt - this.period) * periodGain;
        this.period = nextPeriod < 0.0035 ? 0.0035 : nextPeriod > 0.025 ? 0.025 : nextPeriod;
      }

      const minV = timestampSec - 0.008;
      const maxV = timestampSec + 0.004;
      if (nextVTime < minV) nextVTime = minV;
      if (nextVTime > maxV) nextVTime = maxV;
      if (nextVTime < this.vTime) nextVTime = this.vTime;

      dt = nextVTime - this.vTime;
      if (dt > 0.1) dt = 0.1;
      this.vTime = nextVTime;
    }

    this.remainder += dt;
    const ticks = Math.trunc((this.remainder + 1e-9) / PresentationClock.step);
    const rem = this.remainder - ticks * PresentationClock.step;
    this.remainder = rem > 0 ? rem : 0;
    return ticks;
  }
  blend() {
    const b = this.remainder / PresentationClock.step;
    return b < 0 ? 0 : b > 1 ? 1 : b;
  }
}

export class ViewLayout {
  constructor() { this.width = 288; this.height = 512; this.offsetX = 0; this.offsetY = 0; this.scale = 1; }
  static make(pointsWidth, pointsHeight, safeTop = 0, safeBottom = 0) {
    const l = new ViewLayout();
    if (pointsWidth <= 0 || pointsHeight <= 0) return l;
    l.scale = Math.min(pointsWidth / 288, pointsHeight / 512);
    l.width = pointsWidth / l.scale;
    l.height = pointsHeight / l.scale;
    l.offsetX = (l.width - 288) / 2;
    const maxY = Math.max(0, l.height - 512);
    l.offsetY = Math.min(maxY, Math.max(0, (l.height - 512 + (safeTop - safeBottom) / l.scale) / 2));
    return l;
  }
  inputX(x) { return Math.trunc(x / this.scale - this.offsetX); }
  inputY(y) { return Math.trunc(y / this.scale - this.offsetY); }
  flightCeiling() { return -Math.ceil(this.offsetY) - 44; } // OriginalBird::maxSpriteBottom = 44
}

export class FramePacingStats {
  constructor() {
    this.intervals = new Float64Array(256);
    this.sorted = new Float64Array(256);
    this.snap = { frames: 0, p99Milliseconds: 0 };
    this.reset();
  }
  reset() { this.size = 0; this.cursor = 0; this.frames = 0; this.last = 0; }
  presented(timeSec) {
    if (timeSec <= 0 || timeSec <= this.last) return;
    if (this.last > 0 && timeSec - this.last < 0.25) {
      this.intervals[this.cursor] = (timeSec - this.last) * 1000;
      this.cursor = (this.cursor + 1) & 255;
      if (this.size < 256) this.size++;
    }
    this.last = timeSec;
    this.frames++;
  }
  take() {
    const n = this.size, frames = this.frames;
    this.frames = 0;
    this.snap.frames = frames;
    if (!n) { this.snap.p99Milliseconds = 0; return this.snap; }
    for (let i = 0; i < n; i++) this.sorted[i] = this.intervals[i];
    insertionSort(this.sorted, n);
    this.snap.p99Milliseconds = this.sorted[Math.trunc((n - 1) * 99 / 100)];
    return this.snap;
  }
}

// Preallocated quad buffer (zero per-frame allocations).
export class QuadBuffer {
  constructor(cap = 256) {
    this.n = 0; this.cap = cap;
    this.x = new Float32Array(cap); this.y = new Float32Array(cap);
    this.w = new Float32Array(cap); this.h = new Float32Array(cap);
    this.u = new Float32Array(cap); this.v = new Float32Array(cap);
    this.uw = new Float32Array(cap); this.vh = new Float32Array(cap);
    this.alpha = new Float32Array(cap); this.angle = new Float32Array(cap);
  }
  push(x, y, w, h, u, v, uw, vh, alpha = 1, angle = 0) {
    if (this.n >= this.cap) return;
    const i = this.n++;
    this.x[i] = x; this.y[i] = y; this.w[i] = w; this.h[i] = h;
    this.u[i] = u; this.v[i] = v; this.uw[i] = uw; this.vh[i] = vh;
    this.alpha[i] = alpha; this.angle[i] = angle;
  }
  pushSprite(id, x, y, w, h, alpha = 1, angle = 0) {
    this.push(x, y, w, h, U(id), V(id), UW(id), VH(id), alpha, angle);
  }
  // Single texel center sample (zero UV span) for solid sky/sand fills.
  pushSolid(tx, ty, x, y, w, h, alpha = 1) {
    this.push(x, y, w, h, (tx + 0.5) / 1024, (ty + 0.5) / 1024, 0, 0, alpha, 0);
  }
}

function findPreviousIndex(old, now, index) {
  const ent = now.entity[index];
  if (ent !== 0) {
    for (let i = 0; i < old.n; i++) if (old.entity[i] === ent) return i;
    return -1;
  }
  const spr = now.sprite[index];
  const isBird = spr >= SPR.bird0_0 && spr <= SPR.bird2_2;
  let occurrence = 0, oldCount = 0, nowCount = 0;
  for (let i = 0; i < now.n; i++) {
    const c = now.sprite[i];
    if (isBird ? (c >= SPR.bird0_0 && c <= SPR.bird2_2) : c === spr) {
      nowCount++;
      if (i < index) occurrence++;
    }
  }
  for (let i = 0; i < old.n; i++) {
    const c = old.sprite[i];
    if (isBird ? (c >= SPR.bird0_0 && c <= SPR.bird2_2) : c === spr) oldCount++;
  }
  if (oldCount !== nowCount) return -1;
  for (let i = 0; i < old.n; i++) {
    const c = old.sprite[i];
    if ((isBird ? (c >= SPR.bird0_0 && c <= SPR.bird2_2) : c === spr) && occurrence-- === 0) return i;
  }
  return -1;
}

// Compose the frame into `out`. Mirrors Presentation.hpp::composeFrame, with
// seamless horizontal tiling of sky/city/ground on wide (landscape) viewports
// and clipping of pipes to the canonical playfield [offsetX, offsetX + 288]
// when the viewport is wider than 288 logical units.
export function composeFrame(game, blend, layout, out, wideMode = true) {
  out.n = 0;
  const old = game.previous, now = game.draws;
  const bgId = game.night ? SPR.bg_night : SPR.bg_day;
  const landId = SPR.land;
  const bgPx = RECT[bgId * 4], bgPy = RECT[bgId * 4 + 1];
  const landPx = RECT[landId * 4], landPy = RECT[landId * 4 + 1];

  // Solid sky & sand overscan (-8..+8 avoids black edges during screen shake).
  // In runtime wideMode=true, draw only the upper sky strip above `bg` and emit sand once
  // below `land` (+30) so TBDR fragment overdraw drops from ~3.6x to ~1.05x.
  const wide = wideMode && layout.width > 288.5;
  if (wideMode) {
    const topSkyH = layout.offsetY + 10;
    if (topSkyH > 0) out.pushSolid(bgPx + 1, bgPy + 1, -8, -8, layout.width + 16, topSkyH, 1);
  } else {
    out.pushSolid(bgPx + 1, bgPy + 1, -8, -8, layout.width + 16, layout.height + 16, 1);
    const floorY = layout.offsetY + 400;
    out.pushSolid(landPx + 40, landPy + 40, -8, floorY, layout.width + 16, layout.height - floorY + 8, 1);
  }
  const clipL = layout.offsetX;
  const clipR = layout.offsetX + 288;

  for (let i = 0; i < now.n; i++) {
    const spr = now.sprite[i];
    let x = now.x[i], y = now.y[i], angle = now.angle[i], alpha = now.alpha[i];
    const pi = findPreviousIndex(old, now, i);
    if (pi >= 0) {
      let targetX = x;
      if (spr === landId && targetX > old.x[pi]) targetX -= 24;
      if (Math.abs(targetX - old.x[pi]) <= 32 && Math.abs(y - old.y[pi]) <= 32) {
        x = old.x[pi] + (targetX - old.x[pi]) * blend;
        y = old.y[pi] + (y - old.y[pi]) * blend;
        angle = old.angle[pi] + (angle - old.angle[pi]) * blend;
        alpha = old.alpha[pi] + (alpha - old.alpha[pi]) * blend;
      }
    }

    if (spr === SPR.black || spr === SPR.white) {
      out.pushSprite(spr, -8, -8, layout.width + 16, layout.height + 16, alpha, 0);
      continue;
    }

    let sw = W(spr), sh = H(spr);
    let u = U(spr), v = V(spr), uw = UW(spr), vh = VH(spr);

    // Extend upper pipe shaft cleanly when tall portrait viewports reveal above y = -8.
    if (spr === SPR.pipe_down && y + layout.offsetY > -8) {
      const sx = x + layout.offsetX, sy = -8, sH = y + layout.offsetY + 8;
      const shaftVH = 32 / 1024;
      if (wide) pushClipped(out, sx, sy, sw, sH, u, v, uw, shaftVH, alpha, clipL, clipR);
      else out.push(sx, sy, sw, sH, u, v, uw, shaftVH, alpha, 0);
    }

    if (spr === SPR.bg_day || spr === SPR.bg_night) {
      sh = 400; vh = 400 / 1024;
      if (wide) {
        // Tile horizontally across the full viewport; odd tiles mirror UV to avoid seams.
        const pad = 0.5 / 1024;
        const u0 = u + pad, uw0 = uw - 2 * pad;
        const minK = Math.floor((-8 - layout.offsetX) / 288);
        const maxK = Math.ceil((layout.width + 8 - layout.offsetX) / 288) - 1;
        for (let k = minK; k <= maxK; k++) {
          const tx = layout.offsetX + k * 288;
          if ((k & 1) !== 0) out.push(tx, y + layout.offsetY, 288, sh, u0 + uw0, v, -uw0, vh, alpha, 0);
          else out.push(tx, y + layout.offsetY, 288, sh, u0, v, uw0, vh, alpha, 0);
        }
        continue;
      }
    }

    if (spr === landId) {
      const groundY = y + layout.offsetY;
      if (wideMode) {
        const sandY = groundY + 30;
        const sandH = layout.height - sandY + 8;
        if (sandH > 0) out.pushSolid(landPx + 40, landPy + 40, -8, sandY, layout.width + 16, sandH, alpha);
      } else {
        out.pushSolid(landPx + 40, landPy + 40, -8, groundY, layout.width + 16, layout.height - groundY + 8, alpha);
      }
      sh = 32; vh = 32 / 1024;
      if (wide) {
        // Land pattern has an exact 24px period and 336px total width (14 * 24px).
        // Sampling an interior 288px (12 * 24px) slice avoids atlas-edge transparent bleed under LINEAR filtering.
        const tileW = 288;
        const tileU = u + 24 / 1024;
        const tileUW = tileW / 1024;
        const base = layout.offsetX + x;
        const minK = Math.floor((-8 - base) / tileW);
        const maxK = Math.ceil((layout.width + 8 - base) / tileW) - 1;
        for (let k = minK; k <= maxK; k++) {
          out.push(base + k * tileW, groundY, tileW, sh, tileU, v, tileUW, vh, alpha, 0);
        }
        continue;
      }
    }

    const dx = x + layout.offsetX, dy = y + layout.offsetY;
    if (wide && (spr === SPR.pipe_up || spr === SPR.pipe_down)) {
      pushClipped(out, dx, dy, sw, sh, u, v, uw, vh, alpha, clipL, clipR);
    } else {
      out.push(dx, dy, sw, sh, u, v, uw, vh, alpha, angle);
    }
  }

  // Subtle side framing on wide viewports so the 288-wide pipe playfield reads cleanly
  // while the sky, city skyline, and scrolling ground span edge-to-edge.
  if (wide) {
    const blackPx = RECT[SPR.black * 4], blackPy = RECT[SPR.black * 4 + 1];
    if (clipL > -8) out.pushSolid(blackPx + 1, blackPy + 1, -8, -8, clipL + 8, layout.height + 16, 0.14);
    if (clipR < layout.width + 8) out.pushSolid(blackPx + 1, blackPy + 1, clipR, -8, layout.width + 8 - clipR, layout.height + 16, 0.14);
  }

  const sx = game.shakeX, sy = game.shakeY;
  if (sx !== 0 || sy !== 0) {
    for (let i = 0; i < out.n; i++) { out.x[i] += sx; out.y[i] += sy; }
  }
}

function pushClipped(out, x, y, w, h, u, v, uw, vh, alpha, minX, maxX) {
  const x0 = x < minX ? minX : x;
  const x1 = x + w > maxX ? maxX : x + w;
  if (x1 <= x0) return;
  const u0 = u + ((x0 - x) / w) * uw;
  const u1 = u + ((x1 - x) / w) * uw;
  out.push(x0, y, x1 - x0, h, u0, v, u1 - u0, vh, alpha, 0);
}
