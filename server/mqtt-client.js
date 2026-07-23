// server/mqtt-client.js
// SAFE System — native MQTT ingest (kapalit ng Node-RED flows)
// Faithful port ng 7 function nodes.

require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const mqtt = require('mqtt');
const http = require('http');

// ── Config (galing .env — naka-GitHub ang repo, huwag i-hardcode) ──
const BROKER_URL = process.env.MQTT_URL  || 'mqtts://YOUR-CLUSTER.s1.eu.hivemq.cloud:8883';
const MQTT_USER  = process.env.MQTT_USER || '';
const MQTT_PASS  = process.env.MQTT_PASS || '';
const API_PORT   = parseInt(process.env.PORT || '8080', 10);
const DRY_RUN    = process.env.SAFE_DRY_RUN === '1'; // Phase 2: log lang, walang DB write / FCM

let client = null;
let _dbRun = null;

// Node-RED global state -> module state
const axis = { x: null, y: null, z: null };
let currentMode  = 'MONITORING';
let currentAlert = '';
let lastQuakeFcm = 0;
const QUAKE_FCM_COOLDOWN_MS = 60000;   // 60s

function start({ dbRun }) {
  _dbRun = dbRun;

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

async function route(topic, payload) {
  if (topic.startsWith('safe/sensor/'))    return onSensor(topic, payload);       // Parse Sensor
  if (topic === 'safe/alert/event')        return onEvent(payload);               // Parse Event + Format FCM
  if (topic.startsWith('safe/alert/'))     { currentAlert = payload; return; }    // Parse Alert (store lang)
  if (topic === 'safe/system/diagnostics') return onDiagnostics(payload);         // Parse Diagnostics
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
  if      (part === 'x_axis') axis.x = parseFloat(payload);
  else if (part === 'y_axis') axis.y = parseFloat(payload);
  else if (part === 'z_axis') axis.z = parseFloat(payload);
  else return;

  if (part !== 'z_axis') return;

  await run(
    "INSERT INTO sensor_readings (timestamp, x_ms2, y_ms2, z_ms2, mode) " +
    "VALUES (datetime('now','localtime'), ?, ?, ?, ?)",
    [axis.x || 0, axis.y || 0, axis.z || 0, currentMode],
    'sensor_readings'
  );
}

// ── Parse Event (+ FCM) ──
async function onEvent(payload) {
  let e; try { e = JSON.parse(payload); } catch { return; }

  const px = e.peak_x ?? e.x ?? 0;
  const py = e.peak_y ?? e.y ?? 0;
  const pz = e.peak_z ?? e.z ?? 0;
  const dur = e.duration_s ?? 5.0;
  const evnum = e.event ?? 0;

  await run(
    "INSERT INTO earthquake_events (timestamp, peak_x, peak_y, peak_z, duration_s, event_num) " +
    "VALUES (datetime('now','localtime'), ?, ?, ?, ?, ?)",
    [px, py, pz, dur, evnum],
    'earthquake_events'
  );

  // Format FCM Payload -> POST { peak:"1.23" }
  const peak = Math.max(Math.abs(px), Math.abs(py), Math.abs(pz)).toFixed(2);
  console.log(`[EVENT] #${evnum} — peak ${peak} m/s², ${dur}s`);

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
async function onMode(payload) {
  const newMode = payload.trim();
  const changed = newMode !== lastMode;
  lastMode    = newMode;
  currentMode = newMode;                    // Store Mode
  if (DRY_RUN) { if (changed) console.log('[DRY] mode changed →', newMode); return; }
  // Filter Drill Mode -> POST { peak:"0.00", mode:"DRILL" } — sa PAGBABAGO lang
  if (newMode === 'DRILL' && changed) {
    postFcm({ peak: '0.00', mode: 'DRILL' }).catch(err => console.error('[FCM] drill failed:', err.message));
  }
}

// ── Parse Diagnostics ── (faithful: kasama threshold + confirm_samples)
async function onDiagnostics(payload) {
  let d; try { d = JSON.parse(payload); } catch { return; }
  const rows = [
    ['esp_ip',          d.ip   || ''],
    ['rssi',            d.rssi ?? 0],
    ['free_heap',       d.heap ?? 0],
    ['uptime',          d.uptime ?? 0],
    ['fw_version',      d.fw   || 'v1.2'],
    ['threshold',       d.threshold ?? 1.5],
    ['confirm_samples', d.confirm_samples ?? 3],
  ];
  for (const [k, v] of rows) await put(k, v);
}

// ── FCM via internal POST (eksaktong ginawa ng Node-RED http nodes) ──
function postFcm(body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: API_PORT, path: '/api/fcm/notify', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    }, res => { res.resume(); res.on('end', resolve); });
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