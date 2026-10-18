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

module.exports = { ALPHABET, CODE_LEN, newAccessCode, normCode, claimKeyOf };
