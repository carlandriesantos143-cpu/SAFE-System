/**
 * @file config/fcm.js
 * @description Firebase Cloud Messaging (HTTP v1) push sender.
 *
 * Signs a short-lived JWT with the service account in server/firebase-service-account.json,
 * exchanges it for an OAuth access token, then sends one data message per registered phone
 * (settings keys `fcm_token_*`). Dead tokens (404 / NotRegistered) are deleted automatically.
 */
const fs     = require('fs');
const https  = require('https');
const crypto = require('crypto');
const { FCM_PROJECT_ID, FCM_SA_PATH } = require('./env');
const { dbAll, dbRun } = require('./db');

/**
 * Gets an OAuth 2.0 access token for the Firebase Messaging scope.
 * @returns {Promise<string>} Bearer token valid for about one hour.
 * @throws When the service-account file is missing/invalid or Google's token endpoint fails.
 */
async function getFCMAccessToken() {
  const sa      = JSON.parse(fs.readFileSync(FCM_SA_PATH));
  const now     = Math.floor(Date.now() / 1000);
  const header  = Buffer.from(JSON.stringify({ alg:'RS256', typ:'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss:   sa.client_email,
    sub:   sa.client_email,
    aud:   'https://oauth2.googleapis.com/token',
    iat:   now,
    exp:   now + 3600,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
  })).toString('base64url');

  const sign = crypto.createSign('RSA-SHA256');
  sign.update(`${header}.${payload}`);
  const sig = sign.sign(sa.private_key, 'base64url');
  const jwt = `${header}.${payload}.${sig}`;

  const params = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion:  jwt,
  });

  return new Promise((ok, fail) => {
    const req2 = https.request({
      hostname: 'oauth2.googleapis.com',
      path:     '/token',
      method:   'POST',
      headers:  { 'Content-Type': 'application/x-www-form-urlencoded' },
    }, res2 => {
      let d = '';
      res2.on('data', c => d += c);
      res2.on('end', () => {
        try { ok(JSON.parse(d).access_token); }
        catch { fail(new Error('FCM token parse error')); }
      });
    });
    req2.on('error', fail);
    req2.write(params.toString());
    req2.end();
  });
}

/**
 * Sends a high-priority push to every registered phone.
 * Phones are notified one after another; a failure for one phone is logged and does not stop the rest.
 * @param {string} title  Notification title (also copied into the data payload).
 * @param {string} body   Notification text.
 * @param {object} [data] Extra data fields, e.g. { mode: 'DRILL' | 'EARTHQUAKE' | 'ALLCLEAR', peak }.
 * @returns {Promise<void>} Resolves even when no phone is registered or the token request fails (logged).
 */
async function sendFCMNotification(title, body, data = {}) {
  const rows = await dbAll("SELECT key, value FROM settings WHERE key LIKE 'fcm_token_%'");
  if (!rows.length) { console.log('[FCM] No registered devices'); return; }
  const keyByToken = new Map(rows.map(r => [r.value, r.key]));

  let accessToken;
  try { accessToken = await getFCMAccessToken(); }
  catch(e) { console.error('[FCM] Token error:', e.message); return; }

  for (const row of rows) {
    const token   = row.value;
    const payload = JSON.stringify({
      message: {
        token,
        data: { ...data, title, body },
        android: { priority: 'high' },
        webpush: {
          headers: { Urgency: 'high' },
        },
      },
    });

    await new Promise((ok) => {
      const req2 = https.request({
        hostname: 'fcm.googleapis.com',
        path:     `/v1/projects/${FCM_PROJECT_ID}/messages:send`,
        method:   'POST',
        headers:  {
          'Content-Type':  'application/json',
          'Authorization': `Bearer ${accessToken}`,
        },
      }, res2 => {
        let d = '';
        res2.on('data', c => d += c);
        res2.on('end', async () => {
          // Auto-cleanup: burahin ang patay na token (404 / unregistered)
          if (res2.statusCode === 404 || /NotRegistered|Unregistered/i.test(d)) {
            const key = keyByToken.get(token);
            if (key) {
              await dbRun('DELETE FROM settings WHERE key = ?', [key]);
              console.log('[FCM] Pruned dead token:', token.slice(-10));
            }
          } else {
            console.log('[FCM] Sent to:', token.slice(-10), '→', d.slice(0,40));
          }
          ok();
        });
      });
      
      req2.on('error', e => { console.error('[FCM] Send error:', e.message); ok(); });
      req2.write(payload);
      req2.end();
    });
  }
}

module.exports = { getFCMAccessToken, sendFCMNotification };
