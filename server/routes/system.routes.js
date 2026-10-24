/**
 * @file routes/system.routes.js
 * @description Server health, live status and ESP32 telemetry.
 *
 * Read-only endpoints for the dashboard overview, the live waveform and the sensor diagnostics page.
 * Device-reported diagnostics are returned only while the node is reporting (no stale values shown as
 * live).
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const { dbAll, hasDb } = require('../config/db');
const { BROKER, BROKER_PORT } = require('../config/env');
const { json } = require('../lib/http');
const { getSettings, DIAG_STALE_MS, ageMs, isOnline } = require('../services/settings.service');

/**
 * ANY METHOD /api/heartbeat
 *
 * Access: Public: no admin session (occupant phones authenticate by device token where needed).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function heartbeat(req, res, route) {
    const online = await isOnline();
    return json(res, { ok: true, ts: new Date().toISOString(), db: hasDb(), online, uptime: process.uptime() });
}

/**
 * ANY METHOD /api/overview
 *
 * Access: Public for GET; admin session for other methods.
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function overview(req, res, route) {
    const latest   = (await dbAll('SELECT * FROM sensor_readings ORDER BY id DESC LIMIT 1'))[0] || null;
    const evtRow   = (await dbAll('SELECT COUNT(*) as total, MAX(timestamp) as last_ts FROM earthquake_events'))[0] || null;
    const lastEv   = (await dbAll('SELECT * FROM earthquake_events ORDER BY timestamp DESC LIMIT 1'))[0] || null;
    const online   = await isOnline();
    const settings = await getSettings();
    let lastPing   = null;
    if (latest) {
      const diff = Math.floor((Date.now() - new Date(latest.timestamp.replace(' ','T')).getTime()) / 1000);
      lastPing = diff < 60 ? `${diff}s ago` : diff < 3600 ? `${Math.floor(diff/60)}m ago`
               : diff < 86400 ? `${Math.floor(diff/3600)}h ago` : `${Math.floor(diff/86400)}d ago`;
    }
    return json(res, {
      sensor: { online, last_ping: lastPing, mode: latest?.mode||null, x: latest?.x_ms2??null, y: latest?.y_ms2??null, z: latest?.z_ms2??null, timestamp: latest?.timestamp||null },
      stats:  {
        total_events: evtRow?.total||0, last_event_date: evtRow?.last_ts||null,
        // ESP32 uptime from safe/system/heartbeat, extrapolated from when it was received; null if not live
        uptime: (online && settings.uptime && ageMs(settings.uptime_ts) !== null)
          ? parseInt(settings.uptime) + Math.floor(ageMs(settings.uptime_ts)/1000) : null,
        server_uptime: Math.floor(process.uptime()),
      },
      // A stale EARTHQUAKE row must never keep the alarm "active" after the node goes silent.
      alert:  { active: online && latest?.mode==='EARTHQUAKE', last_event: lastEv||null },
    });
}

/**
 * ANY METHOD /api/sensor/latest
 *
 * Access: GET: Building Safety Officer or Super Admin (buildingadmin+); other methods: Super Admin only (superadmin).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function latestReading(req, res, route) {
    const rows = await dbAll('SELECT * FROM sensor_readings ORDER BY id DESC LIMIT 1');
    return json(res, rows[0]||null);
}

/**
 * ANY METHOD /api/sensor/history:param
 *
 * Access: GET: Building Safety Officer or Super Admin (buildingadmin+); other methods: Super Admin only (superadmin).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function readingHistory(req, res, route) {
    const u    = new URL('http://x'+req.url);
    const secs = parseInt(u.searchParams.get('secs'));
    if (Number.isFinite(secs) && secs > 0) {
      // Time-window mode: every reading in the last N seconds (max 1 h), downsampled to ≤ maxPts
      const win    = Math.min(secs, 3600);
      const maxPts = Math.min(Math.max(parseInt(u.searchParams.get('points')) || 600, 60), 1200);
      const rows = await dbAll(
        "SELECT id, timestamp, x_ms2, y_ms2, z_ms2, mode FROM sensor_readings " +
        "WHERE timestamp >= datetime('now','localtime', ?) ORDER BY id ASC", [`-${win} seconds`]);
      if (rows.length <= maxPts) return json(res, rows);
      // keep the max-|value| sample per bucket so quake spikes are never averaged away
      const step = rows.length / maxPts, out = [];
      for (let i = 0; i < maxPts; i++) {
        const b = rows.slice(Math.floor(i*step), Math.floor((i+1)*step));
        out.push(b.reduce((m, r) => Math.max(Math.abs(r.x_ms2),Math.abs(r.y_ms2),Math.abs(r.z_ms2)) >
                                    Math.max(Math.abs(m.x_ms2),Math.abs(m.y_ms2),Math.abs(m.z_ms2)) ? r : m));
      }
      return json(res, out);
    }
    let limit = parseInt(u.searchParams.get('limit'));
    limit = Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 1800) : 60;
    const rows  = await dbAll('SELECT * FROM sensor_readings ORDER BY id DESC LIMIT ?', [limit]);
    return json(res, rows.reverse());
}

/**
 * ANY METHOD /api/diagnostics
 *
 * Access: GET: Building Safety Officer or Super Admin (buildingadmin+); other methods: Super Admin only (superadmin).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function diagnostics(req, res, route) {
    const s      = await getSettings();
    const online = await isOnline();
    const diagAge  = ageMs(s.diag_ts);
    const diagLive = online && diagAge !== null && diagAge < DIAG_STALE_MS;
    const upAge    = ageMs(s.uptime_ts);
    const int = v => { const n = parseInt(v); return Number.isFinite(n) ? n : null; };
    const flt = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
    // Device-reported fields are returned ONLY when the ESP32 sent them recently.
    // Otherwise null → UI shows "—" (no stale or invented values presented as live).
    const dv = v => diagLive ? (v ?? null) : null;
    return json(res, {
      online,
      diag_live:       diagLive,
      diag_age_s:      diagAge !== null ? Math.floor(diagAge/1000) : null,
      esp_ip:          dv(s.esp_ip || null),
      rssi:            dv(int(s.rssi)),
      free_heap:       dv(int(s.free_heap)),
      ssid:            dv(s.ssid || null),
      fw_version:      dv(s.fw_version || null),
      baseline_x:      dv(int(s.baseline_x)),
      baseline_y:      dv(int(s.baseline_y)),
      baseline_z:      dv(int(s.baseline_z)),
      cal_samples:     dv(int(s.cal_samples)),
      i2c_errors:      dv(int(s.i2c_errors)),
      devid:           dv(s.devid || null),
      // uptime comes from the 5 s heartbeat, which current firmware already publishes
      uptime:          (online && int(s.uptime) !== null && upAge !== null)
                         ? int(s.uptime) + Math.floor(upAge/1000) : null,
      last_heartbeat_s: upAge !== null ? Math.floor(upAge/1000) : null,
      // configured values (what the server last sent to the node)
      threshold:       flt(s.threshold),
      sustained_shake: int(s.sustained_shake),
      alert_duration:  int(s.alert_duration),
      broker_ip:       BROKER,                 // the broker this server actually uses
      mqtt_port:       String(BROKER_PORT),
      node_id:         s.node_id || null,
    });
}

module.exports = [
  { method: '*', path: '/api/heartbeat', handler: heartbeat },
  { method: '*', path: '/api/overview', handler: overview },
  { method: '*', path: '/api/sensor/latest', handler: latestReading },
  { method: '*', prefix: '/api/sensor/history', handler: readingHistory },
  { method: '*', path: '/api/diagnostics', handler: diagnostics },
];
