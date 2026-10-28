/**
 * @file middleware/rbac.js
 * @description Role-based access control for the two admin tiers.
 *
 * buildingadmin = Building Safety Officer / Security, superadmin = Super Admin. The third tier
 * (Occupant) never has a session: occupant routes are public and checked by device token instead.
 * Any admin route not listed in requiredRole() needs superadmin (fail closed).
 */
const ROLE_RANK = { buildingadmin: 1, superadmin: 2 };

/**
 * True when `role` is at least `min` (unknown roles never pass).
 * @param {string} role Role of the signed-in admin.
 * @param {string} min  Minimum role the route needs.
 * @returns {boolean}
 */
const roleAtLeast = (role, min) => (ROLE_RANK[role] || 0) >= (ROLE_RANK[min] || 99);

/**
 * Minimum role for a route + method. The first matching rule wins.
 * @param {string} route  URL path without the query string.
 * @param {string} method HTTP method.
 * @returns {'buildingadmin'|'superadmin'} 'superadmin' when no rule matches.
 */
function requiredRole(route, method) {
  const rules = [
    [/^\/api\/pwa\/headcount$/,        'GET',    'buildingadmin'],
    [/^\/api\/pwa\/occupants$/,        'GET',    'buildingadmin'],
    [/^\/api\/pwa\/occupant\//,        'DELETE', 'buildingadmin'],
    [/^\/api\/pwa\/occupant$/,         'POST',   'buildingadmin'],   // add occupant + issue access code
    [/^\/api\/admin\/auth-mode$/,      'POST',   'superadmin'],
    [/^\/api\/pwa\/headcount\/clear$/, 'POST',   'buildingadmin'],
    [/^\/api\/pwa\/headcount\//,       'DELETE', 'buildingadmin'],
    [/^\/api\/pwa\/allclear$/,         'POST',   'buildingadmin'],
    [/^\/api\/cmd\/drill$/,            'POST',   'buildingadmin'],
    [/^\/api\/manage\//,               null,     'buildingadmin'],
    [/^\/api\/fcm\/notify$/,           'POST',   'buildingadmin'],
    [/^\/api\/(overview|events|diagnostics|settings)$/, 'GET', 'buildingadmin'],
    [/^\/api\/events\/stats$/,         'GET',    'buildingadmin'],
    [/^\/api\/drills$/,                'GET',    'buildingadmin'],   // drill history (read-only)
    [/^\/api\/sensor\/(latest|history)$/, 'GET',  'buildingadmin'],   // telemetry for DRRMO (was falling through to superadmin)
    [/^\/api\/settings$/,              'POST',   'superadmin'],
    [/^\/api\/cmd\/(calibrate|restart|wifi_reset)$/, 'POST', 'superadmin'],
    [/^\/api\/auth\/profile\/password$/, 'PUT', 'buildingadmin'],   // self-service: every signed-in admin
    [/^\/api\/auth\/(change|users)/,   null,     'superadmin'],
    [/^\/api\/audit-log$/,             'GET',    'superadmin'],
    [/^\/api\/admin\/purge$/,          'POST',   'superadmin'],
  ];
  for (const [rx, m, role] of rules) if (rx.test(route) && (!m || m === method)) return role;
  return 'superadmin';
}

module.exports = { ROLE_RANK, roleAtLeast, requiredRole };
