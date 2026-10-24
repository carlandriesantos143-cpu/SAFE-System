/**
 * @file routes/manage.routes.js
 * @description Building information, emergency contacts and floor plans.
 *
 * Read publicly by the PWA (GET), changed by Building Safety Officers. Only a Super Admin may rename
 * the building.
 *
 * Exports a route table (see lib/router.js). Handler bodies are unchanged from the original server/api.js.
 */
const { dbAll, dbRun } = require('../config/db');
const { json, readBody } = require('../lib/http');
const { loadBuildingName } = require('../services/occupant.service');

/**
 * GET /api/manage/building
 *
 * Access: Public for GET (non-PII read used by the PWA); other methods need an admin session.
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function getBuilding(req, res, route) {
    const rows = await dbAll("SELECT value FROM settings WHERE key='building_info'");
    const info = rows[0]?.value ? JSON.parse(rows[0].value) : {
      name:     'Saint Benedict Hall',
      address:  '',
      drrmo:    '',      // must be set by an admin in Manage — never invent a location
      assembly: '',
    };
    return json(res, info);
}

/**
 * POST /api/manage/building
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200 (JSON unless noted above).
 * Edge case: a malformed JSON body throws and is answered 500 { error } by middleware/error-handler.js.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function saveBuilding(req, res, route) {
    const body = JSON.parse(await readBody(req));
    // Building-name integrity: only a Super Admin may rename the building. A Building Safety Officer
    // can still update the address, safety-office and assembly-area fields.
    if (!req.session || req.session.role !== 'superadmin') {
      const cur = await dbAll("SELECT value FROM settings WHERE key='building_info'");
      let curName = 'Saint Benedict Hall';
      try { if (cur[0]?.value) curName = JSON.parse(cur[0].value).name || curName; } catch {}
      body.name = curName;
    }
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES ('building_info',?)",
      [JSON.stringify(body)]);
    await loadBuildingName();                          // the PWA form and new records use the new name
    return json(res, { success: true });
}

/**
 * GET /api/manage/contacts
 *
 * Access: Public for GET (non-PII read used by the PWA); other methods need an admin session.
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function getContacts(req, res, route) {
    const rows = await dbAll("SELECT value FROM settings WHERE key='contacts'");
    const contacts = rows[0]?.value ? JSON.parse(rows[0].value) : [
      // Only the national emergency hotline is safe to assume. Building / DRRMO numbers
      // must be entered by an admin in Manage — a placeholder number here could be dialled in a real emergency.
      { id:1, name:'National Emergency Hotline', number:'911', type:'national', icon:'alert-triangle' },
    ];
    return json(res, contacts);
}

/**
 * POST /api/manage/contacts
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200 (JSON unless noted above).
 * Edge case: a malformed JSON body throws and is answered 500 { error } by middleware/error-handler.js.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function saveContacts(req, res, route) {
    const body = JSON.parse(await readBody(req));
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES ('contacts',?)",
      [JSON.stringify(body)]);
    return json(res, { success: true });
}

/**
 * GET /api/manage/floorplan/:param
 *
 * Access: Public for GET (non-PII read used by the PWA); other methods need an admin session.
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function getFloorPlan(req, res, route) {
    const floor = route.replace('/api/manage/floorplan/', '');
    const rows  = await dbAll("SELECT key, value FROM settings WHERE key IN (?, ?)", [`floorplan_${floor}`, `floorplan_ver_${floor}`]);
    const img = rows.find(r => r.key === `floorplan_${floor}`)?.value || null;
    const ver = rows.find(r => r.key === `floorplan_ver_${floor}`)?.value || null;
    // Never let a browser/CDN keep a stale plan: the PWA's service worker handles the offline copy.
    return json(res, { image: img, updated_at: img ? ver : null }, 200, { 'Cache-Control': 'no-store' });
}

/**
 * POST /api/manage/floorplan/:param
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200, 400 (JSON unless noted above).
 * Edge case: a malformed JSON body throws and is answered 500 { error } by middleware/error-handler.js.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function saveFloorPlan(req, res, route) {
    const floor = route.replace('/api/manage/floorplan/', '');
    const body  = JSON.parse(await readBody(req));
    if (!body.image) return json(res, { success: false, message: 'No image provided' }, 400);
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)",
      [`floorplan_${floor}`, body.image]);
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)",
      [`floorplan_ver_${floor}`, new Date().toISOString()]);   // version stamp for cache busting
    console.log(`[MANAGE] Floor plan saved: ${floor}`);
    return json(res, { success: true });
}

/**
 * DELETE /api/manage/floorplan/:param
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200 (JSON unless noted above).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function deleteFloorPlan(req, res, route) {
    const floor = route.replace('/api/manage/floorplan/', '');
    await dbRun('DELETE FROM settings WHERE key IN (?, ?)', [`floorplan_${floor}`, `floorplan_ver_${floor}`]);
    console.log(`[MANAGE] Floor plan removed: ${floor}`);
    return json(res, { success: true });
}

module.exports = [
  { method: 'GET', path: '/api/manage/building', handler: getBuilding },
  { method: 'POST', path: '/api/manage/building', handler: saveBuilding },
  { method: 'GET', path: '/api/manage/contacts', handler: getContacts },
  { method: 'POST', path: '/api/manage/contacts', handler: saveContacts },
  { method: 'GET', prefix: '/api/manage/floorplan/', handler: getFloorPlan },
  { method: 'POST', prefix: '/api/manage/floorplan/', handler: saveFloorPlan },
  { method: 'DELETE', prefix: '/api/manage/floorplan/', handler: deleteFloorPlan },
];
