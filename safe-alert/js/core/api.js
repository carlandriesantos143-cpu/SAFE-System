/**
 * @file safe-alert/js/core/api.js
 * @description Page navigation and the HTTP client for the SAFE API.
 * Part of the shared PWA runtime (formerly safe-alert.js). Load order is fixed in every page:
 * config → theme → storage → api → ui → account → push → responses → install-banner → status.
 * Classic scripts (not ES modules): top-level names are shared globals, as inline onclick handlers expect.
 */
// ── Navigation ───────────────────────────────────────────────
/** Page navigation inside the PWA. */
const Nav = {
  pages: {
    home:      'home.html',
    register:  'register.html',
    alert:     'alert.html',
    drill:     'drill.html',
    allclear:  'allclear.html',
    iamsafe:   'iamsafe.html',
    emergency: 'emergency.html',
    // history: retired 2026-10-21 (event logs are admin-dashboard only)
    exit:      'exit.html',
  },

  /**
   * Opens a PWA page by its short name.
   * @param {string} page Key of Nav.pages (unknown keys open Home).
   */
  go(page) {
    window.location.href = this.pages[page] || 'home.html';
  },

  /**
   * Sends the user to the sign-in page when no profile is saved.
   * @returns {boolean} true when a profile exists.
   */
  requireProfile() {
    if (!Profile.exists()) {
      window.location.href = 'register.html';
      return false;
    }
    return true;
  },

  /**
   * Highlights a bottom-navigation item.
   * @param {string} navId Suffix of the element id "nav-<navId>".
   */
  setActive(navId) {
    document.querySelectorAll('.bni').forEach(el => el.classList.remove('on'));
    const el = document.getElementById('nav-' + navId);
    if (el) el.classList.add('on');
  },
};

// ── API ──────────────────────────────────────────────────────
/** Fetch wrapper for SAFE_CONFIG.API. get/post return null on any failure (logged), so callers only test for null. */
const API = {
  /**
   * @param {string} path API path, e.g. "/overview".
   * @returns {Promise<object|null>} Parsed JSON, or null on a network error or non-2xx status.
   */
  async get(path) {
    try {
      const res = await fetch(`${SAFE_CONFIG.API}${path}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    } catch(e) {
      console.warn('[API] GET', path, e.message);
      return null;
    }
  },

  /**
   * @param {string} path API path.
   * @param {object} body JSON body.
   * @returns {Promise<object|null>} Parsed JSON, or null on a network error or non-2xx status.
   */
  async post(path, body) {
    try {
      const res = await fetch(`${SAFE_CONFIG.API}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    } catch(e) {
      console.warn('[API] POST', path, e.message);
      return null;
    }
  },
};

// API.send: like post/get but never hides WHY a call failed.
// → { ok, status, data } ; status 0 = no connection (server unreachable)
/**
 * Like get/post but keeps the reason a call failed.
 * @param {string} method HTTP method.
 * @param {string} path   API path.
 * @param {object} [body] JSON body.
 * @returns {Promise<{ok: boolean, status: number, data: object}>} status 0 = no connection; ok is false when data.success === false.
 */
API.send = async function (method, path, body) {
  try {
    const res = await fetch(`${SAFE_CONFIG.API}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null; try { data = await res.json(); } catch (e) {}
    return { ok: res.ok && !!(data && data.success !== false), status: res.status, data: data || {} };
  } catch (e) {
    console.warn('[API]', method, path, e.message);
    return { ok: false, status: 0, data: {} };
  }
};
