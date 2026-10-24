/**
 * @file dashboard/js/pages/settings/settings-commands.js
 * @description Settings: remote commands to the ESP32 (recalibrate, drill, restart, Wi-Fi reset).
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → settings-config → settings-commands → settings-users → settings-user-edit → settings-init.
 * The start-up calls are in settings-init.js (loaded last) so every function they reach is already defined.
 */
// ── Remote commands ───────────────────────────────────────────
/** Sends the recalibrate command. @returns {Promise<void>} */
async function sendCalibrate() {
  if (!espOnline) {
    showToast('⚠ Sensor unit is offline — command not sent', false);
    return;
  }
  const btn = document.getElementById('btn-calibrate');
  btn.textContent = 'Sending...';
  btn.disabled = true;
  try {
    const res = await fetch(`${API}/cmd/calibrate`, { method: 'POST' });
    const data = await res.json();
    if (data.success) showToast('✓ Calibration command sent to ESP32');
    else showToast('✗ Failed: ' + data.message, false);
  } catch(e) {
    showToast('✗ Could not send command: ' + e.message, false);
  } finally {
    btn.textContent = 'Recalibrate sensor';
    btn.disabled = false;
  }
}

/**
 * Starts (after confirmation) or stops a drill.
 * @param {boolean} active
 * @returns {Promise<void>}
 */
async function sendDrill(active) {
  if (active && !confirm('Start a DRILL now?\n\n• The building siren and beacon will turn ON\n• Every registered phone gets a DRILL notification\n\nOnly continue for an announced drill.')) return;
  if (!espOnline) {
    showToast('⚠ Sensor unit is offline — command not sent', false);
    return;
  }
  const btnId = active ? 'btn-drill-start' : 'btn-drill-stop';
  const btn = document.getElementById(btnId);
  btn.textContent = 'Sending...';
  btn.disabled = true;
  try {
    const res = await fetch(`${API}/cmd/drill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-safe-token': sessionStorage.getItem('safe_token') || '',
      },
      body: JSON.stringify({ active }),
    });
    const data = await res.json();
    if (data.success) showToast('✓ ' + data.message);
    else showToast('✗ Failed: ' + data.message, false);
  } catch(e) {
    showToast('✗ Could not send command: ' + e.message, false);
  } finally {
    btn.textContent = active ? 'Start drill' : 'Stop drill';
    btn.disabled = false;
  }
}

/** Confirms, then restarts the node. */
function confirmRestart() {
  if (!espOnline) {
    showToast('⚠ Sensor unit is offline — command not sent', false);
    return;
  }
  if (!confirm('Restart ESP32? This will cause a brief monitoring gap (~10 seconds).')) return;
  sendRestart();
}

/** Confirms, then clears the node's Wi-Fi credentials. */
function confirmWifiReset() {
  if (!espOnline) { showToast('⚠ Sensor unit is offline — command not sent', false); return; }
  if (!confirm('This will clear WiFi credentials and restart ESP32. The SAFE-Setup hotspot will appear — connect to it to set new WiFi. Continue?')) return;
  sendWifiReset();
}

/** Sends the Wi-Fi reset command and explains the SAFE-Setup hotspot. @returns {Promise<void>} */
async function sendWifiReset() {
    const btn = document.getElementById('btn-wifi-reset');
    btn.textContent = 'Resetting...';
    btn.disabled = true;
    try {
      const res = await fetch(`${API}/cmd/wifi_reset`, { method: 'POST' }).then(r => r.json());
      if (res.success) {
        showToast('✓ WiFi reset sent — ESP32 restarting...');
        alert('ESP32 WiFi has been reset.\n\n1. Connect your phone/laptop to WiFi: "SAFE-Setup"\n2. Open browser and go to: 192.168.4.1\n3. Enter new WiFi credentials and click Save.');
      }
      else showToast('✗ Failed: ' + res.message, false);
    } catch(e) {
      showToast('✗ Cannot reach server', false);
    } finally {
      btn.textContent = 'Reset ESP32 WiFi';
      btn.disabled = false;
    }
  }

/** Sends the restart command. @returns {Promise<void>} */
async function sendRestart() {
  const btn = document.getElementById('btn-restart');
  btn.textContent = 'Restarting...';
  btn.disabled = true;
  try {
    const res = await fetch(`${API}/cmd/restart`, { method: 'POST' });
    const data = await res.json();
    if (data.success) showToast('✓ Restart command sent — ESP32 will reboot in ~1 second');
    else showToast('✗ Failed: ' + data.message, false);
  } catch(e) {
    showToast('✗ Could not send command: ' + e.message, false);
  } finally {
    setTimeout(() => {
      btn.textContent = 'Restart ESP32';
      btn.disabled = false;
    }, 3000);
  }
}
