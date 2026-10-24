/**
 * @file routes/events.routes.js
 * @description Earthquake event history.
 *
 * Event log and summary statistics recorded by mqtt-client.js from safe/alert/* messages.
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const { dbAll } = require('../config/db');
const { json } = require('../lib/http');

/**
 * ANY METHOD /api/events
 *
 * Access: Public for GET; admin session for other methods.
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function listEvents(req, res, route) {
    return json(res, await dbAll('SELECT * FROM earthquake_events ORDER BY timestamp DESC'));
}

/**
 * ANY METHOD /api/events/stats
 *
 * Access: Public for GET; admin session for other methods.
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function eventStats(req, res, route) {
    const [r] = await dbAll('SELECT COUNT(*) as total, MAX(peak_x) as mx, MAX(peak_y) as my, MAX(peak_z) as mz, AVG(duration_s) as avg_d FROM earthquake_events');
    if (r?.total) return json(res, { total: r.total, strongest_peak: Math.max(r.mx||0,r.my||0,r.mz||0).toFixed(2), avg_duration: (r.avg_d||0).toFixed(1) });
    return json(res, { total:0, strongest_peak:null, avg_duration:null });
}

module.exports = [
  { method: '*', path: '/api/events', handler: listEvents },
  { method: '*', path: '/api/events/stats', handler: eventStats },
];
