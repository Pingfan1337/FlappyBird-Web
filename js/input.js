// Unified low-latency input controller for touch, mouse, trackpad, keyboard, and gamepad.
//
// - Non-passive `touchstart`/`touchmove`/`touchend` on <canvas> immediately suppresses
//   iOS Safari / WKWebView zoom, loupe, bounce, and synthetic compatibility mouse/click IPC.
// - Checks in-canvas HUD hit-targets (`pause` / `mute` / `fps`) before flapping.
// - Two-finger double-tap matches the iOS shell's FPS toggle gesture.
// - Sub-16ms taps/keypresses are latched across 1 simulation tick so fast clicks never miss UI buttons.
// - Keyboard repeat is ignored so holding Space/Up cannot auto-flap.
// - Gamepad polling runs inside the render loop with zero event allocations.

const FLAP_KEYS = new Set(['Space', 'ArrowUp', 'KeyW', 'KeyJ', 'Enter']);

export class InputController {
  constructor(canvas, game, getLayout, actions) {
    this.canvas = canvas;
    this.game = game;
    this.getLayout = getLayout;
    this.actions = actions; // { unlockAudio, isPaused, togglePause, toggleMute, toggleFps, isModalOpen, closeModal, hud, syncHud }
    this.rectLeft = 0;
    this.rectTop = 0;
    this._lx = 0;
    this._ly = 0;

    this.activeTouchId = null;
    this.mouseDown = false;
    this.lastTouchTime = -1e9;
    this.twoFingerDownAt = 0;
    this.twoFingerLastTapAt = 0;
    this.twoFingerPending = false;
    this.activeKey = null;
    this.prevGamepadDown = false;
    this.hasGamepad = false;

    this._bindEvents();
  }

  setCanvasOrigin(left, top) {
    this.rectLeft = left;
    this.rectTop = top;
  }

  _updateCoords(clientX, clientY) {
    const layout = this.getLayout();
    this._lx = layout.inputX(clientX - this.rectLeft);
    this._ly = layout.inputY(clientY - this.rectTop);
  }

  _canUseVirtualPlayButton() {
    const g = this.game;
    return g.fade.done && ((g.menu && g.buttons[0].shown) || (g.panelMode === 2 && g.buttons[0].shown));
  }

  _triggerHudAction(hit) {
    if (hit === 'pause') {
      this.actions.togglePause();
      return true;
    }
    if (hit === 'mute') {
      this.actions.toggleMute();
      return true;
    }
    if (hit === 'fps') {
      this.actions.toggleFps();
      return true;
    }
    return false;
  }

  _updateHoverCursor(cssX, cssY, lx, ly) {
    let overButton = this.actions.hud?.hitTest(cssX, cssY, 2) !== null;
    if (!overButton) {
      const buttons = this.game.buttons;
      for (let i = 0; i < 8; i++) {
        if (buttons[i].shown && buttons[i].contains(lx, ly)) { overButton = true; break; }
      }
    }
    this.canvas.style.cursor = overButton ? 'pointer' : 'default';
  }

  _bindEvents() {
    const c = this.canvas;
    const g = this.game;

    // WebKit/iOS Safari reliably grants Web Audio user-activation on touchstart/touchend/mousedown/keydown.
    // Remove these extra window capture listeners once unlocked so zero overhead remains per tap.
    const unlockEvents = ['touchstart', 'touchend', 'mousedown', 'keydown'];
    const unlock = () => {
      if (this.actions.unlockAudio()) {
        for (const ev of unlockEvents) window.removeEventListener(ev, unlock, true);
      }
    };
    for (const ev of unlockEvents) {
      window.addEventListener(ev, unlock, { capture: true, passive: true });
    }

    c.addEventListener('contextmenu', e => e.preventDefault());

    // Direct non-passive touch events prevent WebKit gesture recognizers and
    // eliminate synthetic compatibility mouse/click DOM hit-testing after taps.
    c.addEventListener('touchstart', e => {
      if (!this.actions.isModalOpen()) e.preventDefault();
      this.lastTouchTime = performance.now();
      this.actions.unlockAudio();

      if (this.actions.isModalOpen()) return;

      const totalTouches = e.touches.length;
      if (totalTouches === 2) {
        this.twoFingerPending = true;
        this.twoFingerDownAt = this.lastTouchTime;
      } else if (totalTouches > 2) {
        this.twoFingerPending = false;
      }

      const t = e.changedTouches[0];
      if (!t) return;

      const cssX = t.clientX - this.rectLeft;
      const cssY = t.clientY - this.rectTop;
      const hudHit = this.actions.hud?.hitTest(cssX, cssY, 6) ?? null;
      if (hudHit && totalTouches === 1) {
        this._triggerHudAction(hudHit);
        return;
      }

      if (this.actions.isPaused()) {
        this.actions.togglePause(false);
        return;
      }

      if (this.activeTouchId !== null && totalTouches > 1) return;

      this._updateCoords(t.clientX, t.clientY);
      this.activeTouchId = t.identifier;
      g.touchX = this._lx;
      g.touchY = this._ly;
      g.touching = true;
      g.touchLatch = true;
      g.touchBegin();
    }, { passive: false });

    c.addEventListener('touchmove', e => {
      if (!this.actions.isModalOpen()) e.preventDefault();
      this.lastTouchTime = performance.now();
      if (this.activeTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (t.identifier === this.activeTouchId) {
          this._updateCoords(t.clientX, t.clientY);
          g.touchX = this._lx;
          g.touchY = this._ly;
          break;
        }
      }
    }, { passive: false });

    const endTouch = e => {
      if (!this.actions.isModalOpen()) e.preventDefault();
      const now = performance.now();
      this.lastTouchTime = now;

      if (this.twoFingerPending && e.touches.length === 0) {
        this.twoFingerPending = false;
        if (now - this.twoFingerDownAt < 380) {
          if (now - this.twoFingerLastTapAt < 450) {
            this.twoFingerLastTapAt = 0;
            this.actions.toggleFps();
          } else {
            this.twoFingerLastTapAt = now;
          }
        }
      }

      if (this.activeTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === this.activeTouchId) {
          g.touching = false;
          this.activeTouchId = null;
          break;
        }
      }
    };

    c.addEventListener('touchend', endTouch, { passive: false });
    c.addEventListener('touchcancel', endTouch, { passive: true });

    // Desktop mouse / trackpad input
    c.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      if (performance.now() - this.lastTouchTime < 500) return;
      this.actions.unlockAudio();

      if (this.actions.isModalOpen()) return;

      const cssX = e.clientX - this.rectLeft;
      const cssY = e.clientY - this.rectTop;
      const hudHit = this.actions.hud?.hitTest(cssX, cssY, 2) ?? null;
      if (hudHit) {
        this._triggerHudAction(hudHit);
        return;
      }

      if (this.actions.isPaused()) {
        this.actions.togglePause(false);
        return;
      }

      this._updateCoords(e.clientX, e.clientY);
      this.mouseDown = true;
      g.touchX = this._lx;
      g.touchY = this._ly;
      g.touching = true;
      g.touchLatch = true;
      g.touchBegin();
    });

    c.addEventListener('mousemove', e => {
      if (performance.now() - this.lastTouchTime < 500) return;
      this._updateCoords(e.clientX, e.clientY);
      if (this.mouseDown) {
        g.touchX = this._lx;
        g.touchY = this._ly;
      } else {
        this._updateHoverCursor(e.clientX - this.rectLeft, e.clientY - this.rectTop, this._lx, this._ly);
      }
    }, { passive: true });

    window.addEventListener('mouseup', () => {
      if (!this.mouseDown) return;
      this.mouseDown = false;
      g.touching = false;
    }, { passive: true });

    window.addEventListener('keydown', e => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.code === 'Escape') {
        if (this.actions.isModalOpen()) { e.preventDefault(); this.actions.closeModal(); return; }
        if (g.playing || this.actions.isPaused()) { e.preventDefault(); this.actions.togglePause(); return; }
        return;
      }

      if (this.actions.isModalOpen()) {
        if (e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); this.actions.closeModal(); }
        return;
      }

      if (e.code === 'KeyP') {
        e.preventDefault();
        if (g.playing || this.actions.isPaused()) this.actions.togglePause();
        return;
      }
      if (e.code === 'KeyM') { e.preventDefault(); this.actions.toggleMute(); return; }
      if (e.code === 'KeyF' || e.code === 'F3') { e.preventDefault(); this.actions.toggleFps(); return; }
      if (e.code === 'KeyR') {
        if (!g.menu && g.fade.done && !this.actions.isPaused()) {
          e.preventDefault();
          this.actions.unlockAudio();
          g.forceFade(5);
        }
        return;
      }

      if (!FLAP_KEYS.has(e.code)) return;
      e.preventDefault();
      if (e.repeat) return;

      this.actions.unlockAudio();

      if (this.actions.isPaused()) {
        this.actions.togglePause(false);
        return;
      }

      if (this._canUseVirtualPlayButton()) {
        this.activeKey = e.code;
        g.virtualButton = 0;
        g.virtualHeld = true;
        g.virtualLatch = true;
      } else {
        g.touchBegin();
      }
    });

    window.addEventListener('keyup', e => {
      if (e.code === this.activeKey) {
        this.activeKey = null;
        g.virtualHeld = false;
      }
    });

    window.addEventListener('blur', () => {
      this.activeTouchId = null;
      this.mouseDown = false;
      this.twoFingerPending = false;
      this.activeKey = null;
      g.touching = false;
      g.virtualHeld = false;
      this.prevGamepadDown = false;
    });

    window.addEventListener('gamepadconnected', () => { this.hasGamepad = true; });
    window.addEventListener('gamepaddisconnected', () => {
      const pads = navigator.getGamepads?.();
      let connected = false;
      if (pads) {
        for (let i = 0; i < pads.length; i++) {
          if (pads[i]) { connected = true; break; }
        }
      }
      this.hasGamepad = connected;
    });
  }

  pollGamepad() {
    if (!this.hasGamepad || !navigator.getGamepads) return;
    const pads = navigator.getGamepads();
    let down = false;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (!p) continue;
      if (p.buttons[0]?.pressed || p.buttons[12]?.pressed || p.buttons[9]?.pressed) {
        down = true;
        break;
      }
    }
    if (down !== this.prevGamepadDown) {
      this.prevGamepadDown = down;
      if (down) {
        this.actions.unlockAudio();
        if (this.actions.isModalOpen()) { this.actions.closeModal(); return; }
        if (this.actions.isPaused()) { this.actions.togglePause(false); return; }
        if (this._canUseVirtualPlayButton()) {
          this.game.virtualButton = 0;
          this.game.virtualHeld = true;
          this.game.virtualLatch = true;
        } else {
          this.game.touchBegin();
        }
      } else {
        this.game.virtualHeld = false;
      }
    }
  }
}
