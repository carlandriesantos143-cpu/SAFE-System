// ══════════════════════════════════════════
//   SAFE Alert PWA — Shared JS
//   safe-alert.js
// ══════════════════════════════════════════

// Icon library comes from a CDN — if it failed to load (offline, first visit), keep every
// lucide.createIcons() call harmless so buttons never get stuck mid-handler.
if (typeof window !== 'undefined' && !window.lucide) window.lucide = { createIcons() {} };

// ── Config ──────────────────────────────────────────────────
const SAFE_CONFIG = {
API: window.location.hostname === 'localhost'
  ? 'http://localhost:8080/api'
  : `https://${window.location.hostname}/api`,

  BUILDING: 'Saint Benedict Hall',
  NODE_ID:  'SAFE_NODE_01',
  POLL_MS:  3000,   // 3 s: ~3x less load on the VM with many phones; FCM push still alerts instantly

  FIREBASE: {
    apiKey:            'AIzaSyDNOkh06HtB7L5ZiOHI-MRZ8bbPdQB0e1g',
    projectId:         'safe-system-34ac9',
    messagingSenderId: '996797332649',
    appId:             '1:996797332649:web:ce3445e2c647deebb7fdb8',
  },
  VAPID_KEY: 'BGENyz7ogHz6-oTc_T8yD6TyoQ48CjYnS9eUXdZ9ynWdMeekXFPbTviLG4OyFDSuwh6K_yH7Qg5mDDTxDegzDUg',
};

// ── Theme (dark / light) ─────────────────────────────────────
const Theme = {
  KEY: 'safe_theme',
  ICON: {
    // sun (shown in dark mode → tap to go light) / moon (shown in light mode)
    dark:  '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    light: '<svg viewBox="0 0 24 24"><path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.6 6.6 0 0 0 9.8 9.8Z"/></svg>',
  },
  get()  { try { return localStorage.getItem(this.KEY) || 'light'; } catch { return 'light'; } },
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
  toggle() {
    const next = this.get() === 'light' ? 'dark' : 'light';
    try { localStorage.setItem(this.KEY, next); } catch(e) {}
    this.apply(next);
  },
  _syncButtons(theme) {
    document.querySelectorAll('.theme-toggle').forEach(b => {
      b.innerHTML = this.ICON[theme] || this.ICON.dark;
      b.setAttribute('aria-label', theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode');
    });
  },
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

// ── Continuous vibrate ───────────────────────────────────────
let _vibrateInterval = null;

function startContinuousVibrate(pattern) {
  stopContinuousVibrate();
  if (!('vibrate' in navigator)) return;
  navigator.vibrate(pattern);
  const total = pattern.reduce((a, b) => a + b, 0);
  _vibrateInterval = setInterval(() => {
    navigator.vibrate(pattern);
  }, total + 200);
}

function stopContinuousVibrate() {
  if (_vibrateInterval) {
    clearInterval(_vibrateInterval);
    _vibrateInterval = null;
  }
  if ('vibrate' in navigator) navigator.vibrate(0);
}

// ── Profile (localStorage) ───────────────────────────────────
const Profile = {
  KEY: 'safe_profile',
  get() {
    try { return JSON.parse(localStorage.getItem(this.KEY)) || null; }
    catch { return null; }
  },
  set(data) { localStorage.setItem(this.KEY, JSON.stringify(data)); },
  exists()  { return !!this.get(); },
  clear()   { localStorage.removeItem(this.KEY); },
};

// ── FCM Token (localStorage) ─────────────────────────────────
const FCMStore = {
  KEY: 'safe_fcm_token',
  get()    { return localStorage.getItem(this.KEY) || null; },
  set(tok) { localStorage.setItem(this.KEY, tok); },
};

// ── Device token (occupant auth for /pwa/safe|help) ──────────
// Issued by the server when the phone enrolls (Google SSO or access code: /pwa/auth/*),
// and sent on every safe/help so the server rejects unregistered spoofers.
const DeviceToken = {
  KEY: 'safe_device_token',
  get() {
    let t = localStorage.getItem(this.KEY);
    if (!t) {
      t = (self.crypto && crypto.randomUUID)
        ? crypto.randomUUID().replace(/-/g, '')
        : (Math.random().toString(16).slice(2) + Date.now().toString(16));
      localStorage.setItem(this.KEY, t);
    }
    return t;
  },
  set(tok) { if (tok) localStorage.setItem(this.KEY, tok); },
};

// ── Navigation ───────────────────────────────────────────────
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

  go(page) {
    window.location.href = this.pages[page] || 'home.html';
  },

  requireProfile() {
    if (!Profile.exists()) {
      window.location.href = 'register.html';
      return false;
    }
    return true;
  },

  setActive(navId) {
    document.querySelectorAll('.bni').forEach(el => el.classList.remove('on'));
    const el = document.getElementById('nav-' + navId);
    if (el) el.classList.add('on');
  },
};

// ── API ──────────────────────────────────────────────────────
const API = {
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

// ── Local identity (this phone) ──────────────────────────────
// One place that forgets who this phone belongs to (logout, self-erasure, admin removal).
function clearLocalIdentity() {
  try {
    Profile.clear();
    localStorage.removeItem(DeviceToken.KEY);
    localStorage.removeItem('safe_confirmed_event');
    localStorage.removeItem('safe_pending_register');
    localStorage.removeItem('safe_pending_status');
    localStorage.removeItem('safe_fcm_token');   // re-sent by initFCM after the next sign-in
    sessionStorage.clear();
  } catch (e) {}
}
// Full local wipe for self-erasure: every SAFE key on this phone except display preferences
// (theme, dismissed install banner), plus the whole session store.
function eraseLocalEverything() {
  const KEEP = ['safe_theme', 'safeInstallDismissed'];
  try {
    Object.keys(localStorage).filter(k => !KEEP.includes(k)).forEach(k => localStorage.removeItem(k));
    sessionStorage.clear();
  } catch (e) {}
}
// Stop this browser's push subscription (the server also drops the FCM token on erasure)
async function unsubscribePush() {
  try {
    if (!('serviceWorker' in navigator)) return;
    const reg = await Promise.race([navigator.serviceWorker.getRegistration('/'), new Promise(r => setTimeout(r, 1500))]);
    const sub = reg && reg.pushManager && await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
  } catch (e) {}
}
// Fields the occupant may edit (POST /pwa/register is edit-only; name + ID are server-owned)
function editablePayload(p) {
  const out = { role: p.role, department: p.department, floor: p.floor, device_token: DeviceToken.get() };
  if (p.auth_method !== 'code' && p.contact_number) out.contact_number = p.contact_number;
  return out;
}
const AUTH_LABEL = { google: 'Verified · OLFU Google', code: 'Visitor Access Code', legacy: 'Unverified (older registration)' };

// ── Avatar + account menu (header) ───────────────────────────
const Avatar = {
  SKIP: /register\.html$|alert\.html|drill\.html|allclear\.html|index\.html$|safe-alert\/$/,
  initials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    const last = parts.length > 1 ? parts[parts.length - 1] : '';
    return ((parts[0][0] || '') + (/^\d+$/.test(last) ? last.slice(-2) : (last[0] || ''))).toUpperCase();
  },
  inject(wrap) {
    const p = Profile.get();
    if (!p || this.SKIP.test(location.pathname) || document.getElementById('avatar-btn')) return;
    const esc = v => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const box = document.createElement('div');
    box.className = 'avatar-wrap';
    box.innerHTML = `
      <button type="button" class="avatar-btn" id="avatar-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="avatar-menu"
        aria-label="Account menu for ${esc(p.name)}">${esc(this.initials(p.name))}</button>
      <div class="avatar-menu" id="avatar-menu" role="menu" hidden>
        <div class="am-head">
          <div class="am-name">${esc(p.name)}</div>
          <div class="am-sub">${esc(p.student_id)}</div>
          <div class="am-chip ${p.auth_method === 'google' ? 'ok' : ''}">${esc(AUTH_LABEL[p.auth_method] || AUTH_LABEL.legacy)}</div>
        </div>
        <button type="button" class="am-item" role="menuitem" data-act="edit">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>Edit Profile</button>
        <button type="button" class="am-item danger" role="menuitem" data-act="logout">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>Log out</button>
      </div>`;
    wrap.appendChild(box);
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
async function signOut() {
  const p = (typeof Profile !== 'undefined' && Profile.get()) || {};
  const codeNote = p.auth_method === 'code'
    ? '\n\nYour access code is single-use and will not work again. To sign in later, ask the Building Safety Officer for a new code.'
    : '';
  if (!confirm('Log out of SAFE Alert on this phone?\n\nThis phone will not count in the emergency headcount until you sign in again.' + codeNote)) return;
  const r = await API.send('POST', '/pwa/auth/logout', { device_token: DeviceToken.get() });
  RegistrationGuard.stop();
  clearLocalIdentity();
  window.location.href = 'register.html?loggedout=' + (r.ok ? '1' : 'offline');
}

// ── System status polling ────────────────────────────────────
const StatusPoller = {
  _timer:    null,
_lastMode: sessionStorage.getItem('safe_last_mode') || null,

  start(onUpdate) {
    this.poll(onUpdate);
    this._timer = setInterval(() => this.poll(onUpdate), SAFE_CONFIG.POLL_MS);
  },

  stop() {
    if (this._timer) clearInterval(this._timer);
  },

  connected: null,
  _setConn(ok) {
    if (this.connected === ok) return;
    this.connected = ok;
    // pages listen for this to tell "phone has no connection" apart from "sensor offline"
    try { window.dispatchEvent(new CustomEvent('safe-conn', { detail: { ok } })); } catch (e) {}
  },
  async poll(onUpdate) {
    const data = await API.get('/overview');
    if (!data) { this._setConn(false); return; }
    this._setConn(true);
    // A mode from a node that stopped reporting is history, not live state.
    // Without this, a stale EARTHQUAKE row keeps bouncing occupants to the alert screen.
    if (data.sensor && !data.sensor.online) data.sensor.mode = null;
    onUpdate(data);
    this._checkModeChange(data.sensor?.mode);
  },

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
const RegistrationGuard = {
  _timer: null,
  INTERVAL: 20000,
  async check() {
    if (!Profile.exists()) return;                             // nothing registered locally
    if (localStorage.getItem('safe_pending_register')) return; // offline reg not synced yet
    const tok = localStorage.getItem(DeviceToken.KEY);
    if (!tok) return;
    const res = await API.get('/pwa/status?token=' + encodeURIComponent(tok));
    // Only act on an explicit "not registered" from the server (null = offline → ignore).
    if (res && res.registered === false) this.handleRemoved();
  },
  handleRemoved() {
    this.stop();
    clearLocalIdentity();
    if (!/register\.html$/.test(location.pathname)) {
      window.location.href = 'register.html?removed=1';
    }
  },
  start() {
    this.check();
    this._timer = setInterval(() => this.check(), this.INTERVAL);
  },
  stop() { if (this._timer) { clearInterval(this._timer); this._timer = null; } },
};

// ── Shake level label (sensor-relative) ──────────────────────
// A single building sensor cannot report PHIVOLCS Intensity (PEIS), so this is how hard THIS sensor shook
// (peak per-axis deviation from its calibrated baseline, m/s²). Plain-language 4-tier scale, identical to
// the admin dashboard (dashboard/safe-levels.js) — change both together:
//   Minor < 0.90 · Moderate 0.90–2.50 (starts at the official 0.90 m/s² trigger threshold)
//   · Strong 2.51–4.50 · Severe ≥ 4.51
// Name kept for compatibility. `cls` is the badge style (safe-alert.css .shk-*); the second class keeps
// the older badge colours working anywhere a page still styles .badge-*.
const SHAKE_CUTS = { moderate: 0.90, strong: 2.50, severe: 4.50 };
function intensityLabel(peak) {
  const p = Math.abs(parseFloat(peak) || 0);
  if (p <  SHAKE_CUTS.moderate) return { key: 'minor',    label: 'Minor Shake',    short: 'Minor',    cls: 'shk-minor badge-slate'     };
  if (p <= SHAKE_CUTS.strong)   return { key: 'moderate', label: 'Moderate Shake', short: 'Moderate', cls: 'shk-moderate badge-yellow' };
  if (p <= SHAKE_CUTS.severe)   return { key: 'strong',   label: 'Strong Shake',   short: 'Strong',   cls: 'shk-strong badge-orange'   };
  return                               { key: 'severe',   label: 'Severe Shake',   short: 'Severe',   cls: 'shk-severe badge-red'      };
}

// ── Time formatting ──────────────────────────────────────────
function timeAgo(ts) {
  if (!ts) return '—';
  const diff = Math.floor((Date.now() - new Date(ts.replace(' ', 'T')).getTime()) / 1000);
  if (diff < 60)   return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff/60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff/3600)}h ago`;
  const d = Math.floor(diff/86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

function formatTs(ts) {
  if (!ts) return '—';
  return ts.replace('T', ' ').slice(0, 19);
}

// ── Toast ────────────────────────────────────────────────────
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
function vibrate(pattern = [200, 100, 200]) {
  if ('vibrate' in navigator) navigator.vibrate(pattern);
}

// ── FCM Init ─────────────────────────────────────────────────
let _fcmStarted = false;
async function initFCM(opts = {}) {
  if (_fcmStarted) return;
  if (!('serviceWorker' in navigator)) return;
  _fcmStarted = true;
  try {
    await navigator.serviceWorker.register('/firebase-messaging-sw.js', { updateViaCache: 'none' });
    if (!('Notification' in window)) return;
    // Silent mode (non-Home pages): only proceed if permission is already granted — never prompt here.
    if (opts.silent && Notification.permission !== 'granted') return;

    const { initializeApp } = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js');
    const { getMessaging, getToken, onMessage } = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging.js');

    const app = initializeApp(SAFE_CONFIG.FIREBASE);
    const msg = getMessaging(app);

    const perm = Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
    if (perm !== 'granted') return;

    const token = await getToken(msg, { vapidKey: SAFE_CONFIG.VAPID_KEY });
    if (token && token !== FCMStore.get()) {
      FCMStore.set(token);
      await API.post('/fcm/register', { token });
      console.log('[FCM] Token registered');
    }

    onMessage(msg, payload => {
      const mode = payload.data?.mode;
      if (mode === 'ALLCLEAR') {
        stopContinuousVibrate();
        vibrate([100]);
        showToast(payload.data?.title || 'All Clear', 5000);
        Nav.go('allclear');
      } else if (mode === 'DRILL') {
        startContinuousVibrate([100, 50, 100, 50, 100]);
        showToast(payload.data?.title || 'SAFE Drill', 5000);
        Nav.go('drill');
      } else {
        startContinuousVibrate([300, 100, 300, 100, 300]);
        showToast(payload.data?.title || 'SAFE Alert', 5000);
        Nav.go('alert');
      }
    });

  } catch(e) {
    console.warn('[FCM] Init error:', e.message);
  }
}

// ── App-wide init: caching SW on every page + silent push once a profile exists ──
// (Home/register still prompt for permission explicitly via initFCM().)
window.addEventListener('load', () => {
  try {
    if ('serviceWorker' in navigator)
      navigator.serviceWorker.register('/firebase-messaging-sw.js', { updateViaCache: 'none' }).catch(() => {});
    if (typeof Profile !== 'undefined' && Profile.exists()) initFCM({ silent: true });
    // Retry a registration that was saved offline (see register.html)
    if (localStorage.getItem('safe_pending_register') === '1' && typeof Profile !== 'undefined') {
      const p = Profile.get();
      if (p) API.post('/pwa/register', editablePayload(p)).then(r => {
        if (r && r.success) {
          if (r.device_token) DeviceToken.set(r.device_token);
          localStorage.removeItem('safe_pending_register');
          console.log('[SYNC] offline profile registered');
        }
      });
    }
  } catch (e) {}
});

// ── I Am Safe submit ─────────────────────────────────────────
async function submitIAmSafe(isDrill = false) {
  const profile = Profile.get();
  if (!profile) { Nav.go('register'); return; }

  const body = {
    name:       profile.name,
    student_id: profile.student_id,
    role:       profile.role,
    department: profile.department,
    floor:      profile.floor,
    building:   SAFE_CONFIG.BUILDING,
    device_token: DeviceToken.get(),
    is_drill:   isDrill,
    timestamp:  new Date().toISOString(),
  };

  let res = await API.post('/pwa/safe', body);
  if (!res || !res.success) {
    if (localStorage.getItem('safe_pending_register')) {
      // Offline registration not yet synced — sync it, then retry once.
      const reg = await API.post('/pwa/register', editablePayload(profile));
      if (reg && reg.device_token) { DeviceToken.set(reg.device_token); localStorage.removeItem('safe_pending_register'); }
      res = await API.post('/pwa/safe', body);
    } else {
      // Not pending: an admin may have removed this device. Verify before silently re-adding.
      const st = await API.get('/pwa/status?token=' + encodeURIComponent(DeviceToken.get()));
      if (st && st.registered === false) { RegistrationGuard.handleRemoved(); return res; }
    }
  }

  stopContinuousVibrate();
  if (res?.success) {
    clearPending('safe');
    vibrate([100, 50, 100]);
    showToast('✓ Safety confirmed — stay calm');
  } else {
    queuePending('safe', body);
    showToast('No connection — saved on this phone, will send automatically. Also report at the assembly area.', 6000);
    return { success: false, queued: true };
  }
  return res;
}

// ── Offline queue for Safe / Help (one pending response per phone) ──
function queuePending(kind, body) {
  try {
    const cur = JSON.parse(localStorage.getItem('safe_pending_status') || 'null');
    if (cur && cur.kind === 'help' && kind === 'safe') return;   // never let "safe" overwrite an unsent HELP
    localStorage.setItem('safe_pending_status', JSON.stringify({ kind, body, ts: Date.now() }));
  } catch (e) {}
}
function clearPending(kind) {
  try {
    const cur = JSON.parse(localStorage.getItem('safe_pending_status') || 'null');
    if (cur && (!kind || cur.kind === kind)) localStorage.removeItem('safe_pending_status');
  } catch (e) {}
}
let _flushing = false;
async function flushPending() {
  if (_flushing) return;
  let cur = null;
  try { cur = JSON.parse(localStorage.getItem('safe_pending_status') || 'null'); } catch (e) {}
  if (!cur || !cur.body) return;
  if (Date.now() - (cur.ts || 0) > 6 * 3600 * 1000) { clearPending(); return; }   // too old to be meaningful
  _flushing = true;
  try {
    const res = await API.post(cur.kind === 'help' ? '/pwa/help' : '/pwa/safe', { ...cur.body, device_token: DeviceToken.get() });
    if (res && res.success) {
      clearPending();
      showToast(cur.kind === 'help' ? '✓ Your saved HELP request was delivered' : '✓ Your saved "I am safe" was delivered', 5000);
    }
  } finally { _flushing = false; }
}
if (typeof window !== 'undefined') {
  window.addEventListener('online', flushPending);
  window.addEventListener('load', () => { flushPending(); setInterval(flushPending, 15000); });
}

// ── Need Help submit ─────────────────────────────────────────
async function submitNeedHelp() {
  const profile = Profile.get();
  if (!profile) { Nav.go('register'); return; }

  const body = {
    name:       profile.name,
    student_id: profile.student_id,
    role:       profile.role,
    department: profile.department,
    floor:      profile.floor,
    building:   SAFE_CONFIG.BUILDING,
    device_token: DeviceToken.get(),
    timestamp:  new Date().toISOString(),
  };

  let res = await API.post('/pwa/help', body);
  if (!res || !res.success) {
    if (localStorage.getItem('safe_pending_register')) {
      const reg = await API.post('/pwa/register', editablePayload(profile));
      if (reg && reg.device_token) { DeviceToken.set(reg.device_token); localStorage.removeItem('safe_pending_register'); }
      res = await API.post('/pwa/help', body);
    } else {
      const st = await API.get('/pwa/status?token=' + encodeURIComponent(DeviceToken.get()));
      if (st && st.registered === false) { RegistrationGuard.handleRemoved(); return res; }
    }
  }

  stopContinuousVibrate();
  if (res?.success) {
    clearPending('help');
    vibrate([500, 100, 500]);
    showToast('Help request sent to the Building Safety Officer', 5000);
    return res;
  }
  queuePending('help', body);
  vibrate([100, 100, 100, 100, 100]);
  showToast('HELP NOT SENT — no connection. Call or shout for help, or use Emergency Contacts. Retrying automatically.', 9000);
  return { success: false, queued: true };
}

// ── PWA Install Prompt ──────────────────────────────────────────
(function () {
  const p = location.pathname;
  if (p.endsWith('/index.html') || p.endsWith('/safe-alert/')) return;   // splash — nagre-redirect
  if (p.endsWith('/register.html')) return;   // register.html has its own contextual install guide card
  if (window.matchMedia('(display-mode: standalone)').matches
      || window.navigator.standalone === true) return;                   // naka-install na
  if (localStorage.getItem('safeInstallDismissed')) return;

  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  let deferred = null;

  const st = document.createElement('style');
  st.textContent = `
#safe-install-banner{position:fixed;left:12px;right:12px;bottom:12px;z-index:9999;
 display:flex;align-items:center;gap:12px;padding:12px 14px;background:var(--white,#fff);
 border:1px solid var(--border,#E5E7EB);border-radius:var(--radius,16px);
 box-shadow:0 8px 28px rgba(0,0,0,.18);font-family:var(--font-body,sans-serif);
 animation:sibUp .3s ease}
@keyframes sibUp{from{transform:translateY(140%)}to{transform:translateY(0)}}
#safe-install-banner img{width:40px;height:40px;border-radius:10px;flex:none}
#safe-install-banner .sib-t{flex:1;min-width:0;display:flex;flex-direction:column}
#safe-install-banner .sib-t strong{font-size:14px;color:var(--navy,#1A1D3B)}
#safe-install-banner .sib-t span{font-size:12px;color:var(--slate,#6B7280);line-height:1.3}
#safe-install-banner .sib-b{flex:none;padding:9px 16px;border:0;border-radius:var(--radius-sm,10px);
 background:var(--accent,#ff8a3d);color:var(--accent-ink,#17120a);font-size:13px;font-weight:700;cursor:pointer}
#safe-install-banner .sib-x{flex:none;border:0;background:none;color:var(--slate,#6B7280);
 font-size:22px;line-height:1;cursor:pointer;padding:0 4px}`;
  document.head.appendChild(st);

  function showBanner(ios) {
    if (document.getElementById('safe-install-banner')) return;
    const el = document.createElement('div');
    el.id = 'safe-install-banner';
    el.innerHTML = `<img src="/safe-alert/icon-192.png" alt="">
      <div class="sib-t"><strong>Install SAFE Alert</strong>
      <span>${ios ? 'Tap Share, then Add to Home Screen'
                  : 'Receive alerts even when the app is closed'}</span></div>
      ${ios ? '' : '<button class="sib-b">Install</button>'}
      <button class="sib-x" aria-label="Dismiss">&times;</button>`;
    document.body.appendChild(el);

    el.querySelector('.sib-x').onclick = () => {
      localStorage.setItem('safeInstallDismissed', '1');
      el.remove();
    };
    const b = el.querySelector('.sib-b');
    if (b) b.onclick = async () => {
      if (!deferred) return;
      deferred.prompt();
      await deferred.userChoice;
      deferred = null;
      el.remove();
    };
  }

  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferred = e;
    showBanner(false);
  });

  window.addEventListener('appinstalled', () => {
    const el = document.getElementById('safe-install-banner');
    if (el) el.remove();
  });

  if (isIOS) setTimeout(() => showBanner(true), 600);
})();

// Run the removal guard on any PWA page except the register form itself.
if (typeof location !== 'undefined' && !/register\.html$/.test(location.pathname)) {
  try { RegistrationGuard.start(); } catch (e) {}
}
