/**
 * @file config/fcm.js
 * @description Firebase Cloud Messaging (HTTP v1) push sender.
 *
 * Signs a short-lived JWT with the service account in server/firebase-service-account.json,
 * exchanges it for an OAuth access token, then sends one data message per registered phone
 * (settings keys `fcm_token_*`). Dead tokens (404 / NotRegistered) are deleted automatically.
 * Each `fcm_token_*` may be linked to a device binding (`fcmowner_*`, see services/device.service.js).
 */
const fs     = require('fs');
const https  = require('https');
const crypto = require('crypto');
const { FCM_PROJECT_ID, FCM_SA_PATH } = require('./env');
const { dbAll, dbRun, dbChanges } = require('./db');

// Send-once guard shared through SQLite: if two server processes (or a repeated trigger) ask for the same
// broadcast within DEDUPE_WINDOW_MS, only the first is sent. Prevents duplicate banners from the server side.
const DEDUPE_WINDOW_MS = 30000;

// Occupant-facing push copy, one entry per broadcast kind. Plain language only: no sensor units, peak values
// or node IDs reach the phone (those stay in the admin dashboard). Titles are kept short so Android does not
// truncate them next to the site name. `actions` are rendered by firebase-messaging-sw.js; no Unsubscribe action.
const ALERT_COPY = Object.freeze({
  EARTHQUAKE: {
    title: '🚨 EARTHQUAKE DETECTED!',
    body:  'Saint Benedict Hall · Take cover immediately! Duck, Cover, and Hold On.',
    actions: [ { action: 'view_alert', title: 'Open Alert' }, { action: 'i_am_safe', title: 'I Am Safe' } ],
  },
  DRILL: {
    title: '🔔 EARTHQUAKE DRILL',
    body:  'Saint Benedict Hall · Scheduled drill. Practice Duck, Cover, and Hold On.',
    actions: [ { action: 'view_drill', title: 'View Drill' }, { action: 'i_am_safe', title: 'I Am Safe' } ],
  },
  ALLCLEAR: {
    title: '✅ ALL CLEAR',
    body:  'Saint Benedict Hall is declared safe. You may return to your area.',
    actions: [ { action: 'view_allclear', title: 'Dismiss' } ],
  },
});

/**
 * Sends the standard occupant push for one broadcast kind.
 * @param {'EARTHQUAKE'|'DRILL'|'ALLCLEAR'} kind
 * @returns {Promise<void>}
 */
function sendAlert(kind) {
  const c = ALERT_COPY[kind] || ALERT_COPY.EARTHQUAKE;
  return sendFCMNotification(c.title, c.body, { mode: ALERT_COPY[kind] ? kind : 'EARTHQUAKE', actions: c.actions });
}
/**
 * Claims the right to send one broadcast kind in the current window (atomic INSERT OR IGNORE).
 * @param {string} kind e.g. EARTHQUAKE | DRILL | ALLCLEAR
 * @returns {Promise<boolean>} true when this call should send.
 */
async function claimBroadcast(kind) {
  const bucket = Math.floor(Date.now() / DEDUPE_WINDOW_MS);
  const won = (await dbChanges("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
    [`fcm_sent_${kind}_${bucket}`, new Date().toISOString()])) > 0;
  // keep only the last few window markers
  dbRun("DELETE FROM settings WHERE key LIKE 'fcm_sent_%' AND value < ?",
    [new Date(Date.now() - 10 * DEDUPE_WINDOW_MS).toISOString()]).catch(() => {});
  return won;
}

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
 * @param {object} [data] { mode: 'DRILL' | 'EARTHQUAKE' | 'ALLCLEAR', actions?: Array<{action,title}> }.
 *                        Only these keys are forwarded; FCM data values must be strings, so actions travel as JSON.
 * @returns {Promise<void>} Resolves even when no phone is registered or the token request fails (logged).
 */
async function sendFCMNotification(title, body, data = {}) {
  const kind = String(data.mode || 'EARTHQUAKE');
  if (!(await claimBroadcast(kind))) { console.log(`[FCM] Duplicate ${kind} broadcast within ${DEDUPE_WINDOW_MS / 1000}s skipped`); return; }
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
        // DATA-ONLY by design (no top-level `notification`): the browser never paints its own banner,
        // so firebase-messaging-sw.js draws exactly one, under one tag that later pushes replace.
        // Allow-list (no ...data spread): telemetry such as `peak` is never forwarded to occupant phones.
        data: {
          mode: kind, title, body, tag: 'safe-alert-emergency',
          actions: JSON.stringify(Array.isArray(data.actions) ? data.actions : []),
        },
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
              await dbRun('DELETE FROM settings WHERE key = ?', [key.replace('fcm_token_', 'fcmowner_')]);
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

module.exports = { getFCMAccessToken, sendFCMNotification, sendAlert, ALERT_COPY };
