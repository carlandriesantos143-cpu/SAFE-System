/**
 * @file safe-alert/js/core/screen-fit.js
 * @description Keeps the zero-scroll screens (alert.html, drill.html, allclear.html) inside the VISIBLE screen,
 * including installed Android PWAs (WebAPK, standalone) with a gesture bar.
 *
 * Why: in standalone mode Chrome can lay the page out edge-to-edge (under the gesture / navigation bar) while
 * reporting env(safe-area-inset-bottom) = 0. 100dvh then extends under the bar and the bottom triage panel
 * is covered. CSS alone cannot see that, so this script:
 *   1. measures the real visible height (visualViewport / innerHeight) → --app-h on <html>;
 *   2. detects an edge-to-edge standalone window with no reported insets → --sys-top / --sys-bottom fallbacks;
 *   3. checks the result after layout and steps the screen through compaction levels (.fit-1 … .fit-5 on
 *      .em-screen) until the triage panel is fully on screen and nothing in the middle is clipped.
 * Add ?fitdebug=1 to the URL to show the measured values on the device.
 * Classic script, no globals besides window.ScreenFit. Load it before the page script.
 */
(function () {
  'use strict';
  var root = document.documentElement;
  var MAX_LEVEL = 5;
  var FALLBACK_TOP = 28, FALLBACK_BOTTOM = 48;   // status bar / 3-button nav (gesture bars are shorter)
  var raf = 0, debugEl = null, lastFit = 0;

  /** @returns {boolean} Installed app window (Android WebAPK / iOS home screen). */
  function standalone() {
    try {
      return window.matchMedia('(display-mode: standalone)').matches ||
             window.matchMedia('(display-mode: fullscreen)').matches ||
             window.navigator.standalone === true;
    } catch (e) { return false; }
  }

  /** @returns {{top: number, bottom: number}} env(safe-area-inset-*) in CSS px, as the browser reports them. */
  function insets() {
    var p = document.createElement('div');
    p.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;' +
      'padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);';
    document.body.appendChild(p);
    var cs = getComputedStyle(p);
    var r = { top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0 };
    p.remove();
    return r;
  }

  /** @returns {number} Height of what is actually visible, in CSS px (ignores pinch zoom). */
  function visibleHeight() {
    var h = window.innerHeight;
    var vv = window.visualViewport;
    if (vv && vv.scale <= 1.01 && vv.height > 0) h = Math.min(h, vv.height);
    return Math.floor(h);
  }

  /** Sets --app-h and, for an edge-to-edge standalone window without reported insets, the system-bar fallbacks. */
  function measure() {
    var h = visibleHeight();
    root.style.setProperty('--app-h', h + 'px');
    var ins = insets();
    var portrait = window.innerHeight > window.innerWidth;
    var screenLong = Math.max(screen.width || 0, screen.height || 0);
    var missing = screenLong - window.innerHeight;   // what the system bars take from the window, in CSS px
    var app = standalone() && portrait && screenLong > 0;
    // Window as tall as the physical screen = drawn under the status bar AND the navigation / gesture bar.
    var edgeToEdge = app && missing <= 2;
    // Only a status bar's worth missing (< 36px) = drawn under the navigation bar alone (seen on Android 3-button
    // and gesture devices). A normal window misses status bar + navigation bar (40px or more).
    var underNav = app && !edgeToEdge && missing < 36;
    root.style.setProperty('--sys-top', (edgeToEdge && ins.top < 1 ? FALLBACK_TOP : 0) + 'px');
    root.style.setProperty('--sys-bottom', ((edgeToEdge || underNav) && ins.bottom < 1 ? FALLBACK_BOTTOM : 0) + 'px');
    return { h: h, ins: ins, edgeToEdge: edgeToEdge || underNav, screenLong: screenLong };
  }

  /**
   * True while the triage panel reaches below the visible screen or the middle (Duck-Cover-Hold) is clipped.
   * @param {HTMLElement} scr .em-screen
   * @param {number} h Visible height.
   * @returns {boolean}
   */
  function overflowing(scr, h) {
    var sheet = scr.querySelector('.triage-sheet');
    if (sheet && sheet.getBoundingClientRect().bottom > h + 1) return true;
    var mid = scr.querySelector('.fit-mid');
    if (mid && mid.scrollHeight > mid.clientHeight + 1) return true;
    return scr.scrollHeight > scr.clientHeight + 1;
  }

  /** Measures, then applies the lowest compaction level that fits. */
  function fit() {
    raf = 0;
    lastFit = Date.now();
    var m = measure();                              // every page that loads this script gets --app-h / --sys-*
    var scr = document.querySelector('.em-screen');
    if (!scr) { if (debugEl) debugEl.textContent = 'visible ' + m.h + ' · inner ' + window.innerWidth + 'x' + window.innerHeight +
      ' · screen ' + (screen.width || 0) + 'x' + (screen.height || 0) + ' · inset t/b ' + m.ins.top + '/' + m.ins.bottom +
      ' · standalone ' + standalone() + ' · under bars ' + m.edgeToEdge; return; }
    var level = 0;
    for (var i = 1; i <= MAX_LEVEL; i++) scr.classList.remove('fit-' + i);
    while (level < MAX_LEVEL && overflowing(scr, m.h)) { level++; scr.classList.add('fit-' + level); }
    scr.setAttribute('data-fit', String(level));
    if (debugEl) {
      var sheet = scr.querySelector('.triage-sheet');
      debugEl.textContent = 'fit ' + level + ' · visible ' + m.h + ' · inner ' + window.innerWidth + 'x' + window.innerHeight +
        ' · screen ' + (screen.width || 0) + 'x' + (screen.height || 0) + ' · inset t/b ' + m.ins.top + '/' + m.ins.bottom +
        ' · standalone ' + standalone() + ' · edge ' + m.edgeToEdge +
        ' · panel bottom ' + (sheet ? Math.round(sheet.getBoundingClientRect().bottom) : '-');
    }
  }

  /** Re-fits on the next frame (coalesces bursts of resize events). */
  function schedule() { if (!raf) raf = requestAnimationFrame(fit); }

  if (/[?&]fitdebug=1\b/.test(location.search)) {
    debugEl = document.createElement('div');
    debugEl.style.cssText = 'position:fixed;left:4px;right:4px;top:4px;z-index:9999;padding:4px 6px;border-radius:6px;' +
      'background:rgba(0,0,0,.8);color:#fff;font:11px/1.35 monospace;pointer-events:none;';
    document.addEventListener('DOMContentLoaded', function () { document.body.appendChild(debugEl); });
  }

  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', function () { setTimeout(schedule, 250); });
  if (window.visualViewport) window.visualViewport.addEventListener('resize', schedule);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule); else schedule();
  window.addEventListener('load', function () { schedule(); setTimeout(schedule, 400); });   // after icons + images
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(schedule);
  try { window.matchMedia('(display-mode: standalone)').addEventListener('change', schedule); } catch (e) {}
  // Content that changes height after load (a button label wraps, the drill's tap hint disappears) re-fits too.
  // Size changes caused by fit() itself (within 120 ms) are ignored, so it never loops.
  if (window.ResizeObserver) {
    var ro = new ResizeObserver(function () { if (Date.now() - lastFit > 120) schedule(); });
    var watch = function () {
      ['.triage-sheet', '.eq-banner', '.dr-top', '.cl-actions'].forEach(function (sel) { var el = document.querySelector(sel); if (el) ro.observe(el); });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch); else watch();
  }

  window.ScreenFit = { refit: schedule };
})();
