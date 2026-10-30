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
  if (active) {
    const confirmed = await showCustomConfirm({
      title: 'Start a drill now?',
      message: '• The building siren and beacon will turn ON\n• Every registered phone gets a DRILL notification\n\nOnly continue for an announced drill.',
      confirmText: 'Start drill', type: 'standard',
    });
    if (!confirmed) return;
  }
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

/** Confirms, then restarts the node. @returns {Promise<void>} */
async function confirmRestart() {
  if (!espOnline) {
    showToast('⚠ Sensor unit is offline — command not sent', false);
    return;
  }
  const confirmed = await showCustomConfirm({
    title: 'Restart the sensor unit?',
    message: 'The ESP32 restarts and monitoring pauses for about 10 seconds.',
    confirmText: 'Restart', type: 'standard',
  });
  if (!confirmed) return;
  sendRestart();
}

/** Confirms, then clears the node's Wi-Fi credentials. @returns {Promise<void>} */
async function confirmWifiReset() {
  if (!espOnline) { showToast('⚠ Sensor unit is offline — command not sent', false); return; }
  const confirmed = await showCustomConfirm({
    title: 'Reset the sensor unit Wi-Fi?',
    message: 'The saved Wi-Fi credentials are cleared and the ESP32 restarts. Monitoring stops until a new network is set through the "SAFE-Setup" hotspot.',
    confirmText: 'Reset Wi-Fi', type: 'danger',
  });
  if (!confirmed) return;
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
        showCustomAlert({
          title: 'Sensor unit Wi-Fi reset',
          message: '1. Connect your phone or laptop to the Wi-Fi network "SAFE-Setup"\n2. Open a browser and go to 192.168.4.1\n3. Enter the new Wi-Fi credentials and click Save.',
          okText: 'Done', type: 'success', dismissible: false,
        });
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
