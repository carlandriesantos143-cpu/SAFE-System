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

/**
 * Validates an optional plain-text setting field (building info, contact name).
 * The length is checked on the trimmed input BEFORE clean-up, so an over-long value is refused (400), not cut.
 * @param {*} v      Raw input. null / undefined count as ''.
 * @param {number} n Maximum length.
 * @returns {{value: string}|{error: string}}
 */
function textField(v, n) {
  if (v === undefined || v === null) return { value: '' };
  if (typeof v !== 'string') return { error: 'must be text' };
  if (v.trim().length > n) return { error: `must be at most ${n} characters` };
  return { value: clipTxt(v, n) };
}

// Emergency-contact number (Manage → Emergency Contacts). After spaces, dots, dashes and brackets are dropped,
// the number must be one of:
//   PH mobile          09XXXXXXXXX · +639XXXXXXXXX · 639XXXXXXXXX
//   landline + area    (02) 8XXX-XXXX · (044) XXX-XXXX · +63 2 8XXX XXXX   (0 or +63, then 9 digits)
//   local landline     7-8 digits, e.g. 8XXX-XXXX
//   hotline            3-5 digits, e.g. 911, 117, 143, 8888
//   toll-free          1-800-XX-XXX-XXXX (1800 + 7-9 digits)
//   network short code *XXX or *XXX#
// MUST stay identical to CONTACT_NUMBER_RX in dashboard/js/pages/manage/manage-common.js.
const CONTACT_NUMBER_MSG = 'Use a PH mobile number (09XXXXXXXXX), a landline such as (02) 8123-4567, or a hotline such as 911.';
const CONTACT_NUMBER_RX = [
  /^(?:0|\+?63)9\d{9}$/,
  /^(?:0|\+?63)[2-8]\d{8}$/,
  /^[2-8]\d{6,7}$/,
  /^[1-9]\d{2,4}$/,
  /^1800\d{7,9}$/,
  /^\*\d{2,6}#?$/,
];
/**
 * Validates an emergency-contact number and returns it as the admin typed it (whitespace collapsed),
 * so the display format "(02) 8123-4567" is kept.
 * @param {*} v Raw input (string, or a number such as 911).
 * @returns {string} The number, or '' when it is not an accepted PH number or hotline.
 */
function normContactNumber(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  const shown = String(v).replace(/\s+/g, ' ').trim();
  if (shown.length < 3 || shown.length > 20) return '';
  if (!/^\+?[0-9 ().*#-]+$/.test(shown)) return '';          // '+' only in front, no letters
  const core = shown.replace(/[ ().-]/g, '');
  return CONTACT_NUMBER_RX.some(rx => rx.test(core)) ? shown : '';
}

module.exports = { USERNAME_RX, clipTxt, validTok, nowIso, PH_MOBILE_MSG, normPhMobile,
                   textField, CONTACT_NUMBER_MSG, CONTACT_NUMBER_RX, normContactNumber };
