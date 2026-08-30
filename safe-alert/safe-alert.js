// ══════════════════════════════════════════
//   SAFE Alert PWA — Shared JS
//   safe-alert.js
// ══════════════════════════════════════════

// ── Config ──────────────────────────────────────────────────
const SAFE_CONFIG = {
API: window.location.hostname === 'localhost'
  ? 'http://localhost:8080/api'
  : `https://${window.location.hostname}/api`,

  BUILDING: 'Saint Benedict Hall',
  NODE_ID:  'SAFE_NODE_01',
  POLL_MS:  1000,

  FIREBASE: {
    apiKey:            'AIzaSyDNOkh06HtB7L5ZiOHI-MRZ8bbPdQB0e1g',
    projectId:         'safe-system-34ac9',
    messagingSenderId: '996797332649',
    appId:             '1:996797332649:web:ce3445e2c647deebb7fdb8',
  },
  VAPID_KEY: 'BGENyz7ogHz6-oTc_T8yD6TyoQ48CjYnS9eUXdZ9ynWdMeekXFPbTviLG4OyFDSuwh6K_yH7Qg5mDDTxDegzDUg',
};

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
    history:   'history.html',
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

  async poll(onUpdate) {
    const data = await API.get('/overview');
    if (!data) return;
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

// ── Intensity label ──────────────────────────────────────────
function intensityLabel(peak) {
  const p = parseFloat(peak) || 0;
  if (p < 0.5) return { label: 'Intensity I',   cls: 'badge-slate' };
  if (p < 1.0) return { label: 'Intensity II',  cls: 'badge-green' };
  if (p < 1.5) return { label: 'Intensity III', cls: 'badge-amber' };
  if (p < 2.5) return { label: 'Intensity IV',  cls: 'badge-amber' };
  if (p < 4.0) return { label: 'Intensity V',   cls: 'badge-red'   };
  return              { label: 'Intensity VI+', cls: 'badge-red'   };
}

// ── Time formatting ──────────────────────────────────────────
function timeAgo(ts) {
  if (!ts) return '—';
  const diff = Math.floor((Date.now() - new Date(ts.replace(' ', 'T')).getTime()) / 1000);
  if (diff < 60)   return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff/60)}m ago`;
  return `${Math.floor(diff/3600)}h ago`;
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
async function initFCM() {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('/firebase-messaging-sw.js');
    const { initializeApp } = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js');
    const { getMessaging, getToken, onMessage } = await import('https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging.js');

    const app = initializeApp(SAFE_CONFIG.FIREBASE);
    const msg = getMessaging(app);

    const perm = await Notification.requestPermission();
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
        showToast(payload.notification?.title || 'All Clear', 5000);
        Nav.go('allclear');
      } else if (mode === 'DRILL') {
        startContinuousVibrate([100, 50, 100, 50, 100]);
        showToast(payload.notification?.title || 'SAFE Drill', 5000);
        Nav.go('drill');
      } else {
        startContinuousVibrate([300, 100, 300, 100, 300]);
        showToast(payload.notification?.title || 'SAFE Alert', 5000);
        Nav.go('alert');
      }
    });

  } catch(e) {
    console.warn('[FCM] Init error:', e.message);
  }
}

// ── I Am Safe submit ─────────────────────────────────────────
async function submitIAmSafe(isDrill = false) {
  const profile = Profile.get();
  if (!profile) { Nav.go('register'); return; }

  const res = await API.post('/pwa/safe', {
    name:       profile.name,
    student_id: profile.student_id,
    role:       profile.role,
    department: profile.department,
    floor:      profile.floor,
    building:   SAFE_CONFIG.BUILDING,
    is_drill:   isDrill,
    timestamp:  new Date().toISOString(),
  });

  stopContinuousVibrate();
  if (res?.success) {
    vibrate([100, 50, 100]);
    showToast('✓ Safety confirmed — stay calm');
  } else {
    showToast('Could not connect — try again');
  }
  return res;
}

// ── Need Help submit ─────────────────────────────────────────
async function submitNeedHelp() {
  const profile = Profile.get();
  if (!profile) { Nav.go('register'); return; }

  const res = await API.post('/pwa/help', {
    name:       profile.name,
    student_id: profile.student_id,
    floor:      profile.floor,
    building:   SAFE_CONFIG.BUILDING,
    timestamp:  new Date().toISOString(),
  });

  stopContinuousVibrate();
  vibrate([500, 100, 500]);
  showToast('Help request sent to admin', 4000);
  return res;
}

// ── PWA Install Prompt ──────────────────────────────────────────
(function () {
  const p = location.pathname;
  if (p.endsWith('/index.html') || p.endsWith('/safe-alert/')) return;   // splash — nagre-redirect
  if (window.matchMedia('(display-mode: standalone)').matches
      || window.navigator.standalone === true) return;                   // naka-install na
  if (sessionStorage.getItem('safeInstallDismissed')) return;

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
 background:var(--navy,#1A1D3B);color:#fff;font-size:13px;font-weight:600;cursor:pointer}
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
      sessionStorage.setItem('safeInstallDismissed', '1');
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