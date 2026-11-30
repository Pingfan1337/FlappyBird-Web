// Zero-DOM in-canvas Retina HUD & compositor overlay eliminator.
//
// At boot, `buildCompositeAtlas(atlasImg)` draws the original 1024x1024 atlas
// onto an offscreen canvas and bakes 2x Retina HUD icons, badge background, and
// a padded monospace glyph strip into the empty [320..980, 540..740] region.
// During gameplay, `CanvasHud` appends button/text quads directly into the
// single GPU draw call with zero DOM overlays and zero per-frame allocations.

const GLYPHS = '0123456789.|- FPSms';
const GLYPH_MAP = new Int8Array(128).fill(-1);
for (let i = 0; i < GLYPHS.length; i++) GLYPH_MAP[GLYPHS.charCodeAt(i)] = i;

// Atlas pixel coordinates inside the 1024x1024 composite texture.
const BTN_PAUSE_RECT = [320, 540, 68, 68];
const BTN_MUTE_OFF_RECT = [396, 540, 68, 68];
const BTN_MUTE_ON_RECT = [472, 540, 68, 68];
const BTN_FPS_OFF_RECT = [548, 540, 68, 68];
const BTN_FPS_ON_RECT = [624, 540, 68, 68];
const BADGE_BG_RECT = [320, 620, 304, 48];

const GLYPH_START_X = 320;
const GLYPH_START_Y = 680;
const GLYPH_CELL_W = 24;
const GLYPH_CELL_H = 36;
const GLYPH_PAD_X = 5;
const GLYPH_PAD_Y = 6;
const GLYPH_INNER_W = 14; // 7 CSS px @ 2x
const GLYPH_INNER_H = 24; // 12 CSS px @ 2x

// Precomputed normalized UV boxes inside the 1024x1024 atlas.
const uvBox = r => [r[0] / 1024, r[1] / 1024, r[2] / 1024, r[3] / 1024];
const UV_PAUSE = uvBox(BTN_PAUSE_RECT);
const UV_MUTE_OFF = uvBox(BTN_MUTE_OFF_RECT);
const UV_MUTE_ON = uvBox(BTN_MUTE_ON_RECT);
const UV_FPS_OFF = uvBox(BTN_FPS_OFF_RECT);
const UV_FPS_ON = uvBox(BTN_FPS_ON_RECT);
const UV_BADGE = uvBox(BADGE_BG_RECT);

const GLYPH_U = new Float32Array(GLYPHS.length);
const GLYPH_V = new Float32Array(GLYPHS.length);
const GLYPH_UW = GLYPH_INNER_W / 1024;
const GLYPH_VH = GLYPH_INNER_H / 1024;
for (let i = 0; i < GLYPHS.length; i++) {
  GLYPH_U[i] = (GLYPH_START_X + i * GLYPH_CELL_W + GLYPH_PAD_X) / 1024;
  GLYPH_V[i] = (GLYPH_START_Y + GLYPH_PAD_Y) / 1024;
}

const CH_SPACE = GLYPH_MAP[' '.charCodeAt(0)];
const CH_DOT = GLYPH_MAP['.'.charCodeAt(0)];
const CH_PIPE = GLYPH_MAP['|'.charCodeAt(0)];
const CH_DASH = GLYPH_MAP['-'.charCodeAt(0)];
const CH_F = GLYPH_MAP['F'.charCodeAt(0)];
const CH_P = GLYPH_MAP['P'.charCodeAt(0)];
const CH_S = GLYPH_MAP['S'.charCodeAt(0)];
const CH_9 = GLYPH_MAP['9'.charCodeAt(0)];
const CH_M = GLYPH_MAP['m'.charCodeAt(0)];
const CH_s = GLYPH_MAP['s'.charCodeAt(0)];

function drawRoundedButton(ctx, x, y, w, h, radius, fill, stroke, lineWidth) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = stroke;
  ctx.stroke();
}

export function buildCompositeAtlas(atlasImg) {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d', { alpha: true });
  ctx.drawImage(atlasImg, 0, 0);

  // 1. Pause button (320, 540, 68x68 -> 34x34 CSS px @ 2x)
  {
    const [bx, by, bw, bh] = BTN_PAUSE_RECT;
    drawRoundedButton(ctx, bx + 1, by + 1, bw - 2, bh - 2, 20, 'rgba(15, 23, 42, 0.56)', 'rgba(255, 255, 255, 0.24)', 2);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const sx = bw / 24, sy = bh / 24;
    const s = (bw * 0.5) / 24;
    const ox = bx + bw * 0.25, oy = by + bh * 0.25;
    ctx.strokeRect(ox + 6 * s, oy + 4 * s, 4 * s, 16 * s);
    ctx.strokeRect(ox + 14 * s, oy + 4 * s, 4 * s, 16 * s);
    void sx; void sy;
  }

  // 2. Sound ON & OFF buttons
  for (let muted = 0; muted <= 1; muted++) {
    const [bx, by, bw, bh] = muted ? BTN_MUTE_ON_RECT : BTN_MUTE_OFF_RECT;
    drawRoundedButton(ctx, bx + 1, by + 1, bw - 2, bh - 2, 20, 'rgba(15, 23, 42, 0.56)', 'rgba(255, 255, 255, 0.24)', 2);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const s = (bw * 0.5) / 24;
    const ox = bx + bw * 0.25, oy = by + bh * 0.25;
    // Speaker body
    ctx.beginPath();
    ctx.moveTo(ox + 11 * s, oy + 5 * s);
    ctx.lineTo(ox + 6 * s, oy + 9 * s);
    ctx.lineTo(ox + 2 * s, oy + 9 * s);
    ctx.lineTo(ox + 2 * s, oy + 15 * s);
    ctx.lineTo(ox + 6 * s, oy + 15 * s);
    ctx.lineTo(ox + 11 * s, oy + 19 * s);
    ctx.closePath();
    ctx.stroke();

    if (!muted) {
      ctx.beginPath();
      ctx.arc(ox + 12 * s, oy + 12 * s, 5 * s, -0.78, 0.78);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(ox + 12 * s, oy + 12 * s, 9 * s, -0.78, 0.78);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(ox + 22 * s, oy + 9 * s);
      ctx.lineTo(ox + 16 * s, oy + 15 * s);
      ctx.moveTo(ox + 16 * s, oy + 9 * s);
      ctx.lineTo(ox + 22 * s, oy + 15 * s);
      ctx.stroke();
    }
  }

  // 3. FPS Toggle OFF & ON buttons
  for (let active = 0; active <= 1; active++) {
    const [bx, by, bw, bh] = active ? BTN_FPS_ON_RECT : BTN_FPS_OFF_RECT;
    drawRoundedButton(
      ctx, bx + 1, by + 1, bw - 2, bh - 2, 20,
      active ? 'rgba(15, 23, 42, 0.74)' : 'rgba(15, 23, 42, 0.56)',
      active ? 'rgba(255, 255, 255, 0.50)' : 'rgba(255, 255, 255, 0.24)',
      2
    );
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const s = (bw * 0.5) / 24;
    const ox = bx + bw * 0.25, oy = by + bh * 0.25;
    ctx.beginPath();
    ctx.moveTo(ox + 3 * s, oy + 12 * s);
    ctx.lineTo(ox + 7 * s, oy + 12 * s);
    ctx.lineTo(ox + 10 * s, oy + 5 * s);
    ctx.lineTo(ox + 14 * s, oy + 19 * s);
    ctx.lineTo(ox + 17 * s, oy + 12 * s);
    ctx.lineTo(ox + 21 * s, oy + 12 * s);
    ctx.stroke();
  }

  // 4. FPS Badge background pill (320, 620, 304x48 -> 152x24 CSS px @ 2x)
  {
    const [bx, by, bw, bh] = BADGE_BG_RECT;
    drawRoundedButton(ctx, bx + 1, by + 1, bw - 2, bh - 2, 16, 'rgba(15, 23, 42, 0.48)', 'rgba(255, 255, 255, 0.18)', 2);
  }

  // 5. Monospace glyph strip at y = 680 (19 padded 24x36 cells)
  ctx.font = '600 20px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < GLYPHS.length; i++) {
    const ch = GLYPHS[i];
    const cx = GLYPH_START_X + i * GLYPH_CELL_W + GLYPH_CELL_W * 0.5;
    const cy = GLYPH_START_Y + GLYPH_CELL_H * 0.5 + 0.5;
    // Crisp 1px dark drop shadow baked offline (zero GPU shader cost per frame).
    ctx.fillStyle = 'rgba(0, 0, 0, 0.80)';
    ctx.fillText(ch, cx, cy + 1.5);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(ch, cx, cy);
  }

  return canvas;
}

export class CanvasHud {
  constructor() {
    this.cssWidth = 288;
    this.cssHeight = 512;
    this.safeTop = 0;
    this.safeRight = 0;
    this.safeBottom = 0;
    this.safeLeft = 0;
    this.showPause = false;
    this.muted = false;
    this.showFps = true;

    this.chars = new Uint8Array(24);
    this.len = 0;
    this._resetText();
  }

  _resetText() {
    // Default placeholder: "-- FPS | P99 -- ms"
    const s = '-- FPS | P99 -- ms';
    this.len = s.length;
    for (let i = 0; i < this.len; i++) {
      this.chars[i] = GLYPH_MAP[s.charCodeAt(i)];
    }
  }

  setViewport(cssWidth, cssHeight, safeTop, safeRight, safeBottom, safeLeft) {
    this.cssWidth = cssWidth;
    this.cssHeight = cssHeight;
    this.safeTop = safeTop;
    this.safeRight = safeRight;
    this.safeBottom = safeBottom;
    this.safeLeft = safeLeft;
  }

  _pushInt(v) {
    if (v <= 0) {
      this.chars[this.len++] = 0;
      return;
    }
    let d100 = Math.trunc(v / 100);
    let d10 = Math.trunc((v % 100) / 10);
    const d1 = v % 10;
    if (d100 > 0) {
      if (d100 > 9) d100 = 9;
      this.chars[this.len++] = d100;
      this.chars[this.len++] = d10;
    } else if (d10 > 0) {
      this.chars[this.len++] = d10;
    }
    this.chars[this.len++] = d1;
  }

  // Zero-allocation formatting of `<fps> FPS | P99 <int>.<frac> ms`
  setMetrics(fpsInt, p99TenthsInt) {
    if (fpsInt < 0) fpsInt = 0;
    if (fpsInt > 999) fpsInt = 999;
    if (p99TenthsInt < 0) p99TenthsInt = 0;
    if (p99TenthsInt > 9999) p99TenthsInt = 9999;

    const c = this.chars;
    this.len = 0;
    if (fpsInt === 0) {
      c[this.len++] = CH_DASH;
      c[this.len++] = CH_DASH;
    } else {
      this._pushInt(fpsInt);
    }
    c[this.len++] = CH_SPACE;
    c[this.len++] = CH_F;
    c[this.len++] = CH_P;
    c[this.len++] = CH_S;
    c[this.len++] = CH_SPACE;
    c[this.len++] = CH_PIPE;
    c[this.len++] = CH_SPACE;
    c[this.len++] = CH_P;
    c[this.len++] = CH_9;
    c[this.len++] = CH_9;
    c[this.len++] = CH_SPACE;
    this._pushInt(Math.trunc(p99TenthsInt / 10));
    c[this.len++] = CH_DOT;
    c[this.len++] = p99TenthsInt % 10;
    c[this.len++] = CH_SPACE;
    c[this.len++] = CH_M;
    c[this.len++] = CH_s;
  }

  // Hit-test in CSS coordinates relative to canvas top-left.
  hitTest(cssX, cssY, pad = 4) {
    const top = this.safeTop + 10;
    let x = this.safeLeft + 12;
    const size = 34;
    const gap = 8;

    if (this.showPause) {
      if (cssX >= x - pad && cssX <= x + size + pad && cssY >= top - pad && cssY <= top + size + pad) {
        return 'pause';
      }
      x += size + gap;
    }

    if (cssX >= x - pad && cssX <= x + size + pad && cssY >= top - pad && cssY <= top + size + pad) {
      return 'mute';
    }
    x += size + gap;

    if (cssX >= x - pad && cssX <= x + size + pad && cssY >= top - pad && cssY <= top + size + pad) {
      return 'fps';
    }

    if (this.showFps) {
      const bw = 152, bh = 24;
      const bx = this.cssWidth - this.safeRight - 12 - bw;
      const by = top + 5;
      if (cssX >= bx - pad && cssX <= bx + bw + pad && cssY >= by - pad && cssY <= by + bh + pad) {
        return 'fps';
      }
    }

    return null;
  }

  appendQuads(layout, quads) {
    const px = 1 / layout.scale;
    const top = (this.safeTop + 10) * px;
    let x = (this.safeLeft + 12) * px;
    const size = 34 * px;
    const step = 42 * px; // 34 + 8 gap

    if (this.showPause) {
      quads.push(x, top, size, size, UV_PAUSE[0], UV_PAUSE[1], UV_PAUSE[2], UV_PAUSE[3], 1, 0);
      x += step;
    }

    const muteUv = this.muted ? UV_MUTE_ON : UV_MUTE_OFF;
    quads.push(x, top, size, size, muteUv[0], muteUv[1], muteUv[2], muteUv[3], 1, 0);
    x += step;

    const fpsUv = this.showFps ? UV_FPS_ON : UV_FPS_OFF;
    quads.push(x, top, size, size, fpsUv[0], fpsUv[1], fpsUv[2], fpsUv[3], 1, 0);

    if (this.showFps) {
      const bw = 152 * px;
      const bh = 24 * px;
      const bx = (this.cssWidth - this.safeRight - 12 - 152) * px;
      const by = (this.safeTop + 15) * px;
      quads.push(bx, by, bw, bh, UV_BADGE[0], UV_BADGE[1], UV_BADGE[2], UV_BADGE[3], 1, 0);

      const cw = 7 * px;
      const ch = 12 * px;
      const totalW = this.len * cw;
      let tx = bx + (bw - totalW) * 0.5;
      const ty = by + (bh - ch) * 0.5;
      for (let i = 0; i < this.len; i++) {
        const gi = this.chars[i];
        if (gi !== CH_SPACE && gi >= 0) {
          quads.push(tx, ty, cw, ch, GLYPH_U[gi], GLYPH_V[gi], GLYPH_UW, GLYPH_VH, 1, 0);
        }
        tx += cw;
      }
    }
  }
}
