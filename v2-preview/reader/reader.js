/**
 * Family Learning V2.0-C — Production Reading Engine
 *
 * Loads the active weekly book from weeks/catalog.json -> weeks/<id>/book.json
 * (or ?week=<id> override), renders 200 DPI WebP pages in StPageFlip (page-flip@2.0.7,
 * MIT) HTML mode, and arbitrates all touch/mouse gestures via GestureEngine.
 */

import { GestureEngine } from './gesture-engine.js';

const APP_VERSION = '2.0-c.1';
const CATALOG_URL = `./weeks/catalog.json?v=${APP_VERSION}`;

const $ = (id) => document.getElementById(id);

const stageEl = $('fl-stage');
const zoomLayerEl = $('fl-zoom-layer');
const menuBtn = $('fl-menu-btn');
const menuPanel = $('fl-menu-panel');
const jumpSelect = $('fl-jump');
const layoutBtn = $('fl-layout-btn');
const fullBtn = $('fl-full-btn');
const pagePill = $('fl-page-pill');
const toastEl = $('fl-toast');
const versionEl = $('fl-version');

let manifest = null;
let weekBaseUrl = '';
let pageFlip = null;
let gesture = null;

let currentPage = 0;
let layoutPref = 'auto'; // 'auto' | 'single' | 'dual'
let currentDual = false;
let soloBackCover = false; // D01: allows independent single-page reading of last page on odd-page books
let baseBookSize = { width: 360, height: 510 };
let lastViewport = { w: 0, h: 0 };

let pillTimer = null;
let toastTimer = null;
const runtimeErrors = [];

window.addEventListener('error', (ev) => {
  runtimeErrors.push(ev.message || String(ev.error || 'Unknown error'));
});
window.addEventListener('unhandledrejection', (ev) => {
  runtimeErrors.push(String(ev.reason || 'Unhandled rejection'));
});

function isLineInAppBrowser() {
  return /Line\//i.test(navigator.userAgent || '');
}

function updateAppHeight() {
  const h = window.innerHeight || document.documentElement.clientHeight;
  document.documentElement.style.setProperty('--app-h', `${h}px`);
}

function showPagePill(text) {
  pagePill.textContent = text;
  pagePill.classList.add('is-visible');
  clearTimeout(pillTimer);
  pillTimer = setTimeout(() => pagePill.classList.remove('is-visible'), 1200);
}

function showToast(text, duration = 2600) {
  toastEl.textContent = text;
  toastEl.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('is-visible'), duration);
}

function isMenuOpen() {
  return !menuPanel.hidden;
}

function openMenu() {
  menuPanel.hidden = false;
  menuBtn.setAttribute('aria-expanded', 'true');
}

function closeMenu() {
  menuPanel.hidden = true;
  menuBtn.setAttribute('aria-expanded', 'false');
}

/**
 * Smart single/dual determination:
 * - Phone portrait / landscape (height < 560) & Tablet portrait: single
 * - Tablet landscape & Desktop: dual
 */
function shouldUseDual(viewW, viewH) {
  if (soloBackCover) return false;
  if (layoutPref === 'single') return false;
  if (layoutPref === 'dual') return true;
  return viewW >= 820 && viewH >= 560 && viewW > viewH * 1.15;
}

function computePageDimensions(viewW, viewH, dual, ratio) {
  const cols = dual ? 2 : 1;
  const pageH = Math.floor(Math.min(viewH, viewW / (ratio * cols)));
  const pageW = Math.floor(pageH * ratio);
  return {
    pageW: Math.max(160, pageW),
    pageH: Math.max(220, pageH),
    bookW: Math.max(160, pageW) * cols,
    bookH: Math.max(220, pageH),
  };
}

function pageImageUrl(page) {
  const rel = page.file || `pages/${page.slug}.webp`;
  return `${weekBaseUrl}/${rel}?v=${APP_VERSION}`;
}

function buildPageElements(eagerIndex = 0) {
  const frag = document.createDocumentFragment();
  manifest.pages.forEach((p, idx) => {
    const div = document.createElement('div');
    div.className = 'fl-page';
    div.dataset.pageIndex = String(idx);
    div.dataset.density = 'soft';

    const img = document.createElement('img');
    img.src = pageImageUrl(p);
    img.alt = p.title;
    img.draggable = false;
    img.decoding = 'async';
    img.loading = idx === eagerIndex ? 'eager' : 'lazy';
    div.appendChild(img);
    frag.appendChild(div);
  });
  return frag;
}

function updatePageIndicator(pageIndex) {
  if (!manifest) return;
  const total = manifest.pages.length;
  const p = manifest.pages[pageIndex];
  const label = p ? `${p.title} · ${pageIndex + 1} / ${total}` : `${pageIndex + 1} / ${total}`;
  showPagePill(label);
  jumpSelect.value = String(pageIndex);
}

function mountPageFlip({ preservePage = true } = {}) {
  if (!manifest) return;

  const viewW = stageEl.clientWidth || window.innerWidth;
  const viewH = stageEl.clientHeight || window.innerHeight;
  const dual = shouldUseDual(viewW, viewH);
  currentDual = dual;

  const dims = computePageDimensions(viewW, viewH, dual, manifest.aspectRatio);
  baseBookSize = { width: dims.bookW, height: dims.bookH };

  const targetPage = preservePage ? Math.min(currentPage, manifest.pages.length - 1) : 0;

  if (pageFlip) {
    try {
      pageFlip.destroy();
    } catch (_) {}
    pageFlip = null;
  }

  const freshHost = document.createElement('div');
  freshHost.id = 'fl-book-host';
  freshHost.className = 'fl-book-host';
  freshHost.style.width = `${dims.bookW}px`;
  freshHost.style.height = `${dims.bookH}px`;
  zoomLayerEl.innerHTML = '';
  zoomLayerEl.appendChild(freshHost);

  freshHost.appendChild(buildPageElements(targetPage));

  const StPageFlip = window.St && window.St.PageFlip;
  if (!StPageFlip) {
    throw new Error('StPageFlip (window.St.PageFlip) failed to load.');
  }

  pageFlip = new StPageFlip(freshHost, {
    width: dims.pageW,
    height: dims.pageH,
    size: 'fixed',
    usePortrait: !dual,
    startPage: targetPage,
    drawShadow: true,
    flippingTime: 520,
    maxShadowOpacity: 0.35,
    showCover: true,
    mobileScrollSupport: false,
    useMouseEvents: false,
    showPageCorners: true,
    autoSize: false,
  });

  pageFlip.loadFromHTML(freshHost.querySelectorAll('.fl-page'));

  pageFlip.on('flip', (e) => {
    const nextIdx = e.data;
    const lastIdx = manifest.pages.length - 1;
    if (soloBackCover && nextIdx < lastIdx) {
      soloBackCover = false;
      currentPage = nextIdx;
      mountPageFlip({ preservePage: true });
      updatePageIndicator(currentPage);
      return;
    }
    currentPage = nextIdx;
    updatePageIndicator(currentPage);
  });

  currentPage = targetPage;
  jumpSelect.value = String(currentPage);

  if (gesture) {
    gesture.reclamp();
  }
}

function abortFlipSafely() {
  if (!pageFlip) return;
  try {
    pageFlip.userStop({ x: 0, y: 0 }, true);
    const render = pageFlip.getRender();
    if (render) {
      render.finishAnimation();
      render.setBottomPage(null);
      render.setFlippingPage(null);
      render.clearShadow();
    }
    const fc = pageFlip.getFlipController && pageFlip.getFlipController();
    if (fc) {
      fc.calc = null;
      fc.flippingPage = null;
      fc.bottomPage = null;
      if (fc.state !== 'read') {
        fc.state = 'read';
        if (typeof pageFlip.updateState === 'function') {
          pageFlip.updateState('read');
        }
      }
    }
    pageFlip.turnToPage(currentPage);
    pageFlip.update();
  } catch (_) {
    try {
      pageFlip.turnToPage(currentPage);
    } catch (__) {}
  }
}

function quickFlip(dir, corner = 'top') {
  if (!pageFlip || !manifest) return;
  const lastIdx = manifest.pages.length - 1;
  const isOddBook = manifest.pages.length % 2 === 1;
  if (dir > 0) {
    // D01: In dual mode on an odd-page book, flipping forward from [lastIdx-1, lastIdx] enters solo back-cover
    if (currentDual && isOddBook && currentPage === lastIdx - 1) {
      soloBackCover = true;
      currentPage = lastIdx;
      mountPageFlip({ preservePage: true });
      updatePageIndicator(currentPage);
      return;
    }
    if (currentPage < lastIdx) {
      pageFlip.flipNext(corner);
    }
  } else {
    if (soloBackCover && currentPage === lastIdx) {
      soloBackCover = false;
      currentPage = Math.max(0, lastIdx - 1);
      mountPageFlip({ preservePage: true });
      updatePageIndicator(currentPage);
      return;
    }
    if (currentPage > 0) {
      pageFlip.flipPrev(corner);
    }
  }
}

async function toggleFullscreen() {
  closeMenu();
  const docEl = document.documentElement;
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement;

  if (fsEl) {
    try {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) await document.webkitExitFullscreen();
    } catch (_) {}
    return;
  }

  const req = docEl.requestFullscreen || docEl.webkitRequestFullscreen;
  if (!req || isLineInAppBrowser()) {
    updateAppHeight();
    showToast('已以可用視窗全滿顯示（此瀏覽器不支援系統全螢幕）');
    return;
  }

  try {
    await req.call(docEl);
  } catch (_) {
    updateAppHeight();
    showToast('已以可用視窗全滿顯示');
  }
}

function updateLayoutButtonLabel() {
  const labels = {
    auto: `版面：自動 (${currentDual ? '雙頁' : '單頁'})`,
    single: '版面：單頁',
    dual: '版面：雙頁',
  };
  layoutBtn.textContent = labels[layoutPref];
}

function handleResize() {
  updateAppHeight();
  const viewW = stageEl.clientWidth || window.innerWidth;
  const viewH = stageEl.clientHeight || window.innerHeight;

  if (Math.abs(viewW - lastViewport.w) <= 2 && Math.abs(viewH - lastViewport.h) <= 2) {
    return;
  }
  lastViewport = { w: viewW, h: viewH };

  if (!manifest) return;

  const prevZoom = gesture ? gesture.getState().scale : 1.0;
  mountPageFlip({ preservePage: true });
  updateLayoutButtonLabel();
  if (gesture && prevZoom > 1.0) {
    gesture.reclamp();
  }
}

async function resolveActiveWeek() {
  const res = await fetch(CATALOG_URL);
  if (!res.ok) throw new Error(`Failed to load catalog.json (${res.status})`);
  const catalog = await res.json();
  const requested = new URLSearchParams(window.location.search).get('week');
  const entry =
    (requested && catalog.weeks.find((w) => w.id === requested)) ||
    catalog.weeks.find((w) => w.id === catalog.activeWeek) ||
    catalog.weeks[0];
  if (!entry) throw new Error('No active week found in catalog.json');
  weekBaseUrl = `./${entry.path.replace(/^\.?\//, '')}`;
  const bookRes = await fetch(`${weekBaseUrl}/book.json?v=${APP_VERSION}`);
  if (!bookRes.ok) throw new Error(`Failed to load book.json (${bookRes.status})`);
  return bookRes.json();
}

async function init() {
  updateAppHeight();
  lastViewport = {
    w: stageEl.clientWidth || window.innerWidth,
    h: stageEl.clientHeight || window.innerHeight,
  };

  manifest = await resolveActiveWeek();
  document.title = `${manifest.title} · Family Learning ${manifest.version}`;
  versionEl.textContent = `${manifest.version} · ${manifest.id}`;

  jumpSelect.innerHTML = '';
  manifest.pages.forEach((p, idx) => {
    jumpSelect.add(new Option(`${idx + 1}. ${p.title}`, String(idx)));
  });

  gesture = new GestureEngine({
    stageEl,
    zoomLayerEl,
    getBookEl: () => (pageFlip && pageFlip.getUI() ? pageFlip.getUI().getDistElement() : null),
    getBookSize: () => baseBookSize,
    isMenuOpen,
    onCloseMenu: closeMenu,
    onFlipStart: (pos) => pageFlip && pageFlip.startUserTouch(pos),
    onFlipMove: (pos, isTouch) => pageFlip && pageFlip.userMove(pos, isTouch),
    onFlipEnd: (pos, isSwipe) => pageFlip && pageFlip.userStop(pos, isSwipe),
    onAbortFlip: abortFlipSafely,
    onQuickFlip: quickFlip,
  });

  mountPageFlip({ preservePage: false });
  updateLayoutButtonLabel();
  updatePageIndicator(0);

  menuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isMenuOpen()) closeMenu();
    else openMenu();
  });

  jumpSelect.addEventListener('change', (e) => {
    const target = Number(e.target.value);
    closeMenu();
    if (pageFlip && Number.isFinite(target)) {
      const lastIdx = manifest.pages.length - 1;
      const isOddBook = manifest.pages.length % 2 === 1;
      if (isOddBook && target === lastIdx && currentDual) {
        soloBackCover = true;
        currentPage = lastIdx;
        mountPageFlip({ preservePage: true });
        updatePageIndicator(currentPage);
        return;
      }
      if (soloBackCover && target < lastIdx) {
        soloBackCover = false;
        currentPage = target;
        mountPageFlip({ preservePage: true });
        updatePageIndicator(currentPage);
        return;
      }
      pageFlip.turnToPage(target);
      currentPage = target;
      updatePageIndicator(currentPage);
    }
  });

  layoutBtn.addEventListener('click', () => {
    const order = ['auto', 'single', 'dual'];
    layoutPref = order[(order.indexOf(layoutPref) + 1) % order.length];
    mountPageFlip({ preservePage: true });
    updateLayoutButtonLabel();
    showToast(layoutBtn.textContent, 1400);
  });

  fullBtn.addEventListener('click', toggleFullscreen);

  window.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') quickFlip(1, 'top');
    else if (e.key === 'ArrowLeft') quickFlip(-1, 'top');
    else if (e.key === 'Escape' && isMenuOpen()) closeMenu();
  });

  let resizeRaf = 0;
  const scheduleResize = () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(handleResize);
  };
  window.addEventListener('resize', scheduleResize);
  window.addEventListener('orientationchange', scheduleResize);
  document.addEventListener('fullscreenchange', scheduleResize);

  window.__FL_DEBUG__ = {
    getState: () => ({
      version: manifest ? manifest.version : null,
      weekId: manifest ? manifest.id : null,
      currentPage,
      pageCount: manifest ? manifest.pages.length : 0,
      dual: currentDual,
      soloBackCover,
      layoutPref,
      baseBookSize,
      gesture: gesture ? gesture.getState() : null,
      flipState: pageFlip ? pageFlip.getState() : null,
      errors: [...runtimeErrors],
    }),
    flipNext: () => quickFlip(1, 'top'),
    flipPrev: () => quickFlip(-1, 'top'),
    turnToPage: (idx) => {
      if (pageFlip) {
        pageFlip.turnToPage(idx);
        currentPage = idx;
        updatePageIndicator(idx);
      }
    },
    setZoom: (s, x, y) => gesture && gesture.setZoom(s, x, y),
    resetZoom: () => gesture && gesture.resetZoom(),
    setLayoutPref: (pref) => {
      layoutPref = pref;
      mountPageFlip({ preservePage: true });
      updateLayoutButtonLabel();
    },
    abortFlip: abortFlipSafely,
  };
}

init().catch((err) => {
  runtimeErrors.push(err.message || String(err));
  showToast('教材載入失敗，請重新整理', 4000);
});
