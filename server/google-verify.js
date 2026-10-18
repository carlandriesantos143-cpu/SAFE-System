// SAFE System — Google ID token verifier (OLFU Workspace SSO)
// Uses google-auth-library when it is installed. If the package is missing (e.g. `npm install`
// was not run on the VM after a pull), it falls back to a built-in RS256 check against Google's
// published keys, so a missing dependency can never stop the alert/push server from booting.
'use strict';
const crypto = require('crypto');
const https  = require('https');

const CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS   = ['accounts.google.com', 'https://accounts.google.com'];
const CLOCK_SKEW_S = 300;

let OAuth2Client = null;
try { ({ OAuth2Client } = require('google-auth-library')); } catch (e) { /* fallback below */ }

function getJson(url) {
  return new Promise((ok, fail) => {
    https.get(url, res => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => {
        if (res.statusCode !== 200) return fail(new Error('certs HTTP ' + res.statusCode));
        const m = /max-age=(\d+)/.exec(res.headers['cache-control'] || '');
        try { ok({ body: JSON.parse(b), maxAge: m ? parseInt(m[1], 10) : 3600 }); } catch (e) { fail(e); }
      });
    }).on('error', fail).setTimeout(5000, function () { this.destroy(new Error('certs timeout')); });
  });
}

function b64json(seg) { return JSON.parse(Buffer.from(seg, 'base64url').toString('utf8')); }

function createVerifier({ clientId, fetchKeys } = {}) {
  const lib = OAuth2Client && !fetchKeys ? new OAuth2Client(clientId) : null;
  let cache = { keys: [], exp: 0 };
  const loadKeys = fetchKeys || (async () => {
    if (Date.now() < cache.exp && cache.keys.length) return cache.keys;
    const { body, maxAge } = await getJson(CERTS_URL);
    cache = { keys: body.keys || [], exp: Date.now() + maxAge * 1000 };
    return cache.keys;
  });

  async function builtin(idToken) {
    const parts = String(idToken || '').split('.');
    if (parts.length !== 3) throw new Error('malformed token');
    const [h, p, s] = parts;
    const header = b64json(h);
    if (header.alg !== 'RS256' || !header.kid) throw new Error('unsupported alg');
    let jwk = (await loadKeys()).find(k => k.kid === header.kid);
    if (!jwk && !fetchKeys) { cache.exp = 0; jwk = (await loadKeys()).find(k => k.kid === header.kid); } // key rotation
    if (!jwk) throw new Error('unknown key');
    const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    if (!crypto.verify('RSA-SHA256', Buffer.from(h + '.' + p), key, Buffer.from(s, 'base64url')))
      throw new Error('bad signature');
    const pl = b64json(p), now = Math.floor(Date.now() / 1000);
    if (!ISSUERS.includes(pl.iss))           throw new Error('bad issuer');
    if (pl.aud !== clientId)                 throw new Error('bad audience');
    if (!(pl.exp > now - CLOCK_SKEW_S))      throw new Error('expired');
    if (pl.iat && pl.iat > now + CLOCK_SKEW_S) throw new Error('issued in the future');
    return pl;
  }

  return {
    engine: lib ? 'google-auth-library' : 'builtin',
    async verify(idToken) {
      if (!clientId) throw new Error('GOOGLE_CLIENT_ID not configured');
      if (lib) return (await lib.verifyIdToken({ idToken: String(idToken || ''), audience: clientId })).getPayload();
      return builtin(idToken);
    },
  };
}

module.exports = { createVerifier };
