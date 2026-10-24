/**
 * @file dashboard/js/pages/settings/settings-config.js
 * @description Settings: detection values (threshold, sustained shaking, siren hold), sensor status and save.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → settings-config → settings-commands → settings-users → settings-user-edit → settings-init.
 * The start-up calls are in settings-init.js (loaded last) so every function they reach is already defined.
 */
let espOnline = false;

// ── Toast ─────────────────────────────────────────────────────
/**
 * @param {string} msg
 * @param {boolean} [ok=true] false = error styling.
 */
function showToast(msg, ok=true) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.style.background = ok ? '#0F172A' : '#DC2626';
  t.className = 'toast show';
  setTimeout(() => t.className = 'toast', 3000);
}

// ── Snapshot update ───────────────────────────────────────────
// Shows SAVED values only (from GET /api/settings) — typing in a field no longer changes it,
// so the card can't claim a value is "active" before it is saved.
/**
 * Shows the SAVED values (never what is being typed).
 * @param {object} s GET /api/settings reply.
 */
function updateSnapshot(s) {
  s = s || {};
  document.getElementById('snap-threshold').textContent = s.threshold ? s.threshold + ' m/s²' : '—';
  document.getElementById('snap-sustained').textContent = s.sustained_shake ? s.sustained_shake + ' s' : '—';
  document.getElementById('snap-duration').textContent  = s.alert_duration ? s.alert_duration + ' s' : '5 s (firmware default)';
}

// ── Load settings from SQLite via API ────────────────────────
/** Fills the form from GET /api/settings. @returns {Promise<void>} */
async function loadSettings() {
  try {
    const s = await fetch(`${API}/settings`).then(r => r.json());
    if (s.threshold)       document.getElementById('inp-threshold').value = s.threshold;
    if (s.sustained_shake) document.getElementById('inp-sustained').value = s.sustained_shake;
    if (s.alert_duration)  document.getElementById('inp-duration').value  = s.alert_duration;
    updateSnapshot(s);
  } catch(e) {
    showToast('✗ Could not load settings — is the API server running?', false);
  }
}

// ── Check ESP32 online status ─────────────────────────────────
/** Updates the sensor online indicator (GET /api/heartbeat). @returns {Promise<void>} */
async function checkStatus() {
  try {
    const hb = await fetch(`${API}/heartbeat`).then(r => r.json());
    espOnline = hb.online;
    const dot  = document.getElementById('status-dot');
    const text = document.getElementById('status-text');
    if (espOnline) {
      dot.className  = 'status-dot status-online';
      text.textContent = 'Sensor unit online';
    } else {
      dot.className  = 'status-dot status-offline';
      text.textContent = 'Sensor unit offline';
    }
  } catch(e) {
    espOnline = false;
    document.getElementById('status-text').textContent = 'Server unreachable';
  }
}

// ── Save settings ─────────────────────────────────────────────
/** Validates the firmware ranges and saves (POST /api/settings; the server sends them to the node). Used by an onclick handler. @returns {Promise<void>} */
async function saveSettings() {
  // Same ranges the firmware accepts (mqtt_task.cpp) — the server re-checks these too.
  const RANGES = { 'inp-threshold': [0.1, 20, 'Trigger threshold'], 'inp-sustained': [1, 30, 'Sustained shaking'], 'inp-duration': [1, 60, 'Siren hold time'] };
  for (const [id, [lo, hi, name]] of Object.entries(RANGES)) {
    const v = document.getElementById(id).value;
    if (v !== '' && (!Number.isFinite(+v) || +v < lo || +v > hi)) { showToast(`✗ ${name} must be ${lo}–${hi}`, false); return; }
  }
  const btn = document.querySelector('button[onclick="saveSettings()"]');
  btn.textContent = 'Saving...';
  btn.disabled = true;

  try {
    const data = {
      threshold:       document.getElementById('inp-threshold').value,
      alert_duration:  document.getElementById('inp-duration').value,
      sustained_shake: document.getElementById('inp-sustained').value,
      // node_id / broker / port are firmware constants — never sent from the dashboard
    };
    // send only fields that actually have a value (avoid overwriting with blanks)
    Object.keys(data).forEach(k => { if (data[k] === '' || data[k] == null) delete data[k]; });

    const res = await fetch(`${API}/settings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-safe-token': sessionStorage.getItem('safe_token') || '',
      },
      body: JSON.stringify(data),
    });

    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.success) throw new Error(out.message || 'Server error');
    loadSettings();
    if (espOnline && out.sent !== false) {
      showToast('✓ Settings saved and sent to the sensor unit');
    } else {
      // Firmware keeps settings in RAM; the server re-sends saved values when the node reports ONLINE.
      showToast('⚠ Saved. Sensor unit is offline — values will be re-sent automatically when it reconnects', false);
    }
  } catch(e) {
    showToast('✗ Could not save settings: ' + e.message, false);
  } finally {
    btn.textContent = 'Save all settings';
    btn.disabled = false;
  }
}
