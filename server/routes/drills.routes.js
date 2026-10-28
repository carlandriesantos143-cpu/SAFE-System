/**
 * @file routes/drills.routes.js
 * @description Earthquake drill history (drill_log, services/drill.service.js), read-only.
 *
 * Exports a route table (see lib/router.js).
 */
const { json } = require('../lib/http');
const { listDrills } = require('../services/drill.service');

/**
 * GET /api/drills
 * → [{ id, started_at, ended_at, duration_s, source, initiated_by, allclear_at,
 *      responded, safe, help, registered_total, is_reconstructed }], newest first.
 * Times are ISO 8601 UTC. Headcount fields are aggregate counts only (RA 10173); null = not captured.
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+). Read-only: other methods → 405.
 * Responds: 200, 405 (JSON).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function getDrills(req, res, route) {
  if (req.method !== 'GET') return json(res, { error: 'Method not allowed' }, 405);
  const rows = await listDrills();
  return json(res, rows.map(r => ({ ...r, is_reconstructed: !!r.is_reconstructed })));
}

module.exports = [
  { method: '*', path: '/api/drills', handler: getDrills },
];
