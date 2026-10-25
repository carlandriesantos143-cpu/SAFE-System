/**
 * @file safe-alert/js/core/ui.js
 * @description Small UI helpers: vibration, shake-level labels, time formatting and toasts.
 * Part of the shared PWA runtime (formerly safe-alert.js). Load order is fixed in every page:
 * config → theme → storage → api → ui → account → push → responses → install-banner → status.
 * Classic scripts (not ES modules): top-level names are shared globals, as inline onclick handlers expect.
 */
// ── Continuous vibrate ───────────────────────────────────────
let _vibrateInterval = null;

/**
 * Repeats a vibration pattern until stopContinuousVibrate() is called (alarm and drill screens).
 * @param {number[]} pattern Vibration pattern in milliseconds.
 * @param {number} [gapMs=200] Pause between repeats (0 = back to back).
 * @returns {void}
 */
function startContinuousVibrate(pattern, gapMs = 200) {
  stopContinuousVibrate();
  if (!('vibrate' in navigator)) return;
  navigator.vibrate(pattern);
  const total = pattern.reduce((a, b) => a + b, 0);
  _vibrateInterval = setInterval(() => {
    navigator.vibrate(pattern);
  }, total + gapMs);
}

/** Stops the repeating vibration and any vibration in progress. @returns {void} */
function stopContinuousVibrate() {
  if (_vibrateInterval) {
    clearInterval(_vibrateInterval);
    _vibrateInterval = null;
  }
  if ('vibrate' in navigator) navigator.vibrate(0);
}

// ── Shake level label (sensor-relative) ──────────────────────
// A single building sensor cannot report PHIVOLCS Intensity (PEIS), so this is how hard THIS sensor shook
// (peak per-axis deviation from its calibrated baseline, m/s²). Plain-language 4-tier scale, identical to
// the admin dashboard (dashboard/safe-levels.js) — change both together:
//   Minor < 0.90 · Moderate 0.90–2.50 (starts at the official 0.90 m/s² trigger threshold)
//   · Strong 2.51–4.50 · Severe ≥ 4.51
// Name kept for compatibility. `cls` is the badge style (safe-alert.css .shk-*); the second class keeps
// the older badge colours working anywhere a page still styles .badge-*.
const SHAKE_CUTS = { moderate: 0.90, strong: 2.50, severe: 4.50 };
/**
 * Plain-language shake level for a peak reading (same 4-tier scale as dashboard/safe-levels.js).
 * @param {number|string} peak Peak deviation in m/s².
 * @returns {{key: string, label: string, short: string, cls: string}}
 */
function intensityLabel(peak) {
  const p = Math.abs(parseFloat(peak) || 0);
  if (p <  SHAKE_CUTS.moderate) return { key: 'minor',    label: 'Minor Shake',    short: 'Minor',    cls: 'shk-minor badge-slate'     };
  if (p <= SHAKE_CUTS.strong)   return { key: 'moderate', label: 'Moderate Shake', short: 'Moderate', cls: 'shk-moderate badge-yellow' };
  if (p <= SHAKE_CUTS.severe)   return { key: 'strong',   label: 'Strong Shake',   short: 'Strong',   cls: 'shk-strong badge-orange'   };
  return                               { key: 'severe',   label: 'Severe Shake',   short: 'Severe',   cls: 'shk-severe badge-red'      };
}

// ── Time formatting ──────────────────────────────────────────
/**
 * Relative time ("12s ago", "3m ago", "yesterday", "4 days ago").
 * @param {string} ts Timestamp ("YYYY-MM-DD HH:MM:SS" or ISO).
 * @returns {string} "—" when empty.
 */
function timeAgo(ts) {
  if (!ts) return '—';
  const diff = Math.floor((Date.now() - new Date(ts.replace(' ', 'T')).getTime()) / 1000);
  if (diff < 60)   return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff/60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff/3600)}h ago`;
  const d = Math.floor(diff/86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

/**
 * Timestamp as "YYYY-MM-DD HH:MM:SS".
 * @param {string} ts
 * @returns {string} "—" when empty.
 */
function formatTs(ts) {
  if (!ts) return '—';
  return ts.replace('T', ' ').slice(0, 19);
}

// ── Toast ────────────────────────────────────────────────────
/**
 * Shows a short message at the bottom of the screen.
 * @param {string} msg
 * @param {number} [duration=2500] Milliseconds before it hides.
 * @returns {void}
 */
function showToast(msg, duration = 2500) {
  let t = document.getElementById('safe-toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'safe-toast';
    t.className = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), duration);
}

// ── Vibrate (single) ─────────────────────────────────────────
/**
 * Vibrates once (ignored on devices without vibration).
 * @param {number[]} [pattern=[200,100,200]]
 * @returns {void}
 */
function vibrate(pattern = [200, 100, 200]) {
  if ('vibrate' in navigator) navigator.vibrate(pattern);
}
