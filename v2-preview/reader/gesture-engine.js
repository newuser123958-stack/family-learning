/**
 * Family Learning V2.0-A — Decoupled Pointer Events Gesture State Machine
 *
 * Manages 1.0x–3.0x pinch-zoom, single-finger pan when zoomed, 3-finger
 * re-anchoring, mid-flip 2nd-finger abort, edge tap flip, and short-swipe flip.
 * Intentionally omits double-tap zoom per Spec §6.2 to avoid child mis-taps.
 */

export const MIN_SCALE = 1.0;
export const MAX_SCALE = 3.0;
const ZOOM_LOCK_EPS = 1.02;
const SNAP_BACK_EPS = 1.03;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export class GestureEngine {
  /**
   * @param {Object} opts
   * @param {HTMLElement} opts.stageEl - Full viewport reading stage receiving pointer events
   * @param {HTMLElement} opts.zoomLayerEl - Element receiving CSS translate3d/scale transform
   * @param {() => HTMLElement | null} opts.getBookEl - Returns current StPageFlip distElement
   * @param {() => { width: number, height: number }} opts.getBookSize - Base (1x) book pixel size
   * @param {() => boolean} opts.isMenuOpen - Whether floating menu is open
   * @param {() => void} opts.onCloseMenu - Closes floating menu
   * @param {(pos: {x:number,y:number}) => void} opts.onFlipStart
   * @param {(pos: {x:number,y:number}, isTouch: boolean) => void} opts.onFlipMove
   * @param {(pos: {x:number,y:number}, isSwipe: boolean) => void} opts.onFlipEnd
   * @param {() => void} opts.onAbortFlip - Cancels active flip & restores current page
   * @param {(dir: 1 | -1, corner: 'top' | 'bottom') => void} opts.onQuickFlip
   * @param {(state: {scale:number,tx:number,ty:number,mode:string}) => void} [opts.onStateChange]
   */
  constructor(opts) {
    this.opts = opts;
    this.stageEl = opts.stageEl;
    this.zoomLayerEl = opts.zoomLayerEl;

    this.scale = 1.0;
    this.tx = 0;
    this.ty = 0;
    this.mode = 'IDLE'; // IDLE | PENDING_SINGLE | FLIP_DRAG | PAN_DRAG | PINCH_ZOOM

    /** @type {Map<number, {x: number, y: number, pointerType: string}>} */
    this.points = new Map();
    this.anchor = null;
    this.flipActive = false;
    this.menuDismissedOnDown = false;

    this._bindEvents();
    this.applyTransform();
  }

  getState() {
    return {
      scale: this.scale,
      tx: this.tx,
      ty: this.ty,
      mode: this.mode,
      activePointers: this.points.size,
    };
  }

  resetZoom() {
    this.scale = 1.0;
    this.tx = 0;
    this.ty = 0;
    this.applyTransform();
  }

  /**
   * Re-clamps translation bounds after viewport resize/orientation change
   * WITHOUT resetting the user's current zoom scale.
   */
  reclamp() {
    this.applyTransform();
  }

  /**
   * Programmatic zoom helper (also useful for automated verification).
   */
  setZoom(nextScale, clientX, clientY) {
    const c = this._stageCenter();
    const targetScale = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    const fx = typeof clientX === 'number' ? clientX : c.x;
    const fy = typeof clientY === 'number' ? clientY : c.y;
    const ratio = targetScale / this.scale;

    this.tx = (fx - c.x) - (fx - c.x - this.tx) * ratio;
    this.ty = (fy - c.y) - (fy - c.y - this.ty) * ratio;
    this.scale = targetScale;
    this.applyTransform();
  }

  applyTransform() {
    const { width: bookW, height: bookH } = this.opts.getBookSize();
    const viewW = this.stageEl.clientWidth || window.innerWidth;
    const viewH = this.stageEl.clientHeight || window.innerHeight;

    this.scale = clamp(this.scale, MIN_SCALE, MAX_SCALE);

    if (this.scale <= 1.0001) {
      this.scale = 1.0;
      this.tx = 0;
      this.ty = 0;
    } else {
      const bx = Math.max(0, (bookW * this.scale - viewW) / 2);
      const by = Math.max(0, (bookH * this.scale - viewH) / 2);
      this.tx = clamp(this.tx, -bx, bx);
      this.ty = clamp(this.ty, -by, by);
    }

    this.zoomLayerEl.style.transform = `translate3d(${this.tx.toFixed(2)}px, ${this.ty.toFixed(2)}px, 0) scale(${this.scale.toFixed(4)})`;
    if (this.opts.onStateChange) {
      this.opts.onStateChange(this.getState());
    }
  }

  _stageCenter() {
    const rect = this.stageEl.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
  }

  _toBookLocal(clientX, clientY) {
    const bookEl = this.opts.getBookEl();
    if (!bookEl) return { x: 0, y: 0 };
    const rect = bookEl.getBoundingClientRect();
    // Convert screen coords to unscaled book-local coords
    return {
      x: (clientX - rect.left) / this.scale,
      y: (clientY - rect.top) / this.scale,
    };
  }

  _pairMetrics() {
    const iter = this.points.values();
    const a = iter.next().value;
    const b = iter.next().value;
    if (!a || !b) return null;
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    };
  }

  _snapshotPinchAnchor() {
    const pair = this._pairMetrics();
    if (!pair) return;
    this.anchor = {
      x: pair.x,
      y: pair.y,
      d: pair.d,
      s: this.scale,
      tx: this.tx,
      ty: this.ty,
    };
  }

  _abortActiveFlipIfNeeded() {
    if (this.flipActive) {
      this.flipActive = false;
      this.opts.onAbortFlip();
    }
  }

  _onPointerDown = (e) => {
    // Ignore non-primary mouse buttons
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    // If floating menu is open, dismiss it cleanly and do not trigger a tap-flip on this touch
    if (this.opts.isMenuOpen()) {
      this.opts.onCloseMenu();
      this.menuDismissedOnDown = true;
      return;
    }
    this.menuDismissedOnDown = false;

    this.points.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      pointerType: e.pointerType,
    });

    try {
      this.stageEl.setPointerCapture(e.pointerId);
    } catch (_) {
      // Synthetic events or unsupported environments
    }

    if (this.points.size === 1) {
      this.anchor = {
        x: e.clientX,
        y: e.clientY,
        tx: this.tx,
        ty: this.ty,
        t: performance.now(),
        pointerType: e.pointerType,
      };
      if (this.scale > ZOOM_LOCK_EPS) {
        this.mode = 'PAN_DRAG';
      } else {
        this.mode = 'PENDING_SINGLE';
      }
    } else if (this.points.size === 2) {
      // 2nd finger joined: immediately abort any in-progress flip without changing page
      this._abortActiveFlipIfNeeded();
      this.mode = 'PINCH_ZOOM';
      this._snapshotPinchAnchor();
    } else {
      // 3rd+ finger joined: re-snapshot anchor cleanly so no jump occurs
      this._abortActiveFlipIfNeeded();
      this.mode = 'PINCH_ZOOM';
      this._snapshotPinchAnchor();
    }
  };

  _onPointerMove = (e) => {
    if (!this.points.has(e.pointerId)) {
      // Mouse hover corner-curl hint when idle at 1.0x
      if (e.pointerType === 'mouse' && this.mode === 'IDLE' && this.scale <= ZOOM_LOCK_EPS) {
        const localPos = this._toBookLocal(e.clientX, e.clientY);
        this.opts.onFlipMove(localPos, false);
      }
      return;
    }

    this.points.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      pointerType: e.pointerType,
    });

    if (this.mode === 'PINCH_ZOOM' && this.points.size >= 2 && this.anchor) {
      const pair = this._pairMetrics();
      if (!pair) return;
      const c = this._stageCenter();
      const nextScale = clamp((this.anchor.s * pair.d) / this.anchor.d, MIN_SCALE, MAX_SCALE);
      const ratio = nextScale / this.anchor.s;

      this.scale = nextScale;
      this.tx = (pair.x - c.x) - (this.anchor.x - c.x - this.anchor.tx) * ratio;
      this.ty = (pair.y - c.y) - (this.anchor.y - c.y - this.anchor.ty) * ratio;
      this.applyTransform();
      return;
    }

    if (this.mode === 'PAN_DRAG' && this.points.size === 1 && this.anchor) {
      this.tx = this.anchor.tx + (e.clientX - this.anchor.x);
      this.ty = this.anchor.ty + (e.clientY - this.anchor.y);
      this.applyTransform();
      return;
    }

    if (this.mode === 'PENDING_SINGLE' && this.points.size === 1 && this.anchor) {
      const dx = e.clientX - this.anchor.x;
      const dy = e.clientY - this.anchor.y;
      if (Math.hypot(dx, dy) > 8) {
        this.mode = 'FLIP_DRAG';
        this.flipActive = true;
        const startLocal = this._toBookLocal(this.anchor.x, this.anchor.y);
        this.opts.onFlipStart(startLocal);
        const curLocal = this._toBookLocal(e.clientX, e.clientY);
        this.opts.onFlipMove(curLocal, e.pointerType !== 'mouse');
      }
      return;
    }

    if (this.mode === 'FLIP_DRAG' && this.points.size === 1) {
      const curLocal = this._toBookLocal(e.clientX, e.clientY);
      this.opts.onFlipMove(curLocal, e.pointerType !== 'mouse');
    }
  };

  _endPointer = (e, cancelled = false) => {
    if (this.menuDismissedOnDown && !this.points.has(e.pointerId)) {
      this.menuDismissedOnDown = false;
      return;
    }

    if (!this.points.has(e.pointerId)) return;
    this.points.delete(e.pointerId);

    // Handle multi-touch transitions (e.g. 3->2 or 2->1) without jump
    if (this.mode === 'PINCH_ZOOM') {
      if (this.points.size >= 2) {
        // 3->2 fingers: re-snapshot remaining pair to prevent jump
        this._snapshotPinchAnchor();
        return;
      }
      if (this.points.size === 1) {
        // 2->1 finger: smoothly transition to PAN_DRAG if zoomed
        const remaining = this.points.values().next().value;
        this.anchor = {
          x: remaining.x,
          y: remaining.y,
          tx: this.tx,
          ty: this.ty,
          t: 0,
          pointerType: remaining.pointerType,
        };
        this.mode = this.scale > ZOOM_LOCK_EPS ? 'PAN_DRAG' : 'IDLE';
        return;
      }
      // 0 fingers left
      if (this.scale < SNAP_BACK_EPS) {
        this.resetZoom();
      }
      this.mode = 'IDLE';
      this.anchor = null;
      return;
    }

    // If other pointers still exist, wait for them
    if (this.points.size > 0) return;

    const now = performance.now();
    const dt = this.anchor ? now - this.anchor.t : 9999;
    const dx = this.anchor ? e.clientX - this.anchor.x : 0;
    const dy = this.anchor ? e.clientY - this.anchor.y : 0;
    const dist = Math.hypot(dx, dy);

    if (this.mode === 'FLIP_DRAG') {
      if (cancelled) {
        this._abortActiveFlipIfNeeded();
      } else {
        // Natural short-swipe detection: quick horizontal flick >= 36px
        const isQuickSwipe = dt < 280 && Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy) * 1.15;
        const localPos = this._toBookLocal(e.clientX, e.clientY);
        if (isQuickSwipe) {
          this.flipActive = false;
          this.opts.onFlipEnd(localPos, true);
          const corner = e.clientY < window.innerHeight / 2 ? 'top' : 'bottom';
          this.opts.onQuickFlip(dx < 0 ? 1 : -1, corner);
        } else {
          this.flipActive = false;
          this.opts.onFlipEnd(localPos, false);
        }
      }
    } else if (this.mode === 'PENDING_SINGLE' && !cancelled && this.scale <= ZOOM_LOCK_EPS) {
      // Edge tap flip (left 22% = prev, right 22% = next)
      if (dt < 320 && dist < 10) {
        const rect = this.stageEl.getBoundingClientRect();
        const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
        const corner = e.clientY < rect.top + rect.height / 2 ? 'top' : 'bottom';
        if (relX <= 0.22) {
          this.opts.onQuickFlip(-1, corner);
        } else if (relX >= 0.78) {
          this.opts.onQuickFlip(1, corner);
        }
      }
    }

    this.mode = 'IDLE';
    this.anchor = null;
  };

  _onPointerUp = (e) => this._endPointer(e, false);
  _onPointerCancel = (e) => this._endPointer(e, true);
  _onLostPointerCapture = (e) => this._endPointer(e, true);

  _onBlurOrHide = () => {
    this.points.clear();
    this._abortActiveFlipIfNeeded();
    this.mode = 'IDLE';
    this.anchor = null;
  };

  _bindEvents() {
    this.stageEl.addEventListener('pointerdown', this._onPointerDown);
    this.stageEl.addEventListener('pointermove', this._onPointerMove);
    this.stageEl.addEventListener('pointerup', this._onPointerUp);
    this.stageEl.addEventListener('pointercancel', this._onPointerCancel);
    this.stageEl.addEventListener('lostpointercapture', this._onLostPointerCapture);
    window.addEventListener('blur', this._onBlurOrHide);
    document.addEventListener('visibilitychange', this._onBlurOrHide);
  }

  destroy() {
    this.stageEl.removeEventListener('pointerdown', this._onPointerDown);
    this.stageEl.removeEventListener('pointermove', this._onPointerMove);
    this.stageEl.removeEventListener('pointerup', this._onPointerUp);
    this.stageEl.removeEventListener('pointercancel', this._onPointerCancel);
    this.stageEl.removeEventListener('lostpointercapture', this._onLostPointerCapture);
    window.removeEventListener('blur', this._onBlurOrHide);
    document.removeEventListener('visibilitychange', this._onBlurOrHide);
  }
}
