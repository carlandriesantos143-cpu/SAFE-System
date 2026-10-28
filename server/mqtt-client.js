// server/mqtt-client.js
// SAFE System — native MQTT ingest (kapalit ng Node-RED flows)
// Faithful port ng 7 function nodes.

require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const mqtt = require('mqtt');
const http = require('http');
const Drill = require('./services/drill.service');   // durable drill history (drill_log)

// ── Config (galing .env — naka-GitHub ang repo, huwag i-hardcode) ──
const BROKER_URL = process.env.MQTT_URL  || 'mqtts://YOUR-CLUSTER.s1.eu.hivemq.cloud:8883';
const MQTT_USER  = process.env.MQTT_USER || '';
const MQTT_PASS  = process.env.MQTT_PASS || '';
const API_PORT   = parseInt(process.env.PORT || '8080', 10);
const DRY_RUN    = process.env.SAFE_DRY_RUN === '1'; // Phase 2: log lang, walang DB write / FCM

let client = null;
let _dbRun = null;
let _getSettings = null;   // read saved config (threshold, sustained_shake, alert_duration) for re-sync

// Node-RED global state -> module state
const axis = { x: null, y: null, z: null };
let currentMode  = 'MONITORING';
let currentAlert = '';
let lastQuakeFcm = 0;
const QUAKE_FCM_COOLDOWN_MS = 60000;   // 60s

function start({ dbRun, getSettings }) {
  _dbRun = dbRun;
  _getSettings = getSettings || null;

  client = mqtt.connect(BROKER_URL, {
    username: MQTT_USER,
    password: MQTT_PASS,
    clientId: 'safe-api-' + Math.random().toString(16).slice(2, 8), // unique — iwas conflict sa ESP32/Node-RED
    reconnectPeriod: 5000,
    connectTimeout: 30000,
    clean: true,
  });

  client.on('connect', () => {
    console.log('[MQTT] Connected', DRY_RUN ? '(DRY RUN — no writes)' : '');
    // Specific prefixes lang — iwas double-delivery sa overlapping subscriptions
    client.subscribe(
      ['safe/sensor/#', 'safe/alert/#', 'safe/system/#'],
      { qos: 0 },
      err => err
        ? console.error('[MQTT] Subscribe failed:', err.message)
        : console.log('[MQTT] Subscribed → sensor, alert, system')
    );
  });

  client.on('reconnect', () => console.log('[MQTT] Reconnecting...'));
  client.on('offline',   () => console.warn('[MQTT] Offline'));
  client.on('error',     e  => console.error('[MQTT] Error:', e.message));

  client.on('message', (topic, buf) => {
    route(topic, buf.toString()).catch(e =>
      console.error(`[MQTT] Handler error @ ${topic}:`, e.message));
  });
}

// ── Input validation (Finding I): NEVER trust an MQTT payload before writing/alerting ──
const ACCEL_ABS_MAX = 200;             // m/s² — ADXL345 ±16g ≈ 157; generous upper bound
const DUR_MIN = 0, DUR_MAX = 600;      // event duration seconds
const VALID_MODES = new Set(['MONITORING', 'EARTHQUAKE', 'DRILL', 'CALIBRATING']);
function num(v){ const x = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(x) ? x : null; }
function accel(v){ const x = num(v); return (x !== null && Math.abs(x) <= ACCEL_ABS_MAX) ? x : null; }
let _lastDrop = 0;
function drop(where, why){ const t = Date.now(); if (t - _lastDrop > 2000){ _lastDrop = t; console.warn(`[MQTT] Dropped ${where}: ${why}`); } }

async function route(topic, payload) {
  if (topic.startsWith('safe/sensor/'))    return onSensor(topic, payload);       // Parse Sensor
  if (topic === 'safe/alert/event')        return onEvent(payload);               // Parse Event + Format FCM
  if (topic.startsWith('safe/alert/'))     { const p = String(payload).trim(); if (p==='1'||p==='0') currentAlert = p; else drop('alert/status', `expected 0|1, got "${p.slice(0,16)}"`); return; }
  if (topic === 'safe/system/diagnostics') return onDiagnostics(payload);         // Parse Diagnostics
  if (topic === 'safe/system/heartbeat')   return onHeartbeat(payload);           // Uptime / link state
  if (topic.endsWith('/mode'))             return onMode(payload);                // Store Mode + Filter Drill
}

// ── DB helper (DRY_RUN aware) ──
async function run(sql, params, label) {
  if (DRY_RUN) { console.log(`[DRY] ${label}:`, params.join(' | ')); return; }
  await _dbRun(sql, params);
}
const put = (k, v) =>
  run("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", [k, String(v)], `settings.${k}`);

// ── Parse Sensor ── (insert sa bawat z_axis, gamit last-known x/y)
async function onSensor(topic, payload) {
  const part = topic.split('/')[2];        // x_axis | y_axis | z_axis
  const v = accel(payload);                // finite number within ±ACCEL_ABS_MAX, else null
  if (v === null) return drop(`sensor/${part}`, `bad value "${String(payload).slice(0,24)}"`);
  if      (part === 'x_axis') axis.x = v;
  else if (part === 'y_axis') axis.y = v;
  else if (part === 'z_axis') axis.z = v;
  else return;

  if (part !== 'z_axis') return;
  if (openEvent && currentMode === 'EARTHQUAKE') {            // running peak for the open event
    openEvent.px = Math.max(openEvent.px, Math.abs(axis.x ?? 0));
    openEvent.py = Math.max(openEvent.py, Math.abs(axis.y ?? 0));
    openEvent.pz = Math.max(openEvent.pz, Math.abs(axis.z ?? 0));
  }
  // only write a full, in-range 3-axis sample
  if (accel(axis.x) === null || accel(axis.y) === null || accel(axis.z) === null)
    return drop('sensor sample', 'incomplete / out-of-range axes');

  await run(
    "INSERT INTO sensor_readings (timestamp, x_ms2, y_ms2, z_ms2, mode) " +
    "VALUES (datetime('now','localtime'), ?, ?, ?, ?)",
    [axis.x, axis.y, axis.z, currentMode],
    'sensor_readings'
  );
}

// ── Parse Event (+ FCM) ──
async function onEvent(payload) {
  let e; try { e = JSON.parse(payload); } catch { return drop('alert/event', 'invalid JSON'); }
  if (!e || typeof e !== 'object') return drop('alert/event', 'not an object');

  // Validate BEFORE we log it or fan out an FCM mass alert to every phone.
  const px = accel(e.peak_x ?? e.x), py = accel(e.peak_y ?? e.y), pz = accel(e.peak_z ?? e.z);
  if (px === null || py === null || pz === null) return drop('alert/event', 'peak non-numeric / out of range');
  // Firmware publishes the event at TRIGGER time (no duration yet). Never invent one:
  // store NULL now, and fill in the real alarm duration + window peaks when mode leaves EARTHQUAKE.
  let dur = num(e.duration_s);
  if (dur !== null && (dur < DUR_MIN || dur > DUR_MAX)) return drop('alert/event', `duration ${dur} out of range`);
  let evnum = num(e.event); evnum = (evnum !== null && evnum >= 0) ? Math.floor(evnum) : 0;

  await run(
    "INSERT INTO earthquake_events (timestamp, peak_x, peak_y, peak_z, duration_s, event_num) " +
    "VALUES (datetime('now','localtime'), ?, ?, ?, ?, ?)",
    [px, py, pz, dur, evnum],
    'earthquake_events'
  );
  if (dur === null) openEvent = { started: Date.now(), evnum, px: Math.abs(px), py: Math.abs(py), pz: Math.abs(pz) };

  // Format FCM Payload -> POST { peak:"1.23" }
  const peak = Math.max(Math.abs(px), Math.abs(py), Math.abs(pz)).toFixed(2);
  console.log(`[EVENT] #${evnum} — peak ${peak} m/s²${dur !== null ? `, ${dur}s` : ' (duration pending)'}`);

  // FCM cooldown — 1 push kada 60s. Lahat ng event naka-log pa rin sa DB.
  const now = Date.now();
  if (now - lastQuakeFcm < QUAKE_FCM_COOLDOWN_MS) {
    console.log(`[FCM] Cooldown — event #${evnum} logged, walang push`);
    return;
  }
  lastQuakeFcm = now;
  if (!DRY_RUN) postFcm({ peak }).catch(err => console.error('[FCM] quake failed:', err.message));
}

// ── Store Mode + Filter Drill Mode (edge-triggered — 1 FCM kada drill) ──
let lastMode = 'MONITORING';
let modeSeen = false;                       // first mode message since this process started
async function onMode(payload) {
  const newMode = String(payload).trim();
  if (!VALID_MODES.has(newMode)) return drop('system/mode', `unknown mode "${newMode.slice(0,24)}"`);
  const changed = newMode !== lastMode;
  const prevMode = lastMode;
  lastMode    = newMode;
  currentMode = newMode;                    // Store Mode
  if (changed && newMode !== 'EARTHQUAKE' && openEvent) closeEvent();
  if (DRY_RUN) { if (changed) console.log('[DRY] mode changed →', newMode); return; }
  // Drill history (drill_log): one row per drill, from the node's own mode edges, so dashboard AND
  // green-button drills are both captured. Never blocks the alert path (errors are only logged).
  if (!modeSeen) { modeSeen = true; Drill.recoverOnBoot(newMode).catch(() => {}); }
  if (changed && newMode === 'DRILL') Drill.drillStarted().catch(() => {});
  if (changed && prevMode === 'DRILL') Drill.drillEnded().catch(() => {});
  // Check-in window: the edge INTO EARTHQUAKE or DRILL opens an incident. It stays open after the
  // node returns to MONITORING, until a Building Safety Officer announces All Clear
  // (allclear_ts > incident_open_ts). Read by GET /api/pwa/status → incident.
  if (changed && (newMode === 'EARTHQUAKE' || newMode === 'DRILL')) {
    put('incident_open_ts', new Date().toISOString())
      .catch(err => console.error('[MQTT] incident_open_ts write failed:', err.message));
  }
  // Filter Drill Mode -> POST { peak:"0.00", mode:"DRILL" } — sa PAGBABAGO lang
  if (newMode === 'DRILL' && changed) {
    postFcm({ peak: '0.00', mode: 'DRILL' }).catch(err => console.error('[FCM] drill failed:', err.message));
  }
}

// ── Close the open event: real alarm duration + peak over the whole alarm window ──
let openEvent = null;
async function closeEvent() {
  const ev = openEvent; openEvent = null;
  const dur = Math.min(DUR_MAX, Math.round((Date.now() - ev.started) / 100) / 10);
  await run(
    "UPDATE earthquake_events SET duration_s = ?, peak_x = MAX(peak_x, ?), peak_y = MAX(peak_y, ?), peak_z = MAX(peak_z, ?) " +
    "WHERE id = (SELECT MAX(id) FROM earthquake_events WHERE event_num = ? AND duration_s IS NULL)",
    [dur, ev.px, ev.py, ev.pz, ev.evnum], 'earthquake_events.close'
  );
  console.log(`[EVENT] #${ev.evnum} closed — ${dur}s alarm`);
}

// ── Heartbeat ── firmware: "ONLINE"/"OFFLINE" (retained LWT) or uptime seconds every 5 s
// Firmware keeps runtime settings in RAM only — after a reboot (battery swap, "Restart ESP32",
// power loss) it falls back to config.h defaults. Re-send the saved values so the dashboard's
// "Saved configuration" is really what the sensor is running.
let _lastUptime = null, _lastResync = 0;
async function resyncSettings(reason) {
  if (!_getSettings || DRY_RUN || Date.now() - _lastResync < 10000) return;
  _lastResync = Date.now();
  try {
    const s = await _getSettings();
    const pairs = [['threshold', s.threshold], ['sustained_shake', s.sustained_shake], ['alert_duration', s.alert_duration]];
    for (const [k, v] of pairs) if (v !== undefined && v !== null && v !== '') await publish('safe/cmd/' + k, String(v));
    console.log(`[MQTT] Settings re-sent to node (${reason})`);
  } catch (e) { console.warn('[MQTT] Settings re-sync failed:', e.message); }
}
async function onHeartbeat(payload) {
  const p = String(payload).trim();
  if (p === 'ONLINE') { resyncSettings('node online'); return put('esp_link', p); }
  if (p === 'OFFLINE') return put('esp_link', p);
  const up = num(p);
  if (up === null || up < 0 || up > 10 * 365 * 86400) return drop('system/heartbeat', `bad uptime "${p.slice(0,16)}"`);
  if (_lastUptime !== null && up + 5 < _lastUptime) resyncSettings('uptime reset');
  _lastUptime = up;
  await put('uptime', Math.floor(up));
  await put('uptime_ts', Date.now());      // lets the API extrapolate + detect staleness
}

// ── Parse Diagnostics ── only store fields the device actually sent (no invented defaults)
async function onDiagnostics(payload) {
  let d; try { d = JSON.parse(payload); } catch { return drop('system/diagnostics', 'invalid JSON'); }
  if (!d || typeof d !== 'object') return drop('system/diagnostics', 'not an object');
  const str = v => (typeof v === 'string' && v.length > 0 && v.length <= 64) ? v : null;
  const int = (v, lo, hi) => { const n = num(v); return (n !== null && n >= lo && n <= hi) ? Math.round(n) : null; };
  const rows = [
    ['esp_ip',      str(d.ip)],
    ['ssid',        str(d.ssid)],
    ['rssi',        int(d.rssi, -127, 0)],
    ['free_heap',   int(d.heap, 0, 8 * 1024 * 1024)],
    ['fw_version',  str(d.fw)],
    ['baseline_x',  int(d.bx, -32768, 32767)],
    ['baseline_y',  int(d.by, -32768, 32767)],
    ['baseline_z',  int(d.bz, -32768, 32767)],
    ['cal_samples', int(d.cal_samples, 1, 100000)],
    ['i2c_errors',  int(d.i2c_errors, 0, 1e9)],
    ['devid',       str(d.devid)],
  ];
  for (const [k, v] of rows) if (v !== null) await put(k, v);
  if (d.uptime !== undefined) await onHeartbeat(String(d.uptime));
  await put('diag_ts', Date.now());
  // NOTE: threshold / confirm_samples are server-owned config (Settings page) — not overwritten here.
}

// ── FCM via internal POST (eksaktong ginawa ng Node-RED http nodes) ──
function postFcm(body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: API_PORT, path: '/api/fcm/notify', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data),
                 'x-safe-internal': process.env.SAFE_INTERNAL_KEY || '' },
    }, res => {
      res.resume();
      res.on('end', () => {
        // Never fail silently: a 401/403/500 here means phones did NOT get the alert.
        if (res.statusCode >= 300) return reject(new Error(`/api/fcm/notify HTTP ${res.statusCode}`));
        resolve();
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

// ── Publish (kapalit ng mosquitto_pub exec) ──
function publish(topic, message) {
  return new Promise((resolve, reject) => {
    if (!client || !client.connected) return reject(new Error('MQTT not connected'));
    client.publish(topic, String(message), { qos: 1 }, err => {
      if (err) return reject(err);
      console.log(`[MQTT] Published → ${topic}: ${message}`);
      resolve();
    });
  });
}

module.exports = { start, publish, isConnected: () => !!client && client.connected };