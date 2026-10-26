/**
 * @file safe-alert/js/core/building.js
 * @description Building information shown on occupant pages: name and assembly area set by the Building
 * Safety Officer in Manage → Building Information (public GET /api/manage/building).
 * Part of the shared PWA runtime. Load order in every page:
 * config → theme → storage → building → api → ui → account → push → responses → install-banner → siren → status.
 *
 * First paint stays offline-safe: markup carries the default text, this module replaces it with the last
 * value this phone saw (localStorage `safe_building_info`), then with the server value once it arrives.
 * Bound nodes:  <span data-bind="building-name">…</span>   <span data-bind="assembly">…</span>
 * Values are written with textContent only, never as HTML.
 */
const Building = {
  KEY: 'safe_building_info',
  LEGACY_NAME_KEY: 'safe_building_name',   // written by older register.html builds (name only)
  /** @private In-flight GET, shared by every caller on the page. */
  _inflight: null,

  /**
   * @private
   * @param {*} v
   * @param {number} n Maximum length.
   * @returns {string} Trimmed text, '' for anything that is not a string.
   */
  _text(v, n) { return typeof v === 'string' ? v.trim().slice(0, n) : ''; },

  /** @returns {{name?: string, address?: string, drrmo?: string, assembly?: string}} Last saved building info ({} when none). */
  get() {
    try {
      const v = JSON.parse(localStorage.getItem(this.KEY));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch (e) { return {}; }
  },

  /** @returns {string} Building name: saved value, else the older name-only key, else SAFE_CONFIG.BUILDING. */
  name() {
    let legacy = '';
    try { legacy = localStorage.getItem(this.LEGACY_NAME_KEY) || ''; } catch (e) {}
    return this._text(this.get().name, 80) || this._text(legacy, 80) || SAFE_CONFIG.BUILDING;
  },

  /** @returns {string} Assembly area: saved value, else SAFE_CONFIG.ASSEMBLY_AREA. */
  assembly() { return this._text(this.get().assembly, 160) || SAFE_CONFIG.ASSEMBLY_AREA; },

  /** @returns {string} Safety Office / Security Post location ('' when the admin has not set one). */
  safetyOffice() { return this._text(this.get().drrmo, 160); },

  /**
   * Writes the current values into every bound node.
   * @param {ParentNode} [root=document]
   */
  apply(root = document) {
    const name = this.name(), assembly = this.assembly();
    root.querySelectorAll('[data-bind="building-name"]').forEach(el => { el.textContent = name; });
    root.querySelectorAll('[data-bind="assembly"]').forEach(el => { el.textContent = assembly; });
  },

  /**
   * Fetches GET /api/manage/building, saves it on the phone and updates the bound nodes.
   * Concurrent calls share one request. Offline (or any failure) keeps the saved values.
   * @returns {Promise<object|null>} The server reply, or null when it could not be read.
   */
  refresh() {
    if (this._inflight) return this._inflight;
    if (typeof API === 'undefined') return Promise.resolve(null);
    this._inflight = (async () => {
      const data = await API.get('/manage/building');
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        const keep = {
          name:     this._text(data.name, 80),
          address:  this._text(data.address, 160),
          drrmo:    this._text(data.drrmo, 160),
          assembly: this._text(data.assembly, 160),
        };
        try { localStorage.setItem(this.KEY, JSON.stringify(keep)); } catch (e) {}
        this.apply();
        return data;
      }
      return null;
    })().finally(() => { this._inflight = null; });
    return this._inflight;
  },
};
window.Building = Building;

// Scripts load at the end of <body>, so the markup exists: show the saved values now,
// then ask the server once the rest of the runtime (API) is defined.
Building.apply();
document.addEventListener('DOMContentLoaded', () => { Building.refresh(); });
