/**
 * @file safe-alert/js/pages/home.js
 * @description Home: profile summary, building info, live status banner and "My Safety Status".
 * Loaded by home.html after the shared runtime (js/core/*.js). Classic script: functions used by
 * inline onclick handlers in the page stay global.
 */
Nav.requireProfile();

// Load profile
const profile = Profile.get();
if (profile) {
  document.getElementById('profile-name').textContent  = profile.name;
  document.getElementById('profile-meta').textContent  = `${profile.student_id} · ${profile.role} · ${profile.department}`;
  const pv = document.getElementById('profile-verified');
  if (pv) { pv.textContent = AUTH_LABEL[profile.auth_method] || AUTH_LABEL.legacy; pv.classList.toggle('ok', profile.auth_method === 'google'); }
  document.getElementById('profile-floor').textContent = profile.floor;
}

/** Opens register.html in Edit Profile mode. @returns {void} */
function editProfile() {
  // Keep the existing data and pre-fill the form (see register.html EDIT_MODE)
  sessionStorage.setItem('safe_edit', '1');
  Nav.go('register');
}

// RA 10173 right to erasure lives in Edit Profile → "Account & data" (register.html), away from daily actions.

// Load building info from API
/** Fills the building name, safety office and assembly area (GET /api/manage/building). @returns {Promise<void>} */
async function loadBuilding() {
  const data = await API.get('/manage/building');
  if (!data) return;
  const name     = document.getElementById('bld-name');
  const drrmo    = document.getElementById('bld-drrmo');
  const assembly = document.getElementById('bld-assembly');
  if (name)     name.textContent     = data.name     || 'Saint Benedict Hall';
  // No invented locations — if an admin hasn't set these, say so.
  if (drrmo)    drrmo.textContent    = data.drrmo    || 'Not set. Ask the building admin.';
  if (assembly) assembly.textContent = data.assembly || 'Not set. Ask the building admin.';
}

// ── Ambient status banner ────────────────────────────────────
// Occupants see plain-language states only. Sensor IDs, readings and alarm logs stay on the admin dashboard.
let _bannerKey = '';
/**
 * Updates the status banner (skipped when nothing changed, so icons are not re-rendered every poll).
 * @param {"ok"|"warn"|"danger"|"muted"} state
 * @param {string} icon  Lucide icon name.
 * @param {string} title
 * @param {string} sub
 */
function setBanner(state, icon, title, sub) {
  const key = state + '|' + title + '|' + sub;
  if (key === _bannerKey) return;           // avoid re-rendering the icon on every 3 s poll
  _bannerKey = key;
  document.getElementById('status-banner').className = 'status-banner is-' + state;
  document.getElementById('status-icon').innerHTML   = `<i data-lucide="${icon}"></i>`;
  document.getElementById('status-text').textContent = title;
  document.getElementById('status-sub').textContent  = sub;
  lucide.createIcons();
}

/**
 * Maps a /api/overview reply to a plain-language banner (no sensor readings for occupants).
 * @param {object} data
 */
let _lastOverview = null;   // last /api/overview reply, shared with loadMyStatus()
function updateStatus(data) {
  const prevMode = _lastOverview?.sensor?.mode;
  _lastOverview = data;
  if (prevMode !== undefined && prevMode !== data?.sensor?.mode) loadMyStatus();   // mode changed: refresh the tile now
  const sensor = data?.sensor;
  const mode   = sensor?.mode;
  if (!sensor?.online)
    // Not a "normal" state: the app cannot promise alerts, so say so in plain words (no hardware jargon).
    return setBanner('muted', 'bell-off', 'App alerts temporarily unavailable', 'Follow the building siren and staff instructions');
  if (mode === 'EARTHQUAKE')
    return setBanner('danger', 'alert-triangle', 'Earthquake detected', 'Duck, cover, and hold on');
  if (mode === 'DRILL')
    return setBanner('warn', 'megaphone', 'Earthquake drill in progress', 'Follow your drill marshal’s instructions');
  if (mode === 'CALIBRATING')
    return setBanner('muted', 'loader', 'Building monitoring is starting', 'Saint Benedict Hall');
  setBanner('ok', 'shield-check', 'System normal', 'No shaking detected · Saint Benedict Hall');
}

// Phone-side connection (server unreachable) is a different problem from the building system being unavailable
window.addEventListener('safe-conn', e => {
  if (e.detail.ok) { loadBuilding(); return; }
  setBanner('muted', 'wifi-off', 'No internet connection', 'The building siren still works without the app');
});

// "My Safety Status" tile — this device's OWN status only (aggregate /pwa/status; no other occupant data)
/** Shows this phone's own check-in status from GET /api/pwa/status (no other occupant data). @returns {Promise<void>} */
async function loadMyStatus() {
  const b = document.getElementById('my-status-badge'); if (!b) return;
  const set = (cls, txt) => { b.className = 'badge ' + cls; b.textContent = txt; };
  let pending = null;
  try { pending = JSON.parse(localStorage.getItem('safe_pending_status') || 'null'); } catch (e) {}
  const st = await API.get('/pwa/status?token=' + encodeURIComponent(DeviceToken.get()));
  EmergencyStrip.setStatus(st);
  // Same state machine as iamsafe.html, so the tile and the check-in card always agree.
  const phase = CheckIn.resolve(_lastOverview, st).phase;
  try { pending = JSON.parse(localStorage.getItem('safe_pending_status') || 'null'); } catch (e) {}
  if (phase === 'help')   return set('badge-red', 'Help requested');
  if (phase === 'safe')   return set('badge-green', '✓ Reported Safe');
  if (phase === 'queued') return set('badge-amber', pending && pending.kind === 'help' ? 'Help not sent yet' : 'Saved · sending');
  if (phase === 'active') return set('badge-amber', 'Check-in open · tap to respond');
  if (!st) return set('badge-slate', 'Status unavailable');
  set('badge-slate', 'No active check-in');
}

// Init
loadMyStatus();
setInterval(loadMyStatus, 15000);
loadBuilding();
StatusPoller.start(updateStatus);
initFCM();
lucide.createIcons();
