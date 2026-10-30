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

// ── In-app confirmation dialog (replaces window.confirm) ─────
/**
 * Shows the shared confirmation modal (#customConfirmModal, a native <dialog> in the top layer: focus is kept
 * inside, Escape and a backdrop tap cancel). The safe choice (Cancel) has the initial focus.
 * @param {{title: string, body: string, note?: string, confirmText?: string, cancelText?: string, danger?: boolean,
 *   alertOnly?: boolean, icon?: 'info'|'warning'|'error'}} o
 *   Plain text only (set with textContent, never as HTML). alertOnly hides Cancel (a one-button notice).
 * @returns {Promise<boolean>} true when the action button was chosen (always true for alertOnly).
 */
function confirmDialog(o) {
  return new Promise(resolve => {
    let dlg = document.getElementById('customConfirmModal');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'customConfirmModal';
      dlg.className = 'safe-dialog';
      dlg.setAttribute('aria-labelledby', 'cm-title');
      dlg.setAttribute('aria-describedby', 'cm-body');
      dlg.innerHTML = `
        <div class="sd-icon" id="cm-icon" aria-hidden="true"></div>
        <h2 id="cm-title"></h2>
        <p id="cm-body"></p>
        <div class="cm-note" id="cm-note" hidden></div>
        <div class="sd-actions">
          <button type="button" class="btn btn-outline" id="cm-cancel"></button>
          <button type="button" class="btn" id="cm-ok"></button>
        </div>`;
      document.body.appendChild(dlg);
    }
    const $c = id => document.getElementById(id);
    $c('cm-title').textContent = o.title || 'Are you sure?';
    $c('cm-body').textContent  = o.body || '';
    $c('cm-note').textContent  = o.note || '';
    $c('cm-note').hidden = !o.note;
    $c('cm-cancel').textContent = o.cancelText || 'Cancel';
    $c('cm-cancel').hidden = !!o.alertOnly;
    $c('cm-ok').textContent = o.confirmText || 'Continue';
    $c('cm-ok').className = 'btn ' + (o.danger ? 'btn-danger' : 'btn-navy');
    $c('cm-icon').className = 'sd-icon' + (o.danger ? '' : ' neutral') + (o.icon ? ' is-' + o.icon : '');
    $c('cm-icon').innerHTML = '<svg viewBox="0 0 24 24">' + (CM_ICONS[o.icon] || CM_ICONS.logout) + '</svg>';
    const opener = document.activeElement;
    const done = val => {
      dlg.removeEventListener('cancel', onCancel);
      dlg.removeEventListener('click', onBackdrop);
      $c('cm-ok').onclick = $c('cm-cancel').onclick = null;
      if (dlg.open) { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); }
      if (opener && opener.focus) try { opener.focus(); } catch (e) {}
      resolve(val);
    };
    const dismissVal = !!o.alertOnly;                                    // a notice resolves true however it closes
    const onCancel = e => { e.preventDefault(); done(dismissVal); };      // Escape key
    const onBackdrop = e => { if (e.target === dlg) done(dismissVal); };  // tap outside the card
    dlg.addEventListener('cancel', onCancel);
    dlg.addEventListener('click', onBackdrop);
    $c('cm-ok').onclick = () => done(true);
    $c('cm-cancel').onclick = () => done(false);
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    (o.alertOnly || !o.danger ? $c('cm-ok') : $c('cm-cancel')).focus();   // danger: the safe choice (Cancel) first
  });
}
const CM_ICONS = {
  logout:  '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  info:    '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>',
  warning: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  error:   '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
};

/**
 * Promise confirm with the same signature as the Admin dashboard (window.showCustomConfirm in shell-core.js).
 * @param {{title?: string, message?: string, note?: string, confirmText?: string, cancelText?: string, type?: 'standard'|'danger'}} o
 * @returns {Promise<boolean>}
 */
function showCustomConfirm(o = {}) {
  return confirmDialog({ title: o.title, body: o.message, note: o.note, confirmText: o.confirmText,
    cancelText: o.cancelText, danger: o.type === 'danger' });
}
/**
 * Promise one-button notice (replaces window.alert).
 * @param {{title?: string, message?: string, okText?: string, type?: 'info'|'warning'|'error'}} o
 * @returns {Promise<boolean>} Always true, once dismissed.
 */
function showCustomAlert(o = {}) {
  const type = ['info', 'warning', 'error'].includes(o.type) ? o.type : 'info';
  return confirmDialog({ title: o.title || 'Notice', body: o.message, confirmText: o.okText || 'OK',
    alertOnly: true, icon: type, danger: false });
}
