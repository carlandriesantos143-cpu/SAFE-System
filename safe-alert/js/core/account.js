/**
 * @file safe-alert/js/core/account.js
 * @description Header avatar with the account menu (Edit Profile, Log out) and the sign-out flow.
 * Part of the shared PWA runtime (formerly safe-alert.js). Load order is fixed in every page:
 * config → theme → storage → api → ui → account → push → responses → install-banner → status.
 * Classic scripts (not ES modules): top-level names are shared globals, as inline onclick handlers expect.
 */
/** Sign-in method labels shown on Home, the avatar menu and Edit Profile. */
const AUTH_LABEL = { google: 'OLFU Verified Account', code: 'Visitor Access Code', legacy: 'Unverified (older registration)' };

/**
 * Sign-in method badge for Home and the avatar menu. An OLFU Google account gets the institutional badge
 * (16px OLFU seal + label); access-code and older registrations keep the neutral chip.
 * @param {string} [method] Profile auth_method (google, code, legacy).
 * @returns {string} Badge HTML (fixed strings only, no user data).
 */
function authBadge(method) {
  if (method === 'google')
    return '<span class="inst-badge"><img src="assets/images/olfu-logo.png" alt="" width="16" height="16" decoding="async"/>' + AUTH_LABEL.google + '</span>';
  return '<span class="am-chip">' + (AUTH_LABEL[method] || AUTH_LABEL.legacy) + '</span>';
}

// ── Avatar + account menu (header) ───────────────────────────
/** Account avatar button + menu in the page header. */
const Avatar = {
  /** localStorage key for the Google profile photo URL (set at Google sign-in; never sent to the server). */
  PHOTO_KEY: 'safe_google_picture',
  /**
   * Google profile photo URL for this phone, or null (visitors, older registrations, or nothing saved).
   * Only https URLs on googleusercontent.com are accepted.
   * @param {object} p Saved profile.
   * @returns {string|null}
   */
  photoUrl(p) {
    if (!p || p.auth_method !== 'google') return null;
    try {
      const u = new URL(localStorage.getItem(this.PHOTO_KEY) || '');
      return u.protocol === 'https:' && /(^|\.)googleusercontent\.com$/.test(u.hostname) ? u.href : null;
    } catch (e) { return null; }
  },
  /**
   * Photo + initials markup for one avatar circle. The initials are the fallback: shown when there is no photo
   * and switched back on by wirePhoto() if the photo fails to load.
   * @param {string} imgId @param {string} fbId @param {string} initials Escaped initials. @param {boolean} hasPhoto
   * @returns {string}
   */
  face(imgId, fbId, initials, hasPhoto) {
    return (hasPhoto ? `<img class="avatar-img" id="${imgId}" alt="" referrerpolicy="no-referrer" decoding="async"/>` : '')
      + `<span class="avatar-initials" id="${fbId}"${hasPhoto ? ' hidden' : ''}>${initials}</span>`;
  },
  /**
   * Sets the photo src (as a property, never in HTML) and falls back to the initials on error.
   * @param {string} imgId @param {string} fbId @param {string} url
   */
  wirePhoto(imgId, fbId, url) {
    const img = document.getElementById(imgId), fb = document.getElementById(fbId);
    if (!img || !fb) return;
    img.addEventListener('error', () => { img.hidden = true; fb.hidden = false; }, { once: true });
    img.src = url;
  },
  SKIP: /register\.html$|alert\.html|drill\.html|allclear\.html|index\.html$|safe-alert\/$/,
  /**
   * Up to two initials; a numeric last word (e.g. "Visitor 12") shows its last two digits.
   * @param {string} name
   * @returns {string}
   */
  initials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    const last = parts.length > 1 ? parts[parts.length - 1] : '';
    return ((parts[0][0] || '') + (/^\d+$/.test(last) ? last.slice(-2) : (last[0] || ''))).toUpperCase();
  },
  /**
   * Adds the avatar and its keyboard-accessible menu to the header (only when a profile exists and not on alarm pages).
   * @param {HTMLElement} wrap Header actions container.
   */
  inject(wrap) {
    const p = Profile.get();
    if (!p || this.SKIP.test(location.pathname) || document.getElementById('avatar-btn')) return;
    const esc = v => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const photo = this.photoUrl(p), ini = esc(this.initials(p.name));
    const box = document.createElement('div');
    box.className = 'avatar-wrap';
    box.innerHTML = `
      <button type="button" class="avatar-btn" id="avatar-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="avatar-menu"
        aria-label="Account menu for ${esc(p.name)}">${this.face('headerUserAvatar', 'headerInitialsFallback', ini, !!photo)}</button>
      <div class="avatar-menu" id="avatar-menu" role="menu" hidden>
        <div class="am-head">
          <div class="am-head-row">
            <div class="am-avatar" aria-hidden="true">${this.face('menuUserAvatar', 'menuInitialsFallback', ini, !!photo)}</div>
            <div class="am-who">
              <div class="am-name">${esc(p.name)}</div>
              <div class="am-sub">${esc(p.student_id)}</div>
            </div>
          </div>
          <div class="am-badge">${authBadge(p.auth_method)}</div>
        </div>
        <button type="button" class="am-item" role="menuitem" data-act="edit">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>Edit Profile</button>
        <button type="button" class="am-item danger" role="menuitem" data-act="logout">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>Log out</button>
      </div>`;
    wrap.appendChild(box);
    if (photo) {
      this.wirePhoto('headerUserAvatar', 'headerInitialsFallback', photo);
      this.wirePhoto('menuUserAvatar', 'menuInitialsFallback', photo);
    }
    const btn = box.querySelector('#avatar-btn'), menu = box.querySelector('#avatar-menu');
    const items = () => [...menu.querySelectorAll('.am-item')];
    const open = v => {
      menu.hidden = !v; btn.setAttribute('aria-expanded', String(v));
      if (v) items()[0].focus();
    };
    btn.addEventListener('click', e => { e.stopPropagation(); open(menu.hidden); });
    document.addEventListener('click', e => { if (!box.contains(e.target)) open(false); });
    menu.addEventListener('keydown', e => {
      const list = items(), i = list.indexOf(document.activeElement);
      if (e.key === 'Escape') { open(false); btn.focus(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length].focus(); }
      else if (e.key === 'ArrowUp')   { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
    });
    menu.addEventListener('click', e => {
      const act = e.target.closest('.am-item')?.dataset.act;
      if (act === 'edit') { open(false); sessionStorage.setItem('safe_edit', '1'); Nav.go('register'); }
      if (act === 'logout') { open(false); signOut(); }
    });
  },
};

// Log out = unbind THIS phone on the server (POST /pwa/auth/logout), then forget it locally.
// The profile stays on the server; full erasure lives in Edit Profile → Account & data management.
/**
 * Logs this phone out: confirms, unbinds the device on the server (POST /api/pwa/auth/logout), forgets it locally
 * and opens the sign-in page. The server profile is kept; erasure is a separate action in Edit Profile.
 * @returns {Promise<void>}
 */
async function signOut() {
  const p = (typeof Profile !== 'undefined' && Profile.get()) || {};
  const ok = await confirmDialog({
    title: 'Log out of SAFE Alert?',
    body: 'This phone will not count in the emergency headcount until you sign in again.',
    note: p.auth_method === 'code'
      ? 'Your access code is single-use and will not work again. To sign in later, ask the Building Safety Officer for a new code.'
      : '',
    confirmText: 'Log Out', cancelText: 'Stay Signed In', danger: true,
  });
  if (!ok) return;
  // Server: unbind this phone AND its push token (no more emergency pushes after logout).
  const r = await API.send('POST', '/pwa/auth/logout', { device_token: DeviceToken.get(), fcm_token: FCMStore.get() || undefined });
  RegistrationGuard.stop();
  await dropPushToken();   // browser side: delete the FCM token / push subscription (bounded, works offline)
  clearLocalIdentity();
  window.location.href = 'register.html?loggedout=' + (r.ok ? '1' : 'offline');
}
