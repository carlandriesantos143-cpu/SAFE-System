/**
 * @file dashboard/js/pages/sensor.js
 * @description Sensor diagnostics: ADXL345, calibration, network and firmware details reported by the node, plus a log built from real records (every 5 s).
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Loaded after js/shared/page-auth.js (API, token-attached fetch).
 */
/**
 * @param {number} s Seconds.
 * @returns {string} "1h 2m 3s" / "2m 3s" / "—".
 */
function fmtUptime(s) {
  if (!s) return '—';
  const h = Math.floor(s/3600), m = Math.floor((s%3600)/60), sec = Math.floor(s%60);
  return h > 0 ? `${h}h ${m}m ${sec}s` : `${m}m ${sec}s`;
}

/**
 * @param {number} rssi dBm.
 * @returns {number} Bar width 0-100 (%).
 */
function rssiBar(rssi) {
  return Math.max(0, Math.min(100, ((rssi + 100) / 60) * 100));
}

/** Shows the offline banner and clears every reported value. */
function setOffline() {
  document.getElementById('offline-banner').style.display = 'block';
  document.getElementById('adxl-conn').className = 'badge grey';
  document.getElementById('adxl-conn-text').textContent = 'Offline';
  ['adxl-devid','adxl-i2c-addr','adxl-rate','adxl-range','adxl-scale','adxl-errors',
   'cal-time','cal-samples','cal-x','cal-y','cal-z','cal-threshold','cal-confirm',
   'wifi-ssid','esp-ip','wifi-rssi','broker-addr',
   'fw-version','fw-mcu','fw-core1','fw-core0','fw-heap','fw-uptime','fw-events'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.textContent = '—';
  });
  document.getElementById('cal-badge').className = 'badge grey';
  document.getElementById('cal-text').textContent = '—';
  document.getElementById('wifi-badge').className = 'badge grey';
  document.getElementById('wifi-text').textContent = 'Disconnected';
  document.getElementById('mqtt-badge').className = 'badge grey';
  document.getElementById('mqtt-text').textContent = 'Disconnected';
  document.getElementById('wifi-fill').style.width = '0%';
  document.getElementById('log-container').innerHTML = `
    <div class="no-data" style="padding:20px;">
      <div class="no-data-icon">📋</div>
      System log will appear once ESP32 connects and starts publishing data.
    </div>`;
}

// Firmware compile-time constants (firmware/include/config.h). Shown as CONFIG, never as a live check.
const FW_CONFIG = { i2c: '0x53', rate: '100 Hz (BW_RATE 0x0A)', range: '±2g full-res (DATA_FORMAT 0x08)',
                    scale: '3.9 mg / LSB', core1: 'SensorTask (prio 5)', core0: 'MqttTask (prio 3)' };
const dash = v => (v === null || v === undefined || v === '') ? '—' : v;
const cfg  = v => `${v} <span style="color:#64748B;font-size:10px;">config.h</span>`;
const notReported = '<span style="color:#64748B;">— not reported by firmware</span>';
/**
 * Escapes text for HTML.
 * @param {*} s
 * @returns {string}
 */
function esc(s){ return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

/**
 * Renders the diagnostics. Firmware constants are labelled config.h; values the node did not report say so.
 * @param {object} d    GET /api/diagnostics reply.
 * @param {object[]} evts GET /api/events reply.
 */
function setOnline(d, evts) {
  const $ = id => document.getElementById(id);
  $('offline-banner').style.display = 'none';
  const live = d.diag_live;
  // ADXL345 — "Online" means readings are arriving (≤15 s), which requires the I²C read path to work.
  $('adxl-conn').className = 'badge green';
  $('adxl-conn-text').textContent = 'Streaming';
  $('adxl-devid').innerHTML   = d.devid ? esc(d.devid) : notReported;
  $('adxl-i2c-addr').innerHTML = cfg(FW_CONFIG.i2c);
  $('adxl-rate').innerHTML     = cfg(FW_CONFIG.rate);
  $('adxl-range').innerHTML    = cfg(FW_CONFIG.range);
  $('adxl-scale').innerHTML    = cfg(FW_CONFIG.scale);
  $('adxl-errors').innerHTML   = d.i2c_errors != null ? d.i2c_errors + ' errors' : notReported;
  // Calibration — only what the device reported
  const hasBase = d.baseline_x != null && d.baseline_y != null && d.baseline_z != null;
  $('cal-badge').className = 'badge ' + (hasBase ? 'green' : 'grey');
  $('cal-text').textContent = hasBase ? 'Baseline reported' : 'Not reported';
  $('cal-time').innerHTML    = notReported;
  $('cal-samples').innerHTML = d.cal_samples != null ? d.cal_samples : cfg('100');
  $('cal-x').innerHTML = d.baseline_x != null ? d.baseline_x + ' LSB' : notReported;
  $('cal-y').innerHTML = d.baseline_y != null ? d.baseline_y + ' LSB' : notReported;
  $('cal-z').innerHTML = d.baseline_z != null ? d.baseline_z + ' LSB' : notReported;
  $('cal-threshold').textContent = d.threshold != null ? d.threshold + ' m/s²' : '—';
  $('cal-confirm').textContent   = d.sustained_shake != null ? `${d.sustained_shake} s sustained` : '—';
  // Network — MQTT is provably up (telemetry is arriving); Wi-Fi details only if reported
  $('mqtt-badge').className = 'badge green'; $('mqtt-text').textContent = 'Connected';
  $('wifi-badge').className = 'badge green'; $('wifi-text').textContent = 'Connected';
  $('wifi-ssid').innerHTML = d.ssid ? esc(d.ssid) : notReported;
  $('esp-ip').innerHTML    = d.esp_ip ? esc(d.esp_ip) : notReported;
  $('broker-addr').textContent = `${dash(d.broker_ip)}:${dash(d.mqtt_port)}`;
  if (d.rssi != null) {
    $('wifi-rssi').textContent = `${d.rssi} dBm`;
    $('wifi-fill').style.width = rssiBar(d.rssi) + '%';
  } else {
    $('wifi-rssi').innerHTML = notReported;
    $('wifi-fill').style.width = '0%';
  }
  // Firmware
  $('fw-version').innerHTML = d.fw_version ? esc(d.fw_version) : notReported;
  $('fw-mcu').innerHTML     = cfg('ESP32-WROOM-32 dual-core');
  $('fw-core1').innerHTML   = cfg(FW_CONFIG.core1);
  $('fw-core0').innerHTML   = cfg(FW_CONFIG.core0);
  $('fw-heap').innerHTML    = d.free_heap != null ? d.free_heap.toLocaleString() + ' bytes' : notReported;
  $('fw-uptime').textContent = d.uptime != null ? fmtUptime(d.uptime) : '—';
  $('fw-events').textContent = evts.length;

  // System log — built ONLY from real, timestamped records (no synthesized entries)
  const rows = [];
  if (d.last_heartbeat_s != null)
    rows.push({ age: d.last_heartbeat_s, lvl: 'info', msg: `Heartbeat received — node uptime ${d.uptime != null ? fmtUptime(d.uptime) : '—'}` });
  if (d.diag_age_s != null)
    rows.push({ age: d.diag_age_s, lvl: live ? 'info' : 'warn', msg: `Diagnostics packet${live ? '' : ' (stale)'} — RSSI ${dash(d.rssi)} dBm, heap ${dash(d.free_heap)} B` });
  evts.slice(0, 5).forEach(e => {
    const pk = Math.max(+e.peak_x||0, +e.peak_y||0, +e.peak_z||0).toFixed(2);
    const age = Math.floor((Date.now() - new Date(String(e.timestamp).replace(' ','T')).getTime()) / 1000);
    rows.push({ age, lvl: 'alert', msg: `Alarm event #${esc(e.id ?? e.event_num)} — peak ${pk} m/s², ${e.duration_s != null ? (+e.duration_s).toFixed(1) + ' s' : 'duration —'}` });
  });
  rows.sort((a, b) => a.age - b.age);
  const lvlCls = { info: 'info', warn: 'info', alert: 'ready' };
  $('log-container').innerHTML = rows.length ? rows.map(r => {
    const t = new Date(Date.now() - r.age * 1000);
    return `<div class="log-entry"><span class="log-time">${t.toLocaleDateString('en-CA')} ${t.toTimeString().slice(0,8)}</span><span class="log-level ${lvlCls[r.lvl]}">${r.lvl.toUpperCase()}</span><span class="log-msg">${r.msg}</span></div>`;
  }).join('') : '<div class="no-data" style="padding:20px;">No device log records yet.</div>';
}
/** Loads diagnostics and events. @returns {Promise<void>} */
async function refresh() {
  try {
    const [diag, evts] = await Promise.all([
      fetch(`${API}/diagnostics`).then(r => r.json()),
      fetch(`${API}/events`).then(r => r.json()),
    ]);

    if (diag.online) {
      setOnline(diag, Array.isArray(evts) ? evts : []);
    } else {
      setOffline();
    }
  } catch(e) {
    console.warn('API:', e.message);
    setOffline();
  }
}

refresh();
setInterval(refresh, 5000);
