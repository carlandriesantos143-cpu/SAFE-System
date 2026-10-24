/**
 * @file safe-alert/js/core/theme.js
 * @description Light / dark theme: saved choice, header toggle button and browser chrome color.
 * Part of the shared PWA runtime (formerly safe-alert.js). Load order is fixed in every page:
 * config → theme → storage → api → ui → account → push → responses → install-banner → status.
 * Classic scripts (not ES modules): top-level names are shared globals, as inline onclick handlers expect.
 * Runs at load: applies the saved theme and adds the toggle once the DOM is ready.
 */
// ── Theme (dark / light) ─────────────────────────────────────
/** Theme controller. The choice is kept in localStorage (key safe_theme). */
const Theme = {
  KEY: 'safe_theme',
  ICON: {
    // sun (shown in dark mode → tap to go light) / moon (shown in light mode)
    dark:  '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    light: '<svg viewBox="0 0 24 24"><path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.6 6.6 0 0 0 9.8 9.8Z"/></svg>',
  },
  /** @returns {"light"|"dark"} Saved theme, "light" when none or storage is blocked. */
  get()  { try { return localStorage.getItem(this.KEY) || 'light'; } catch { return 'light'; } },
  /**
   * Applies a theme to <html data-theme> and recolors the neutral browser bar (never the red/amber/green alarm bars).
   * @param {"light"|"dark"} [t] Theme to apply; defaults to the saved one.
   */
  apply(t) {
    const theme = t || this.get();
    document.documentElement.setAttribute('data-theme', theme);
    try {
      const meta = document.querySelector('meta[name="theme-color"]');
      // only recolor the neutral (navy) chrome bars, never the red/amber/green alarm bars
      if (meta && (meta.content === '#1A1D3B' || meta.content === '#0d1220' || meta.content === '#eef1f7' || meta.content === '#FFFFFF' || meta.content === '#111827'))
        meta.content = theme === 'light' ? '#FFFFFF' : '#111827';
    } catch(e) {}
    this._syncButtons(theme);
  },
  /** Switches between light and dark and saves the choice. */
  toggle() {
    const next = this.get() === 'light' ? 'dark' : 'light';
    try { localStorage.setItem(this.KEY, next); } catch(e) {}
    this.apply(next);
  },
  /**
   * Updates every .theme-toggle icon and its accessible label.
   * @param {"light"|"dark"} theme
   */
  _syncButtons(theme) {
    document.querySelectorAll('.theme-toggle').forEach(b => {
      b.innerHTML = this.ICON[theme] || this.ICON.dark;
      b.setAttribute('aria-label', theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode');
    });
  },
  /** Adds the theme toggle (and the account avatar) to the page header. Skipped on full-screen alarm pages and the splash. */
  injectToggle() {
    // skip full-screen safety overlays + splash
    const p = location.pathname;
    if (/alert\.html|drill\.html|allclear\.html|index\.html$|safe-alert\/$/.test(p)) return;
    if (document.querySelector('.theme-toggle')) return;
    const btn = document.createElement('button');
    btn.className = 'theme-toggle';
    btn.type = 'button';
    btn.onclick = () => this.toggle();
    // Home has a fixed right-side slot (#hdr-actions); sub-pages get a top-right cluster.
    let wrap = document.getElementById('hdr-actions');
    if (!wrap) {
      const hdr = document.querySelector('.page-header');
      if (!hdr) return;
      wrap = document.createElement('div');
      wrap.className = 'hdr-actions abs';
      hdr.appendChild(wrap);
    }
    wrap.appendChild(btn);
    this._syncButtons(this.get());
    if (typeof Avatar !== 'undefined') Avatar.inject(wrap);
  },
};
Theme.apply();
if (document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', () => Theme.injectToggle());
else
  Theme.injectToggle();
