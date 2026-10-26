/**
 * @file routes/manage.routes.js
 * @description Building information, emergency contacts and floor plans.
 *
 * Read publicly by the PWA (GET), changed by Building Safety Officers. Only a Super Admin may rename
 * the building.
 *
 * Exports a route table (see lib/router.js). Every write is validated here before it reaches the
 * `settings` table (same keys and stored field names as before):
 *   building_info          { name ≤80, address ≤160, drrmo ≤160, assembly ≤160, updated_at (set by the server) }
 *   contacts               [{ id, name ≤60, number (PH number / hotline), type, icon, description? }] (≤30)
 *   floorplan_<floor>      data:image/(png|jpeg|webp);base64,…  (≤2 MB decoded, signature checked)
 *   floorplan_ver_<floor>  ISO timestamp (cache-busting stamp read by safe-alert/js/pages/exit.js)
 * Bad input is answered 400 { success:false, error }, an unknown floor 404, an oversized body 413.
 */
const { dbAll, dbRun } = require('../config/db');
const { json, readBody } = require('../lib/http');
const { textField, normContactNumber, CONTACT_NUMBER_MSG } = require('../lib/sanitize');
const { loadBuildingName, BUILDING_DEFAULT } = require('../services/occupant.service');

// ── Limits ────────────────────────────────────────────────────────────────
const BUILDING_BODY_LIMIT = 16 * 1024;               // bytes
const CONTACTS_BODY_LIMIT = 64 * 1024;               // bytes (30 contacts is ~6 KB)
const BUILDING_FIELDS = {                            // key → [max length, label used in error messages]
  name:     [80,  'Building name'],
  address:  [160, 'Address'],
  drrmo:    [160, 'Safety Office / Security Post location'],
  assembly: [160, 'Assembly area'],
};
const MAX_CONTACTS   = 30;
const CONTACT_TYPES  = new Set(['national', 'building']);
// Same list as ICONS in dashboard/js/pages/manage/manage-common.js and IC_COLOR in safe-alert/js/pages/emergency.js.
const CONTACT_ICONS  = new Set(['alert-triangle', 'heart', 'flame', 'building-2', 'shield', 'phone', 'user', 'map-pin', 'activity', 'bell']);

const FLOORPLAN_PREFIX = '/api/manage/floorplan/';
const FLOOR_KEYS       = new Set(['ground', '2nd', '3rd', '4th', '5th']);   // same keys as FLOORS in the dashboard and exit.js
const MAX_IMAGE_BYTES  = 2 * 1024 * 1024;                                  // 2 MB decoded image
const MAX_IMAGE_B64    = 4 * Math.ceil(MAX_IMAGE_BYTES / 3);               // 2,796,204 Base64 characters
const FLOORPLAN_BODY_LIMIT = MAX_IMAGE_B64 + 4096;                         // + data-URL prefix and JSON wrapper
const IMAGE_PREFIX_RX  = /^data:image\/(png|jpeg|webp);base64,/;
const BASE64_RX        = /^[A-Za-z0-9+/]+={0,2}$/;
const IMAGE_SIGNATURE  = {                                                 // first bytes of each accepted format
  png:  h => h.length >= 4 && h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4E && h[3] === 0x47,
  jpeg: h => h.length >= 3 && h[0] === 0xFF && h[1] === 0xD8 && h[2] === 0xFF,
  webp: h => h.length >= 12 && h.toString('ascii', 0, 4) === 'RIFF' && h.toString('ascii', 8, 12) === 'WEBP',
};

// ── Helpers ───────────────────────────────────────────────────────────────
const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);

/** Answers 400 { success:false, error } (plus any extra fields). */
const badRequest = (res, error, extra = {}) => json(res, { success: false, error, ...extra }, 400);

/**
 * Reads and parses a JSON body under a size limit.
 * @param {import('http').IncomingMessage} req
 * @param {number} limit Bytes; a larger body rejects with 413 (answered by middleware/error-handler.js).
 * @returns {Promise<*>} The parsed value, or undefined when the body is empty or not valid JSON.
 */
async function parseJsonBody(req, limit) {
  const raw = await readBody(req, limit);
  try { return JSON.parse(raw); } catch { return undefined; }
}

/** @returns {Promise<string>} The building name currently stored (BUILDING_DEFAULT when none). */
async function storedBuildingName() {
  try {
    const cur = await dbAll("SELECT value FROM settings WHERE key='building_info'");
    if (cur[0]?.value) return JSON.parse(cur[0].value).name || BUILDING_DEFAULT;
  } catch {}
  return BUILDING_DEFAULT;
}

/**
 * Floor key from the route, or null when it is not one of the five building floors.
 * @param {string} route
 * @returns {string|null}
 */
function floorOf(route) {
  let f;
  try { f = decodeURIComponent(route.slice(FLOORPLAN_PREFIX.length)); } catch { return null; }
  return FLOOR_KEYS.has(f) ? f : null;
}

/**
 * Validates a floor-plan data URL: PNG / JPEG / WebP, well-formed Base64, ≤2 MB decoded,
 * and file contents that match the declared type.
 * @param {*} image
 * @returns {{value: string}|{error: string, status: number}}
 */
function checkFloorImage(image) {
  if (typeof image !== 'string' || !image) return { error: 'No image provided', status: 400 };
  const m = IMAGE_PREFIX_RX.exec(image);
  if (!m) return { error: 'Only PNG, JPEG or WebP images are accepted.', status: 400 };
  const b64 = image.slice(m[0].length);
  if (b64.length > MAX_IMAGE_B64) return { error: 'Image is larger than 2 MB.', status: 413 };
  if (!b64 || b64.length % 4 !== 0 || !BASE64_RX.test(b64)) return { error: 'Image data is not valid Base64.', status: 400 };
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  if ((b64.length / 4) * 3 - pad > MAX_IMAGE_BYTES) return { error: 'Image is larger than 2 MB.', status: 413 };
  if (!IMAGE_SIGNATURE[m[1]](Buffer.from(b64.slice(0, 24), 'base64'))) {
    return { error: 'The file contents do not match the declared image type.', status: 400 };
  }
  return { value: image };
}

// ── Building ──────────────────────────────────────────────────────────────
/**
 * GET /api/manage/building
 *
 * Access: Public for GET (non-PII read used by the PWA); other methods need an admin session.
 * Responds: 200 (JSON).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function getBuilding(req, res, route) {
    const rows = await dbAll("SELECT value FROM settings WHERE key='building_info'");
    let info = null;
    try { info = rows[0]?.value ? JSON.parse(rows[0].value) : null; } catch { info = null; }
    if (!isPlainObject(info)) info = {
      name:     BUILDING_DEFAULT,
      address:  '',
      drrmo:    '',      // must be set by an admin in Manage — never invent a location
      assembly: '',
    };
    return json(res, info);
}

/**
 * POST /api/manage/building
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+). Only a Super Admin may change `name`.
 * Body: { name, address, drrmo, assembly } (strings; unknown keys are dropped).
 * Stores `updated_at` (server time, ISO 8601) so Manage can show when the record was last saved.
 * Responds: 200 { success:true }, 400 invalid JSON / field, 413 body over 16 KB.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function saveBuilding(req, res, route) {
    const body = await parseJsonBody(req, BUILDING_BODY_LIMIT);
    if (!isPlainObject(body)) return badRequest(res, 'Invalid JSON: expected an object with name, address, drrmo and assembly.');
    const isSuper = req.session?.role === 'superadmin';
    const clean = {};
    for (const [key, [max, label]] of Object.entries(BUILDING_FIELDS)) {
      if (key === 'name' && !isSuper) continue;          // set from the stored value below
      const f = textField(body[key], max);
      if (f.error) return badRequest(res, `${label} ${f.error}.`, { field: key });
      clean[key] = f.value;
    }
    // Building-name integrity: only a Super Admin may rename the building. A Building Safety Officer
    // can still update the address, safety-office and assembly-area fields.
    if (!isSuper) clean.name = await storedBuildingName();
    else if (!clean.name) return badRequest(res, 'Building name is required.', { field: 'name' });
    const updatedAt = new Date().toISOString();
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES ('building_info',?)",
      [JSON.stringify({ name: clean.name, address: clean.address, drrmo: clean.drrmo, assembly: clean.assembly,
                        updated_at: updatedAt })]);
    await loadBuildingName();                          // the PWA form and new records use the new name
    return json(res, { success: true, updated_at: updatedAt });
}

// ── Emergency contacts ────────────────────────────────────────────────────
/**
 * GET /api/manage/contacts
 *
 * Access: Public for GET (non-PII read used by the PWA); other methods need an admin session.
 * Responds: 200 (JSON array).
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function getContacts(req, res, route) {
    const rows = await dbAll("SELECT value FROM settings WHERE key='contacts'");
    let contacts = null;
    try { contacts = rows[0]?.value ? JSON.parse(rows[0].value) : null; } catch { contacts = null; }
    if (!Array.isArray(contacts)) contacts = [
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
 * Body: the full contact list (replaces the stored list; array order is the display order).
 *   [{ id?, name, number, type: 'national'|'building', icon?, description? }], at most 30 items.
 * Responds: 200 { success:true }, 400 { error, index } for the first invalid contact, 413 body over 64 KB.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function saveContacts(req, res, route) {
    const body = await parseJsonBody(req, CONTACTS_BODY_LIMIT);
    if (!Array.isArray(body)) return badRequest(res, 'Invalid JSON: expected a list of contacts.');
    if (body.length > MAX_CONTACTS) return badRequest(res, `At most ${MAX_CONTACTS} contacts can be saved.`);
    const out = [];
    const usedIds = new Set();
    for (let i = 0; i < body.length; i++) {
      const c = body[i];
      const at = `Contact ${i + 1}`;
      if (!isPlainObject(c)) return badRequest(res, `${at}: invalid entry.`, { index: i });
      const name = textField(c.name, 60);
      if (name.error || !name.value) return badRequest(res, `${at}: a name of 1 to 60 characters is required.`, { index: i, field: 'name' });
      const number = normContactNumber(c.number);
      if (!number) return badRequest(res, `${at} (${name.value}): ${CONTACT_NUMBER_MSG}`, { index: i, field: 'number' });
      if (!CONTACT_TYPES.has(c.type)) return badRequest(res, `${at} (${name.value}): type must be "national" or "building".`, { index: i, field: 'type' });
      const icon = c.icon === undefined || c.icon === null || c.icon === '' ? 'phone' : c.icon;
      if (!CONTACT_ICONS.has(icon)) return badRequest(res, `${at} (${name.value}): unknown icon.`, { index: i, field: 'icon' });
      const desc = textField(c.description, 80);
      if (desc.error) return badRequest(res, `${at} (${name.value}): description ${desc.error}.`, { index: i, field: 'description' });
      const id = Number.isInteger(c.id) && c.id > 0 && !usedIds.has(c.id) ? c.id : null;
      if (id) usedIds.add(id);
      const item = { id, name: name.value, number, type: c.type, icon };
      if (desc.value) item.description = desc.value;
      out.push(item);
    }
    let next = usedIds.size ? Math.max(...usedIds) + 1 : 1;    // fill in missing / duplicate ids
    for (const item of out) if (!item.id) item.id = next++;
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES ('contacts',?)",
      [JSON.stringify(out)]);
    return json(res, { success: true });
}

// ── Floor plans ───────────────────────────────────────────────────────────
/**
 * GET /api/manage/floorplan/:floor   (floor: ground | 2nd | 3rd | 4th | 5th)
 *
 * Access: Public for GET (non-PII read used by the PWA); other methods need an admin session.
 * Responds: 200 { image, updated_at }, 404 unknown floor.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function getFloorPlan(req, res, route) {
    const floor = floorOf(route);
    if (!floor) return json(res, { error: 'Unknown floor' }, 404, { 'Cache-Control': 'no-store' });
    const rows  = await dbAll("SELECT key, value FROM settings WHERE key IN (?, ?)", [`floorplan_${floor}`, `floorplan_ver_${floor}`]);
    const img = rows.find(r => r.key === `floorplan_${floor}`)?.value || null;
    const ver = rows.find(r => r.key === `floorplan_ver_${floor}`)?.value || null;
    // Never let a browser/CDN keep a stale plan: the PWA's service worker handles the offline copy.
    return json(res, { image: img, updated_at: img ? ver : null }, 200, { 'Cache-Control': 'no-store' });
}

/**
 * POST /api/manage/floorplan/:floor
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Body: { image: "data:image/(png|jpeg|webp);base64,…" } (≤2 MB decoded).
 * Responds: 200 { success:true }, 400 invalid JSON / image, 404 unknown floor, 413 image or body too large.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function saveFloorPlan(req, res, route) {
    const floor = floorOf(route);
    if (!floor) { req.resume(); return json(res, { success: false, error: 'Unknown floor' }, 404); }
    const body  = await parseJsonBody(req, FLOORPLAN_BODY_LIMIT);
    if (!isPlainObject(body)) return badRequest(res, 'Invalid JSON: expected { image }.');
    const img = checkFloorImage(body.image);
    if (img.error) return json(res, { success: false, error: img.error }, img.status);
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)",
      [`floorplan_${floor}`, img.value]);
    await dbRun("INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)",
      [`floorplan_ver_${floor}`, new Date().toISOString()]);   // version stamp for cache busting
    console.log(`[MANAGE] Floor plan saved: ${floor}`);
    return json(res, { success: true });
}

/**
 * DELETE /api/manage/floorplan/:floor
 *
 * Access: Building Safety Officer or Super Admin (buildingadmin+).
 * Responds: 200 { success:true }, 404 unknown floor.
 *
 * @param {import('http').IncomingMessage} req  Request (req.session is set by middleware/gate.js for admin routes).
 * @param {import('http').ServerResponse}  res
 * @param {string} route  URL path without the query string.
 * @returns {Promise<void>}
 */
async function deleteFloorPlan(req, res, route) {
    const floor = floorOf(route);
    if (!floor) return json(res, { success: false, error: 'Unknown floor' }, 404);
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
