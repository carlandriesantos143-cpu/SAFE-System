/**
 * @file safe-alert/js/pages/register/register-screens.js
 * @description Screens of the sign-in page: sign-in options, code / Google / edit forms, and prefilling Edit Profile.
 * register.html loads these files in order: register-fields → register-validation → register-screens → register-qr →
 * register-qr-file → register-erase → register-sso → register-submit, then register-install-guide. Shared state (FLOW, CODE_STEP, ACCOUNT, googleCredential,
 * selectedFloorValue, $) is declared in register-fields.js as top-level let/const, which classic scripts share.
 */
// ── Screens ──
// Sign-in step uses the hero + bottom sheet; every form step uses the regular page header.
// The theme toggle (injected by js/core/theme.js after DOMContentLoaded) follows whichever is visible.
/** Moves the theme toggle into whichever header is visible (sign-in hero or page header). */
function placeThemeToggle() {
  const go = () => {
    const wrap = document.querySelector('.hdr-actions');
    if (!wrap) return;
    const auth = document.body.classList.contains('auth-mode');
    (auth ? $('auth-hero') : document.querySelector('.page-header')).appendChild(wrap);
    wrap.classList.add('abs');
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(go, 0), { once: true });
  else go();
}
/**
 * Switches between the sign-in layout and the form layout.
 * @param {boolean} on true = sign-in layout.
 */
function setAuthLayout(on) { document.body.classList.toggle('auth-mode', on); placeThemeToggle(); }

/** Shows the sign-in options and resets the flow. */
function showAuthScreen() {
  FLOW = null; googleCredential = null;
  setAuthLayout(true);
  $('auth-screen').hidden = false; $('profile-form').hidden = true;
  $('hdr-title').textContent = 'Sign In to SAFE Alert';
  $('hdr-sub').textContent = 'Your phone is linked to one verified identity, so nobody else can answer for you in the emergency headcount.';
  clearErrors();
}
// Student / Employee / Visitor Pass ID label. Students type digits only (numeric keypad on phones).
/**
 * Sets the ID label, placeholder and keypad for the account kind.
 * @param {"student"|"employee"|"visitor"|null} kind
 */
function setIdField(kind) {
  const inp = $('inp-id');
  const LABEL = { student: 'Student ID', employee: 'Employee ID', visitor: 'Visitor Pass ID' };
  const HOLD  = { student: 'Enter your Student ID (e.g., 01230006023)', employee: 'Enter your Employee ID' };
  $('id-label-txt').textContent = LABEL[kind] || 'Student / Employee ID';
  inp.placeholder = HOLD[kind] || 'e.g. 2021-00123';
  if (kind === 'student') { inp.setAttribute('inputmode', 'numeric'); inp.setAttribute('pattern', '[0-9]*'); }
  else { inp.removeAttribute('inputmode'); inp.removeAttribute('pattern'); }
}
/**
 * Opens the form for a flow: "code" (access code), "google" (first Google sign-in) or "edit" (Edit Profile).
 * @param {"code"|"google"|"edit"} flow
 * @param {{name?: string, account_type?: string}} [opts] Values from the Google sign-in reply.
 */
function showForm(flow, opts = {}) {
  FLOW = flow; CODE_STEP = 1; clearErrors(); authError('');
  setAuthLayout(false);
  $('auth-screen').hidden = true; $('profile-form').hidden = false;
  const isCode = flow === 'code', isGoogle = flow === 'google', isEdit = flow === 'edit';
  const p = Profile.get() || {};
  const codeAccount = isCode || (isEdit && p.auth_method === 'code');
  ACCOUNT = isGoogle ? (ACCOUNT_RULES[opts.account_type] ? opts.account_type : null)
          : (isEdit && p.auth_method === 'google' && ACCOUNT_RULES[p.account_type]) ? p.account_type : null;

  $('code-field').hidden = !isCode;
  $('inp-code').readOnly = false;
  setProfileFieldsVisible(!isCode);          // code step 1: code + consent only
  $('name-field').hidden = isCode;
  $('id-field').hidden = isCode;
  $('contact-field').hidden = codeAccount;   // no phone numbers on the access-code path
  $('btn-back').hidden = isEdit;
  $('btn-cancel').hidden = !isEdit;
  $('danger-zone').hidden = !isEdit;
  $('consent-box').hidden = isEdit;          // consent was recorded at enrollment
  $('consent-what').textContent = CONSENT_TEXT[isCode ? 'code' : 'google'];

  // ID: editable only on the first Google sign-in (linked exactly once), locked afterwards
  const idEditable = isGoogle;
  setIdField(ACCOUNT);
  $('inp-id').readOnly = !idEditable;
  $('inp-id').tabIndex = idEditable ? 0 : -1;
  $('id-box').classList.toggle('readonly', !idEditable);
  $('id-lock').hidden = idEditable;
  $('id-req').hidden = !idEditable;
  $('id-note').textContent = idEditable
    ? 'Linked to your Google account once. It cannot be changed later in the app.'
    : 'Locked to your verified identity. Ask the Building Safety Officer if this is wrong.';

  if (isGoogle) {
    $('inp-name').value = opts.name || '';
    $('name-note').textContent = 'From your OLFU Google account.';
    $('hdr-title').textContent = 'Finish Signing In';
    $('hdr-sub').textContent = ACCOUNT === 'student' ? 'One more step: link your Student ID and choose your college and floor.'
      : ACCOUNT === 'employee' ? 'One more step: link your Employee ID and choose your position, department and floor.'
      : 'One more step: link your Student / Employee ID and floor.';
    $('btn-save-txt').textContent = 'Finish Sign-in';
  } else if (isCode) {
    $('hdr-title').textContent = 'Visitor Access Code';
    $('hdr-sub').textContent = 'Enter the code from your card or from the Building Safety Officer. Your details are already on record.';
    $('btn-save-txt').textContent = 'Enter / Verify Code';
  } else {
    $('inp-name').value = p.name || '';
    $('inp-id').value = p.student_id || '';
    // Visitors (officer-issued passes) see "Visitor Pass ID"; Google accounts "Student ID" / "Employee ID"
    const isVisitor = p.role === 'Visitor / Guest' || /^VIS-/i.test(String(p.student_id || ''));
    setIdField(isVisitor ? 'visitor' : ACCOUNT);
    if (isVisitor) $('id-note').textContent = 'Issued by the Building Safety Officer with your visitor pass. It cannot be changed.';
    $('name-note').textContent = AUTH_LABEL[p.auth_method] || AUTH_LABEL.legacy;
    $('hdr-title').textContent = 'Edit Profile';
    $('hdr-sub').textContent = 'Update your details for emergency headcount. Name and ID are locked to your verified identity.';
    $('btn-save-txt').textContent = 'Save Changes';
    prefillEditable(p);
  }
  if (!isEdit) { applyAccountToRole(''); applyRoleToDepartment(false); }
  lucide.createIcons();
  const first = isCode ? $('inp-code') : isGoogle ? $('inp-id') : null;
  if (first) setTimeout(() => first.focus(), 50);
}
/**
 * Prefills role, department, floor and contact for Edit Profile (older labels are mapped to current codes).
 * @param {object} p Saved profile.
 */
function prefillEditable(p) {
  $('inp-contact').value = p.contact_number ? normPhone(p.contact_number).slice(0, 11) : '';   // older "0917 123 4567" → 09171234567
  const roleCode = codeOf(ROLES, p.role) || LEGACY_ROLE[p.role] || '';
  applyAccountToRole(roleCode);          // a student account is always Student; a role not allowed is cleared
  applyRoleToDepartment(false);
  const d = String(p.department || '');
  if (roleSel.value) {
    if (d.startsWith(OTHERS_PREFIX) && deptsFor(roleSel.value).includes('Others')) {
      deptSel.value = 'Others'; syncOtherField(false); otherInp.value = d.slice(OTHERS_PREFIX.length);
    } else if (!deptSel.disabled) {
      const dc = codeOf(DEPTS, d) || LEGACY_DEPT[d] || '';
      if (deptsFor(roleSel.value).includes(dc)) deptSel.value = dc;
      syncOtherField(false);
    }
  }
  document.querySelectorAll('#floor-pills .pill').forEach(pill => {
    pill.classList.toggle('on', pill.dataset.val === p.floor);
    if (pill.dataset.val === p.floor) selectedFloorValue = p.floor;
  });
}
$('btn-use-code').addEventListener('click', () => showForm('code'));
