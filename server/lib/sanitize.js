/**
 * @file lib/sanitize.js
 * @description Input clean-up and validation helpers shared by the routes.
 */

// Username rule for NEW admin accounts (existing accounts are left as they are)
const USERNAME_RX = /^[A-Za-z0-9._@-]{3,64}$/;

/**
 * Converts any value to a trimmed string without HTML-significant characters, cut to n characters.
 * @param {*} v      Raw input.
 * @param {number} n Maximum length.
 * @returns {string}
 */
const clipTxt  = (v, n) => String(v ?? '').replace(/[<>"`]/g, '').trim().slice(0, n);

/**
 * Checks the shape of a device token (8-64 letters, digits or dashes).
 * @param {*} t
 * @returns {boolean}
 */
const validTok = t => typeof t === 'string' && /^[a-z0-9-]{8,64}$/i.test(t);

/**
 * Current time as an ISO-8601 string.
 * @returns {string}
 */
const nowIso   = () => new Date().toISOString();

// PH mobile number, stored as 09XXXXXXXXX (11 digits). Spaces / dashes are dropped and +639… / 639… become 09….
// Same rule as safe-alert/register.html. Returns '' for a value that cannot be a PH mobile number.
const PH_MOBILE_MSG = 'Contact number must start with 09 and be exactly 11 digits.';
/**
 * Normalizes a Philippine mobile number to 09XXXXXXXXX.
 * Spaces/dashes are dropped and +639... / 639... become 09....
 * @param {*} v Raw input.
 * @returns {string} The normalized number, or '' when it cannot be a PH mobile number.
 */
function normPhMobile(v) {
  let d = String(v ?? '').replace(/\D/g, '');
  if (/^639\d{9}$/.test(d)) d = '0' + d.slice(2);
  return /^09\d{9}$/.test(d) ? d : '';
}

module.exports = { USERNAME_RX, clipTxt, validTok, nowIso, PH_MOBILE_MSG, normPhMobile };
