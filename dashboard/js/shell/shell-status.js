/**
 * @file dashboard/js/shell/shell-status.js
 * @description Mobile drawer, the shared All-Clear sequence (window.safeAllClear) and the status header feed on secondary pages.
 * Part of the dashboard shell (formerly safe-shell.js), loaded with `defer` on every dashboard page in this order:
 * shell-core → shell-profile → shell-status → shell-help-alerts → shell-init.
 * Shared private helpers travel in window.__safeShell (internal; pages use window.safeModal, safeOpenProfile,
 * safeAllClear, safeGoToTriage and safeShellLogout as before).
 */
(function () {
  'use strict';
  var S = window.__safeShell;
  var $ = S.$, API = S.API, ss = S.ss;
  /** Wires the mobile sidebar toggle and its backdrop. */
  function initDrawer() {
    var t = $('sb-toggle'), scrim = $('sb-scrim');
    if (!t) return;
    /**
     * @param {boolean} open
     */
    function setDrawer(open) {
      document.body.classList.toggle('sb-open', open);
      t.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    t.addEventListener('click', function () { setDrawer(!document.body.classList.contains('sb-open')); });
    if (scrim) scrim.addEventListener('click', function () { setDrawer(false); });
  }

  /* ── Shared All-Clear (Overview + Manage use the same sequence) ──
     1. Read the current mode (or use the one the caller already knows).
     2. If a drill is running, stop it first (POST /api/cmd/drill {active:false}); abort if that fails,
        so phones never get "All Clear" while the sensor is still in DRILL.
     3. POST /api/pwa/allclear (notifies every phone and clears the roll call).
     Resolves to { success, message? } like the existing endpoints. */
  /**
   * POSTs JSON with the session token.
   * @param {string} path API path.
   * @param {object} [body]
   * @returns {Promise<object>} Reply; non-2xx replies without "success" become { success: false, message }.
   */
  function postJSON(path, body) {
    return fetch(API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-safe-token': ss('safe_token') || '' },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok && d.success === undefined) d = { success: false, message: d.error || ('HTTP ' + r.status) };
        return d;
      });
    });
  }
  /**
   * Current system mode from GET /api/overview.
   * @returns {Promise<string>} Upper-case mode, or "" when unknown.
   */
  function readMode() {
    return fetch(API + '/overview', { headers: { 'x-safe-token': ss('safe_token') || '' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (ov) { return String((ov && ov.sensor && ov.sensor.mode) || '').toUpperCase(); })
      .catch(function () { return ''; });
  }
  /**
   * All-Clear: stops an active drill first (aborts if that fails), then POST /api/pwa/allclear.
   * @param {string} [knownMode] Mode the caller already knows (skips one request).
   * @returns {Promise<object>} { success, message? }
   */
  window.safeAllClear = function (knownMode) {
    var modeP = knownMode != null ? Promise.resolve(String(knownMode).toUpperCase()) : readMode();
    return modeP.then(function (mode) {
      if (mode !== 'DRILL') return null;
      return postJSON('/cmd/drill', { active: false });
    }).then(function (stop) {
      if (stop && !stop.success) return stop;
      return postJSON('/pwa/allclear', {});
    });
  };

  /* ── Incident gate (All-Clear) ──
     Single source for "may the All-Clear be announced now?" on every dashboard page.
     Reads GET /api/pwa/status → incident (public, PII-free, no contract change). The server keeps that
     window open while the node is in EARTHQUAKE / DRILL AND afterwards (node back in MONITORING or
     offline) until an officer announces All Clear (server/mqtt-client.js, pwa-self.routes.js).
     Gating on the live mode alone would lock officers out of the All-Clear seconds after the shaking stops.
     State: { known, reachable, open, liveMode }. Unknown or unreachable → callers keep All-Clear disabled.
     Pages listen for the 'safe:incident' event or read window.safeIncident. */
  var incident = { known: false, reachable: false, open: false, liveMode: null };
  window.safeIncident = incident;
  /** Publishes the incident state to listeners. */
  function publishIncident() {
    try { document.dispatchEvent(new CustomEvent('safe:incident', { detail: incident })); } catch (e) {}
  }
  /**
   * Re-reads the incident window now (also exposed as window.safeIncidentRefresh, e.g. right after an All-Clear).
   * @returns {Promise<object>} The updated state.
   */
  function refreshIncident() {
    return fetch(API + '/pwa/status', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (st) {
        var inc = (st && st.incident) || {};
        incident.known = true; incident.reachable = true;
        incident.open = !!inc.open;
        incident.liveMode = inc.live_mode ? String(inc.live_mode).toUpperCase() : null;
      })
      .catch(function () { incident.known = true; incident.reachable = false; incident.open = false; incident.liveMode = null; })
      .then(function () { publishIncident(); return incident; });
  }
  window.safeIncidentRefresh = refreshIncident;
  /**
   * True only when an EARTHQUAKE / DRILL incident is open and the server answered.
   * @returns {boolean}
   */
  window.safeAllClearAllowed = function () { return incident.known && incident.reachable && incident.open; };
  /** Starts the 5 s incident poll (same cadence as the status header). */
  function initIncident() {
    refreshIncident();
    setInterval(refreshIncident, 5000);
  }

  /* ── Status header feed (secondary pages) ── */
  /** Status header on secondary pages: Manila clock, system state pill (5 s) and node ID for Super Admin (30 s). */
  function initStatus() {
    var clock = $('shell-clock');
    if (!clock) return;                                   // Overview has its own feed
    var fmt;
    try {
      fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
    } catch (e) { fmt = null; }
    /** Updates the header clock. */
    function tick() { clock.textContent = fmt ? fmt.format(new Date()) : new Date().toLocaleTimeString(); }
    tick(); setInterval(tick, 1000);

    var pill = $('shell-pill'), txt = $('shell-pill-txt'), dot = $('shell-dot'), node = $('shell-node');
    /** @returns {object} Headers with the session token. */
    function hdrs() { return { 'x-safe-token': ss('safe_token') || '' }; }
    /**
     * @param {string} cls    Pill modifier class.
     * @param {string} label  Pill text.
     * @param {string} dotCls Dot modifier class.
     */
    function setState(cls, label, dotCls) {
      pill.className = 'live-pill' + (cls ? ' ' + cls : '');
      txt.textContent = label;
      dot.className = 'ah-dot' + (dotCls ? ' ' + dotCls : '');
    }
    /** Reads GET /api/overview and shows the state. */
    function poll() {
      fetch(API + '/overview', { headers: hdrs() })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (ov) {
          var s = (ov && ov.sensor) || {};
          if (!s.online) return setState('off', 'Sensor offline', '');
          var m = String(s.mode || '').toUpperCase();
          if (m === 'EARTHQUAKE') return setState('is-alarm', 'Earthquake alarm active', 'crit');
          if (m === 'DRILL') return setState('is-drill', 'Drill in progress', 'warn');
          if (m === 'CALIBRATING') return setState('is-cal', 'Calibrating sensor', 'ok');
          setState('', 'System normal \u00b7 Monitoring', 'ok');
        })
        .catch(function () { setState('off', 'Server unreachable', ''); });
    }
    /** Shows the node ID (Super Admin only; GET /api/diagnostics). */
    function pollNode() {
      if (!node || !window.SAFE_IS_SA) return;            // node ID is Super Admin detail; BSO never requests diagnostics here
      fetch(API + '/diagnostics', { headers: hdrs() })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) { if (d && d.node_id) node.textContent = d.node_id; })
        .catch(function () {});
    }
    poll(); pollNode();
    setInterval(poll, 5000);
    setInterval(pollNode, 30000);
  }
  S.initDrawer = initDrawer;
  S.initStatus = initStatus;
  S.initIncident = initIncident;
})();
