/**
 * @file routes/headcount.routes.js
 * @description Headcount roll-call and All Clear.
 *
 * Safety officers read the roll-call (joined with contact numbers), remove records, clear the list,
 * and declare All Clear (which also pushes a notification).
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const { dbAll, dbRun } = require('../config/db');
const { sendFCMNotification } = require('../config/fcm');
const { json } = require('../lib/http');
const { isAuthorized } = require('../middleware/auth');
const { recordAllClear } = require('../services/drill.service');

/**
 * ANY METHOD /api/pwa/headcount
 *
 * Access: GET: Building Safety Officer or Super Admin (buildingadmin+); other methods: Super Admin only (superadmin).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function getHeadcount(req, res, route) {
    const rows = await dbAll(`SELECT key, value FROM settings WHERE key LIKE 'headcount_%'`);
    const list = rows.map(r => {
      try { return JSON.parse(r.value); } catch { return null; }
    }).filter(Boolean);
    // Feature D: enrich each record with contact_number from the occupant registry (join by student_id)
    const occRows = await dbAll(`SELECT value FROM settings WHERE key LIKE 'occupant_%'`);
    const contactById = {};
    for (const o of occRows) {
      try {
        const occ = JSON.parse(o.value);
        const id  = String(occ.student_id || occ.id || '').trim();
        if (id) contactById[id] = occ.contact_number || occ.contact || '';
      } catch {}
    }
    for (const p of list) {
      if (!p.contact_number) {
        const c = contactById[String(p.student_id || '').trim()];
        if (c) p.contact_number = c;
      }
    }
    const safe  = list.filter(p => p.status === 'safe').length;
    const help  = list.filter(p => p.status === 'help').length;
    const total = list.length;
    return json(res, { total, safe, help, list });
}

/**
 * POST /api/pwa/allclear
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function sendAllClear(req, res, route) {
    const allclearAt = new Date().toISOString();
    const prev = await dbAll(`SELECT value FROM settings WHERE key = 'allclear_ts'`);
    await dbRun(
      `INSERT OR REPLACE INTO settings (key, value) VALUES ('allclear_ts', ?)`,
      [allclearAt]
    );
    const rows = await dbAll(`SELECT key, value FROM settings WHERE key LIKE 'headcount_%'`);
    // Drill history: keep the AGGREGATE roll call (counts only, RA 10173) before it is wiped below.
    try {
      const list = rows.map(r => { try { return JSON.parse(r.value); } catch { return null; } }).filter(Boolean);
      const reg = await dbAll(`SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'occupant_%'`);
      await recordAllClear({
        allclearAt, previousAllclear: prev[0] ? prev[0].value : null,
        responded: list.length,
        safe: list.filter(p => p.status === 'safe').length,
        help: list.filter(p => p.status === 'help').length,
        registeredTotal: reg[0] ? reg[0].n : 0,
      });
    } catch (e) { console.warn('[DRILL] All-Clear snapshot skipped:', e.message); }
    for (const r of rows) await dbRun(`DELETE FROM settings WHERE key = ?`, [r.key]);
    try {
      await sendFCMNotification(
        '✅ All Clear — Saint Benedict Hall',
        'The building has been declared safe. You may return to your area.',
        { mode: 'ALLCLEAR' }
      );
    } catch(e) { console.warn('[FCM] All Clear notify error:', e.message); }
    console.log('[PWA] All Clear sent');
    return json(res, { success: true });
}

/**
 * GET /api/pwa/allclear
 *
 * Access: Super Admin only (superadmin).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function getAllClear(req, res, route) {
    const rows = await dbAll(`SELECT value FROM settings WHERE key = 'allclear_ts'`);
    return json(res, { allclear: rows.length > 0, timestamp: rows[0]?.value || null });
}

/**
 * DELETE /api/pwa/headcount/:param  (except /api/pwa/headcount/clear)
 * remove ONE headcount record (admin only)
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200, 401, 404 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function deleteHeadcountRecord(req, res, route) {
    if (!(await isAuthorized(req))) return json(res, { error: 'Unauthorized' }, 401);
    const id  = decodeURIComponent(route.replace('/api/pwa/headcount/', ''));
    const key = `headcount_${id}`;
    const rows = await dbAll('SELECT key FROM settings WHERE key = ?', [key]);
    if (!rows.length) return json(res, { success: false, message: 'Record not found' }, 404);
    await dbRun('DELETE FROM settings WHERE key = ?', [key]);
    console.log(`[MANAGE] Headcount record removed: ${id}`);
    return json(res, { success: true });
}

/**
 * POST /api/pwa/headcount/clear
 * wipe ALL headcount, NO FCM (admin cleanup only)
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200, 401 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function clearHeadcount(req, res, route) {
    if (!(await isAuthorized(req))) return json(res, { error: 'Unauthorized' }, 401);
    const rows = await dbAll(`SELECT key FROM settings WHERE key LIKE 'headcount_%'`);
    for (const r of rows) await dbRun('DELETE FROM settings WHERE key = ?', [r.key]);
    console.log(`[MANAGE] Headcount cleared (${rows.length} records, no FCM)`);
    return json(res, { success: true, cleared: rows.length });
}

module.exports = [
  { method: '*', path: '/api/pwa/headcount', handler: getHeadcount },
  { method: 'POST', path: '/api/pwa/allclear', handler: sendAllClear },
  { method: 'GET', path: '/api/pwa/allclear', handler: getAllClear },
  { method: 'DELETE', prefix: '/api/pwa/headcount/', except: ['/api/pwa/headcount/clear'], handler: deleteHeadcountRecord },
  { method: 'POST', path: '/api/pwa/headcount/clear', handler: clearHeadcount },
];
