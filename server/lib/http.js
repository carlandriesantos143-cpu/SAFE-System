/**
 * @file lib/http.js
 * @description Small response/request helpers on top of Node's native http module
 *              (the server intentionally does not use Express).
 */
const fs   = require('fs');
const path = require('path');

/**
 * Writes a JSON response with the CORS headers the dashboard and PWA expect.
 * @param {import('http').ServerResponse} res
 * @param {*}      data           Value serialized with JSON.stringify.
 * @param {number} [status=200]   HTTP status code.
 * @param {object} [extraHeaders] Extra headers, e.g. { 'Cache-Control': 'no-store' }.
 * @returns {void}
 */
function json(res, data, status=200, extraHeaders={}) {
  res.writeHead(status, {
    ...extraHeaders,
    'Content-Type':'application/json',
    'Access-Control-Allow-Origin':'*',
    'Access-Control-Allow-Methods':'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers':'Content-Type,x-safe-token,x-device-token',
  });
  res.end(JSON.stringify(data));
}

/**
 * Serves a file from inside a web root (dashboard/ or safe-alert/).
 * Blocks path traversal ("/../server/.env"), dotfiles and *.bak* files with 404.
 * Supports extensionless Clean URLs by resolving pathless routes to their .html file.
 * @param {import('http').ServerResponse} res
 * @param {string} baseDir Absolute web-root directory.
 * @param {string} rel     Requested path relative to the web root (URL-encoded).
 * @returns {void} 400 for a malformed URL encoding, 404 when blocked or missing.
 */
// Path-traversal guard (audit 3): "/safe-alert/../server/.env" or "/../safe_data.db" used to be served
// straight from disk (MQTT creds, Firebase key, DB with PII). Only files INSIDE the web root are served.
function serveStatic(res, baseDir, rel) {
  let decoded;
  try { decoded = decodeURIComponent(rel); } catch { res.writeHead(400); return res.end('Bad request'); }
  const base = path.resolve(baseDir);
  let fp = path.resolve(base, '.' + path.sep + decoded);
  if (fp !== base && !fp.startsWith(base + path.sep)) { res.writeHead(404); return res.end('Not found'); }
  if (/(^|[\\/])\./.test(path.relative(base, fp))) { res.writeHead(404); return res.end('Not found'); }  // no dotfiles (.env, .bak-*)
  if (/\.bak[^\\/]*$/i.test(fp)) { res.writeHead(404); return res.end('Not found'); }                      // never serve backups
  if (!path.extname(fp)) fp += '.html';                                                                     // Clean URL -> .html
  return serveFile(res, fp);
}

/**
 * Streams one file with its MIME type and cache policy.
 * HTML/JS/CSS are always revalidated (no-cache), the service worker is never stored, images cache for 1 day.
 * @param {import('http').ServerResponse} res
 * @param {string} fp Absolute file path.
 * @returns {void} 404 when the file cannot be read.
 */
function serveFile(res, fp) {
  const ext = path.extname(fp);
  const mime = {
    '.html':'text/html',
    '.css':'text/css',
    '.js':'application/javascript',
    '.png':'image/png',
    '.svg':'image/svg+xml',
    '.json':'application/json',
    '.ico':'image/x-icon',
  }[ext] || 'text/plain';
  // Cache policy: never let Cloudflare or the browser pin a stale service worker,
  // HTML, JS or CSS — always revalidate so code updates take effect immediately.
  // Images can be cached for a day.
  let cache = 'no-cache';
  if (fp.endsWith('firebase-messaging-sw.js')) cache = 'no-cache, no-store, must-revalidate';
  else if (ext === '.png' || ext === '.ico' || ext === '.svg') cache = 'public, max-age=86400';
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, {'Content-Type':mime, 'Cache-Control':cache});
    res.end(data);
  });
}

// Body-size ceilings in bytes. Every route gets DEFAULT_BODY_LIMIT; a route that takes a larger payload
// (floor plan images) passes its own limit. A body over the limit is answered 413 by middleware/error-handler.js.
const DEFAULT_BODY_LIMIT = 1024 * 1024;   // 1 MB: well above any JSON form the API accepts

/**
 * Creates an Error that carries the HTTP status the API should answer with (read by middleware/error-handler.js).
 * @param {number} status  HTTP status code (4xx).
 * @param {string} message Message returned as { error }.
 * @returns {Error & {status: number}}
 */
function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

/**
 * Collects the raw request body, up to `limit` bytes.
 * Rejects with httpError(413) as soon as the declared Content-Length or the received bytes exceed the limit;
 * the rest of the upload is drained and discarded, never buffered.
 * @param {import('http').IncomingMessage} req
 * @param {number} [limit=DEFAULT_BODY_LIMIT] Maximum body size in bytes.
 * @returns {Promise<string>} The body as UTF-8 text ('' when empty).
 */
function readBody(req, limit = DEFAULT_BODY_LIMIT) {
  return new Promise((ok, fail) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();                                    // drain without buffering
      return fail(httpError(413, 'Payload too large'));
    }
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', d => {
      if (done) return;                                // already rejected: discard the rest
      size += d.length;
      if (size > limit) {
        done = true;
        chunks.length = 0;
        return fail(httpError(413, 'Payload too large'));
      }
      chunks.push(d);
    });
    req.on('end', () => { if (!done) { done = true; ok(Buffer.concat(chunks).toString('utf8')); } });
    req.on('error', err => { if (!done) { done = true; fail(err); } });
  });
}

/**
 * Reads the body as a JSON object.
 * @param {import('http').IncomingMessage} req
 * @param {number} [limit=DEFAULT_BODY_LIMIT] Maximum body size in bytes (413 above it).
 * @returns {Promise<object|null>} {} for an empty body, null for invalid JSON or a non-object value.
 */
async function readJson(req, limit = DEFAULT_BODY_LIMIT) {
  const raw = await readBody(req, limit);
  if (!raw) return {};
  try { const o = JSON.parse(raw); return (o && typeof o === 'object') ? o : null; } catch { return null; }
}

/**
 * Sends a temporary redirect (302 Found) to another path on this server.
 * `Cache-Control: no-store` keeps browsers and Cloudflare from pinning the redirect, so an entry route
 * can be changed later without users holding an old cached redirect.
 * @param {import('http').ServerResponse} res
 * @param {string} location Absolute path, e.g. "/safe-alert/".
 * @returns {void}
 */
function redirect(res, location) {
  res.writeHead(302, { 'Location': location, 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' });
  res.end('Found. Redirecting to ' + location);
}

module.exports = { json, serveStatic, serveFile, readBody, readJson, redirect, httpError, DEFAULT_BODY_LIMIT };