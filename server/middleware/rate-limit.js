/**
 * @file middleware/rate-limit.js
 * @description In-memory sliding-window rate limiter and client IP helper.
 */
// ── PWA occupant security: rate limiting + per-device token ──────────────────
// Rate limit PER DEVICE TOKEN (not per IP): a whole building shares one public
// IP over Wi-Fi during a quake, so per-IP limiting would block everyone.
const _rl = new Map();

/**
 * Counts one request in a bucket and tells whether it is still within the limit.
 * Buckets are usually per device token (not per IP): during an earthquake every phone on the
 * building Wi-Fi shares one public IP.
 * @param {string} bucket   Key for the caller and action, e.g. "safe:<deviceToken>" or "claim:<ip>".
 * @param {number} max      Requests allowed inside the window.
 * @param {number} windowMs Window length in milliseconds.
 * @returns {boolean} true = allowed, false = over the limit (the caller answers 429).
 * Edge cases: counts reset on server restart; idle buckets are pruned when more than 5,000 exist.
 */
function rateLimit(bucket, max, windowMs) {
  const now = Date.now();
  const arr = (_rl.get(bucket) || []).filter(t => now - t < windowMs);
  arr.push(now);
  _rl.set(bucket, arr);
  if (_rl.size > 5000) { for (const [k, v] of _rl) if (!v.some(t => now - t < windowMs)) _rl.delete(k); } // prune
  return arr.length <= max;
}

/**
 * Client IP, taking the first X-Forwarded-For entry when the request came through the tunnel/proxy.
 * @param {import('http').IncomingMessage} req
 * @returns {string} IP address or 'unknown'.
 */
function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim()
      || req.socket?.remoteAddress || 'unknown';
}

module.exports = { rateLimit, clientIp };
