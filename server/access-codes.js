// SAFE System — single-use Visitor / Officer-Issued Access Codes.
// Format XXXX-XXXX from a 30-symbol alphabet without look-alikes (no 0/O, 1/I/L, U): about 39 bits per code.
// Only an HMAC of the code (keyed with CLAIM_PEPPER) is stored in safe_data.db as `claim_<hmac>`;
// the plaintext exists only on the printed card (or the one-time dashboard dialog).
'use strict';
const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
const CODE_LEN = 8;

function newAccessCode() {
  let s = '';
  for (let i = 0; i < CODE_LEN; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return s.slice(0, 4) + '-' + s.slice(4);
}
const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function claimKeyOf(code, pepper) {
  if (!pepper) throw new Error('CLAIM_PEPPER is not set');
  return 'claim_' + crypto.createHmac('sha256', pepper).update(normCode(code)).digest('hex');
}

// Retrievable copy for authorized staff (Manage → View Passcode). Sign-in still checks ONLY the HMAC.
// The copy is sealed with AES-256-GCM using a key derived from CLAIM_PEPPER (HKDF-SHA256), so the
// database file alone never reveals a code. Format: "v1:" + base64(iv[12] | tag[16] | ciphertext).
function copyKey(pepper) {
  if (!pepper) throw new Error('CLAIM_PEPPER is not set');
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(pepper), Buffer.alloc(0), Buffer.from('safe:access-code-copy:v1'), 32));
}
function sealCode(code, pepper) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', copyKey(pepper), iv);
  const ct = Buffer.concat([c.update(normCode(code), 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}
// Returns the formatted code (XXXX-XXXX) or null if the copy is missing, damaged or sealed with another pepper.
function openCode(sealed, pepper) {
  try {
    if (typeof sealed !== 'string' || !sealed.startsWith('v1:')) return null;
    const b = Buffer.from(sealed.slice(3), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', copyKey(pepper), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    const raw = Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
    return raw.length === CODE_LEN ? raw.slice(0, 4) + '-' + raw.slice(4) : null;
  } catch (e) { return null; }
}

module.exports = { ALPHABET, CODE_LEN, newAccessCode, normCode, claimKeyOf, sealCode, openCode };
