/**
 * @file safe-alert/js/core/status.js
 * @description Live system status polling (switches to the alarm / drill screen when the mode changes) and the registration guard.
 * Part of the shared PWA runtime (formerly safe-alert.js). Load order is fixed in every page:
 * config → theme → storage → api → ui → account → push → responses → install-banner → siren → status.
 * Classic scripts (not ES modules): top-level names are shared globals, as inline onclick handlers expect.
 * Loaded last. Runs at load: starts the registration guard on every page except register.html.
 */
// ── System status polling ────────────────────────────────────
/** Polls GET /api/overview every SAFE_CONFIG.POLL_MS and opens the alarm / drill / home screen when the mode changes. */
const StatusPoller = {
  _timer:    null,
_lastMode: sessionStorage.getItem('safe_last_mode') || null,

  /**
   * Polls now and then on an interval.
   * @param {function(object): void} onUpdate Called with each /api/overview reply.
   */
  start(onUpdate) {
    this.poll(onUpdate);
    this._timer = setInterval(() => this.poll(onUpdate), SAFE_CONFIG.POLL_MS);
  },

  /** Stops polling. */
  stop() {
    if (this._timer) clearInterval(this._timer);
  },

  connected: null,
  /**
   * Records whether the server is reachable and fires a "safe-conn" window event when it changes.
   * @param {boolean} ok
   */
  _setConn(ok) {
    if (this.connected === ok) return;
    this.connected = ok;
    // pages listen for this to tell "phone has no connection" apart from "sensor offline"
    try { window.dispatchEvent(new CustomEvent('safe-conn', { detail: { ok } })); } catch (e) {}
  },
  /**
   * One poll. A mode from a node that stopped reporting is ignored (never treated as live).
   * @param {function(object): void} onUpdate
   * @returns {Promise<void>}
   */
  async poll(onUpdate) {
    const data = await API.get('/overview');
    if (!data) { this._setConn(false); return; }
    this._setConn(true);
    // A mode from a node that stopped reporting is history, not live state.
    // Without this, a stale EARTHQUAKE row keeps bouncing occupants to the alert screen.
    if (data.sensor && !data.sensor.online) data.sensor.mode = null;
    onUpdate(data);
    // Sticky emergency strip + siren continuity on Home / Exit Map / Check-in / Contacts (js/core/siren.js)
    if (typeof EmergencyStrip !== 'undefined') EmergencyStrip.update(data);
    this._checkModeChange(data.sensor?.mode);
  },

  /**
   * Navigates when the system mode changes: EARTHQUAKE → alert, DRILL → drill, back to MONITORING → home.
   * @param {string|null} mode
   */
  _checkModeChange(mode) {
    if (!mode || mode === this._lastMode) return;
    const prev = this._lastMode;
    this._lastMode = mode;
    sessionStorage.setItem('safe_last_mode', mode);
    if (!prev) {
      if (mode === 'EARTHQUAKE' && !window.location.href.includes('alert.html')) Nav.go('alert');
      else if (mode === 'DRILL' && !window.location.href.includes('drill.html')) Nav.go('drill');
      return;
    }

    const href        = window.location.href;
    const onAlert     = href.includes('alert.html');
    const onDrill     = href.includes('drill.html');
    const onAlertDrill = onAlert || onDrill;

    if (mode === 'EARTHQUAKE' && !onAlert) {
      Nav.go('alert');
    } else if (mode === 'DRILL' && !onDrill) {
      Nav.go('drill');
    } else if (mode === 'MONITORING' && onAlertDrill) {
      stopContinuousVibrate();
      setTimeout(() => Nav.go('home'), 1500);
    }
  },
};

// ── Registration guard (detect admin removal → force re-register) ──
/** Detects that an administrator removed this phone and sends it back to sign-in (checks every 20 s). */
const RegistrationGuard = {
  _timer: null,
  INTERVAL: 20000,
  /**
   * Asks GET /api/pwa/status whether this device is still registered. Offline (null) is ignored.
   * @returns {Promise<void>}
   */
  async check() {
    if (!Profile.exists()) return;                             // nothing registered locally
    if (localStorage.getItem('safe_pending_register')) return; // offline reg not synced yet
    const tok = localStorage.getItem(DeviceToken.KEY);
    if (!tok) return;
    const res = await API.get('/pwa/status?token=' + encodeURIComponent(tok));
    // Only act on an explicit "not registered" from the server (null = offline → ignore).
    if (res && res.registered === false) this.handleRemoved(res.reason);
  },
  /** Reasons the server reports for a token that stopped working (GET /api/pwa/status → reason). */
  REASONS: ['session_replaced', 'removed_by_admin', 'reset_by_admin', 'session_expired'],
  /**
   * Forgets the identity on this phone and opens register.html?removed=<reason>, which shows a factual notice.
   * The server has already dropped this phone's push token; the browser subscription is dropped here too.
   * @param {string} [reason] From the server. Anything unknown is treated as an expired session, never as an admin removal.
   */
  handleRemoved(reason) {
    this.stop();
    const r = this.REASONS.includes(reason) ? reason : 'session_expired';
    try { if (typeof Siren !== 'undefined') Siren.clearIncident(); } catch (e) {}
    const go = () => {
      clearLocalIdentity();
      if (!/register\.html$/.test(location.pathname)) window.location.href = 'register.html?removed=' + r;
    };
    (typeof dropPushToken === 'function' ? dropPushToken() : Promise.resolve()).then(go, go);
  },
  /** Checks now and every INTERVAL ms. */
  start() {
    this.check();
    this._timer = setInterval(() => this.check(), this.INTERVAL);
  },
  /** Stops checking. */
  stop() { if (this._timer) { clearInterval(this._timer); this._timer = null; } },
};

// Run the removal guard on any PWA page except the register form itself.
if (typeof location !== 'undefined' && !/register\.html$/.test(location.pathname)) {
  try { RegistrationGuard.start(); } catch (e) {}
}
