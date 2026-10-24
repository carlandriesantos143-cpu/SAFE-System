/**
 * @file lib/router.js
 * @description Ordered route table for the native http server (an Express-style router without Express).
 *
 * Each route is an object:
 *   { method, path | prefix | pattern, except?, handler }
 *   - method  'GET' | 'POST' | 'PUT' | 'DELETE', or '*' for "any method" (several legacy routes such as
 *             /api/heartbeat and /api/cmd/* never checked the method, and that behavior is kept).
 *   - path    exact match:            route === path
 *   - prefix  starts-with match:      route.startsWith(prefix)   (used for "/:id" style routes)
 *   - pattern regular expression:     route.match(pattern)        (the match array is passed as params)
 *   - except  list of exact routes a prefix must NOT match (e.g. "/api/pwa/headcount/clear")
 *
 * Matching is first-match in table order, the same as the original if-chain in api.js.
 * No two routes in routes/index.js can match the same request, so the order only matters for readability.
 */

/**
 * Finds the first route that matches a request.
 * @param {object[]} table  Route table (see the file header for the entry shape).
 * @param {string}   method HTTP method of the request.
 * @param {string}   route  URL path without the query string.
 * @returns {{route: object, params: (RegExpMatchArray|null)}|null} The match, or null when nothing matches.
 */
function matchRoute(table, method, route) {
  for (const r of table) {
    if (r.method !== '*' && r.method !== method) continue;
    let params = null;
    if (r.path !== undefined) {
      if (route !== r.path) continue;
    } else if (r.prefix !== undefined) {
      if (!route.startsWith(r.prefix) || (r.except && r.except.includes(route))) continue;
    } else if (r.pattern) {
      params = route.match(r.pattern);
      if (!params) continue;
    } else continue;
    return { route: r, params };
  }
  return null;
}

module.exports = { matchRoute };
