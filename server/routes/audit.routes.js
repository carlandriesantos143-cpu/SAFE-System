/**
 * @file routes/audit.routes.js
 * @description Accountability trail export and on-demand retention purge (Super Admin).
 *
 * The audit log is returned as JSON or as a CSV download. The purge applies the RA 10173 retention
 * windows immediately.
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const { dbAll } = require('../config/db');
const { json } = require('../lib/http');
const { purgeRetention, RETENTION } = require('../services/retention.service');

/**
 * GET /api/audit-log
 * accountability trail (superadmin)
 *
 * Access: Super Admin only (superadmin).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function auditLog(req, res, route) {
    const u = new URL('http://x' + req.url);
    const limit = Math.min(parseInt(u.searchParams.get('limit') || '200', 10) || 200, 5000);
    const rows = await dbAll("SELECT ts,username,role,action,route,method,ip,detail FROM audit_log ORDER BY id DESC LIMIT ?", [limit]);
    if ((u.searchParams.get('format') || '') === 'csv') {
      const esc = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
      const csv = ['timestamp,username,role,action,route,method,ip,detail',
        ...rows.map(r => [r.ts, r.username, r.role, r.action, r.route, r.method, r.ip, r.detail].map(esc).join(','))].join('\n');
      res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="safe_audit_log.csv"', 'Access-Control-Allow-Origin': '*' });
      return res.end('\uFEFF' + csv);
    }
    return json(res, { total: rows.length, entries: rows });
}

/**
 * POST /api/admin/purge
 * run the DPA retention purge on demand (superadmin)
 *
 * Access: Super Admin only (superadmin).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function runPurge(req, res, route) {
    const purged = await purgeRetention('manual:' + ((req.session && req.session.user) || '?'));
    return json(res, { success: true, purged, retention: RETENTION });
}

module.exports = [
  { method: 'GET', path: '/api/audit-log', handler: auditLog },
  { method: 'POST', path: '/api/admin/purge', handler: runPurge },
];
