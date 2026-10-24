/**
 * @file safe-alert/js/pages/register/register-validation.js
 * @description Access-code and floor inputs, inline field validation, the contact number field and the building name.
 * register.html loads these files in order: register-fields → register-validation → register-screens → register-qr →
 * register-qr-file → register-erase → register-sso → register-submit, then register-install-guide. Shared state (FLOW, CODE_STEP, ACCOUNT, googleCredential,
 * selectedFloorValue, $) is declared in register-fields.js as top-level let/const, which classic scripts share.
 */
// Access code: uppercase + auto dash (XXXX-XXXX)
$('inp-code').addEventListener('input', e => {
  const raw = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  e.target.value = raw.length > 4 ? raw.slice(0, 4) + '-' + raw.slice(4) : raw;
  clearFieldError('code');
});

document.querySelectorAll('#floor-pills .pill').forEach(pill => {
  pill.addEventListener('click', () => {
    document.querySelectorAll('#floor-pills .pill').forEach(p => p.classList.remove('on'));
    pill.classList.add('on');
    selectedFloorValue = pill.dataset.val;
  });
});

// Inline validation: the message sits directly under the field that needs fixing.
const FIELD_ERR = {
  code:      { box: () => $('inp-code').closest('.field-input'),    focus: 'inp-code' },
  id:        { box: () => $('inp-id').closest('.field-input'),      focus: 'inp-id' },
  contact:   { box: () => $('inp-contact').closest('.field-input'), focus: 'inp-contact' },
  role:      { box: () => $('inp-role').closest('.field-input'),    focus: 'inp-role' },
  dept:      { box: () => $('inp-dept').closest('.field-input'),    focus: 'inp-dept' },
  deptOther: { box: () => $('deptOther').closest('.field-input'),   focus: 'deptOther' },
  floor:     { box: () => $('floor-pills') },
  consent:   { box: () => $('consent-box'),                         focus: 'inp-consent' },
};
const errId = key => key === 'deptOther' ? 'dept-other' : key;
/**
 * Clears the inline error of one field.
 * @param {string} key Field key in FIELD_ERR.
 */
function clearFieldError(key) {
  const e = $('err-' + errId(key)); if (e) { e.hidden = true; e.textContent = ''; }
  const b = FIELD_ERR[key] && FIELD_ERR[key].box(); if (b) b.classList.remove('invalid');
}
/** Clears every inline error and the form-level error. */
function clearErrors() { Object.keys(FIELD_ERR).forEach(clearFieldError); $('form-error').style.display = 'none'; }
/**
 * Shows an error under a field (scrolls and focuses it), or at form level when no field is given.
 * @param {string} msg
 * @param {string} [key] Field key in FIELD_ERR.
 */
function showError(msg, key) {
  const e = key && $('err-' + errId(key));
  if (!e) { const el = $('form-error'); el.textContent = msg; el.style.display = 'block'; el.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  e.textContent = msg; e.hidden = false;
  const b = FIELD_ERR[key].box(); if (b) b.classList.add('invalid');
  const target = FIELD_ERR[key].focus ? $(FIELD_ERR[key].focus) : b;
  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (FIELD_ERR[key].focus) target.focus({ preventScroll: true });
  }
}
// Student accounts: digits only, stripped as they type or paste (the caret stays where it was)
$('inp-id').addEventListener('input', e => {
  if (!(FLOW === 'google' && ACCOUNT === 'student')) return;
  const el = e.target, v = el.value, pos = el.selectionStart;
  const clean = v.replace(/\D/g, '');
  if (clean !== v) {
    el.value = clean;
    const at = Math.max(0, (pos || 0) - (v.slice(0, pos || 0).length - v.slice(0, pos || 0).replace(/\D/g, '').length));
    try { el.setSelectionRange(at, at); } catch (_) {}
  }
});
// ── Contact number: PH mobile, 09XXXXXXXXX (same rule as server/api.js normPhMobile) ──
const PH_MOBILE_MSG = 'Contact number must start with 09 and be exactly 11 digits.';
// Digits only; +639… / 639… → 09…; a 10-digit 9XXXXXXXXX gets its leading 0. Result may still be invalid.
/**
 * Normalizes a PH mobile number (+639… / 639… / 9… → 09…). The result may still be invalid.
 * @param {*} v
 * @returns {string}
 */
function normPhone(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (/^639\d{9}$/.test(d)) d = '0' + d.slice(2);
  else if (/^9\d{9}$/.test(d)) d = '0' + d;
  return d;
}
const contactInp = $('inp-contact');
// Typing: strip anything that is not a digit, never more than 11
contactInp.addEventListener('input', () => {
  const v = contactInp.value, clean = v.replace(/\D/g, '').slice(0, 11);
  if (clean !== v) contactInp.value = clean;
});
// Paste: normalize the WHOLE pasted number first (maxlength would otherwise cut "+63 917 123 4567" short)
contactInp.addEventListener('paste', e => {
  const t = (e.clipboardData || window.clipboardData)?.getData('text');
  if (t == null) return;
  e.preventDefault();
  const start = contactInp.selectionStart ?? contactInp.value.length, end = contactInp.selectionEnd ?? start;
  const whole = contactInp.value.slice(0, start) + t + contactInp.value.slice(end);
  const v = normPhone(whole).slice(0, 11);
  contactInp.value = v;
  try { contactInp.setSelectionRange(v.length, v.length); } catch (_) {}
  clearFieldError('contact');
});

// ── Building: the name set in Manage → Building Information (public GET /api/manage/building) ──
// The field stays read-only. The last name seen is kept on the phone so the form shows it offline too.
const BUILDING_DEFAULT = 'Saint Benedict Hall';
/**
 * Fills the read-only building field.
 * @param {string} [name]
 */
function setBuilding(name) { $('inp-building').value = name || BUILDING_DEFAULT; }
/** Shows the cached building name, then the current one from GET /api/manage/building. @returns {Promise<void>} */
async function loadBuildingName() {
  let cached = null; try { cached = localStorage.getItem('safe_building_name'); } catch (_) {}
  setBuilding(cached);
  const r = await API.send('GET', '/manage/building');
  const name = r.ok && r.data && typeof r.data.name === 'string' ? r.data.name.trim().slice(0, 80) : '';
  if (name) { setBuilding(name); try { localStorage.setItem('safe_building_name', name); } catch (_) {} }
}

[['inp-id','id','input'],['inp-contact','contact','input'],['inp-consent','consent','change']]
  .forEach(([id, key, ev]) => $(id).addEventListener(ev, () => clearFieldError(key)));
$('floor-pills').addEventListener('click', e => { if (e.target.closest('.pill')) clearFieldError('floor'); });

/**
 * Shows or clears the sign-in screen error.
 * @param {string} [msg]
 */
function authError(msg) { const el = $('auth-error'); el.textContent = msg || ''; el.hidden = !msg; }

const CONSENT_TEXT = {
  code:   'With an access code, SAFE uses the details already on record for your card: the name or alias, floor and (if given) contact number that the Building Safety Officer entered when issuing it, or for a printed survey card the alias plus the role, department and floor you choose. They are used only to account for your safety during an earthquake or drill at Saint Benedict Hall. Your phone does not send any name, ID number, email address or phone number.',
  google: 'SAFE receives your verified name from your OLFU Google account and stores it with your Student / Employee ID, contact number, role, department and floor, only to account for your safety during an earthquake or drill at Saint Benedict Hall. Your email address is not stored.',
};
