/**
 * @file safe-alert/js/pages/register/register-submit.js
 * @description Form submit for the three flows (access code, Google, Edit Profile) and the page boot sequence.
 * register.html loads these files in order: register-fields → register-validation → register-screens → register-qr →
 * register-qr-file → register-erase → register-sso → register-submit, then register-install-guide. Shared state (FLOW, CODE_STEP, ACCOUNT, googleCredential,
 * selectedFloorValue, $) is declared in register-fields.js as top-level let/const, which classic scripts share.
 */
// ── Submit (one button, three flows) ──
/**
 * Validates role, department, floor and (optionally) contact number.
 * @param {boolean} requireContact
 * @returns {object|undefined} Fields for the API, or undefined after showing an error.
 */
function collectFields(requireContact) {
  const roleCode = roleSel.value, deptCode = deptSel.value;
  const deptOther = otherInp.value.replace(/\s+/g, ' ').trim();
  const rule = ACCOUNT_RULES[ACCOUNT];
  if (!ROLES[roleCode] || (rule && !rule.roles.includes(roleCode)))
    return showError(ACCOUNT === 'employee' ? 'Please select your position.' : 'Please select your role.', 'role');
  if (!deptsFor(roleCode).includes(deptCode))
    return showError(ACCOUNT === 'student' ? 'Please select your college or department (CCS, CRT, CPT or Psychology).' : 'Please select your department.', 'dept');
  if (deptCode === 'Others' && deptOther.length < 2) return showError('Please specify your office or department.', 'deptOther');
  const out = { role: ROLES[roleCode], department: deptCode === 'Others' ? OTHERS_PREFIX + deptOther : DEPTS[deptCode] };
  if (requireContact) {
    const raw = $('inp-contact').value.trim();
    if (!raw) return showError('Please enter your contact number.', 'contact');
    const contact = normPhone(raw);
    if (!/^09\d{9}$/.test(contact)) return showError(PH_MOBILE_MSG, 'contact');   // exactly 11 digits, starts with 09
    $('inp-contact').value = contact;
    out.contact_number = contact;
  }
  if (!selectedFloorValue) return showError('Please select your floor.', 'floor');
  out.floor = selectedFloorValue;
  return out;
}
/**
 * Requires the Data Privacy Notice checkbox.
 * @returns {boolean}
 */
function needConsent() {
  if ($('inp-consent').checked) return true;
  showError('Please agree to the Data Privacy Notice to continue.', 'consent'); return false;
}
const ERR_FIELD = { invalid_code: 'code', code_already_claimed: 'code', id_taken: 'id', invalid_id: 'id', consent_required: 'consent' };
const savedToken = () => localStorage.getItem(DeviceToken.KEY) || undefined;

/**
 * Submits the current flow: POST /api/pwa/auth/claim (code), /api/pwa/auth/google (Google) or /api/pwa/register (edit).
 * Offline edits are kept on the phone and synced later. Used by the form's onclick handler.
 * @returns {Promise<void>}
 */
async function saveProfile() {
  clearErrors();
  const btn = $('btn-save');
  if (btn.disabled) return;

  if (FLOW === 'code') {
    const code = $('inp-code').value.replace(/[^A-Z0-9]/gi, '').toUpperCase();
    if (code.length !== 8) return showError('Enter the 8-character code printed on your card.', 'code');
    let f = {};
    if (CODE_STEP === 2) { f = collectFields(false); if (!f) return; }   // survey card: role, department, floor
    if (!needConsent()) return;
    btn.disabled = true;
    const r = await API.send('POST', '/pwa/auth/claim', { code, consent: true, ...f, device_token: savedToken() });
    if (r.ok) return finishEnrollment(r.data, 'Enrolled');
    btn.disabled = false;
    if (r.status === 0) return showError('No connection. Enrolling for the first time needs internet.');
    if (r.data.code === 'profile_required' && CODE_STEP === 1) {
      // Pre-printed survey card on its first use: ask role, department and floor once, keep the verified code
      CODE_STEP = 2;
      $('inp-code').readOnly = true;
      setProfileFieldsVisible(true);
      ACCOUNT = null; applyAccountToRole(''); applyRoleToDepartment(false);
      $('hdr-title').textContent = 'One More Step';
      $('hdr-sub').textContent = `Code accepted${r.data.alias ? ' for ' + r.data.alias : ''}. Choose your role, department and floor.`;
      $('btn-save-txt').textContent = 'Finish Enrollment';
      lucide.createIcons();
      setTimeout(() => roleSel.focus(), 50);
      return;
    }
    return showError(r.data.message || 'Could not enroll. Please check the code.', ERR_FIELD[r.data.code]);
  }

  if (FLOW === 'google') {
    const id = $('inp-id').value.trim();
    if (ACCOUNT === 'student') {
      if (!id) return showError('Enter your Student ID.', 'id');
      if (!/^\d{4,32}$/.test(id)) return showError('Your Student ID must contain numbers only.', 'id');
    } else if (!/^[A-Za-z0-9-]{4,32}$/.test(id))
      return showError(ACCOUNT === 'employee' ? 'Enter your Employee ID (letters, numbers and dashes only).'
                                              : 'Enter your Student / Employee ID (letters, numbers and dashes only).', 'id');
    const f = collectFields(true); if (!f) return;
    if (!needConsent()) return;
    btn.disabled = true;
    const r = await API.send('POST', '/pwa/auth/google', { credential: googleCredential, student_id: id, consent: true, ...f, device_token: savedToken() });
    if (r.ok) return finishEnrollment(r.data, 'Signed in');
    btn.disabled = false;
    if (r.data.code === 'invalid_token') { showAuthScreen(); return authError('Your Google sign-in expired. Please sign in again.'); }
    if (r.status === 0) return showError('No connection. Signing in for the first time needs internet.');
    return showError(r.data.message || 'Could not finish signing in.', ERR_FIELD[r.data.code]);
  }

  if (FLOW === 'edit') {
    const p = Profile.get();
    const f = collectFields(p.auth_method !== 'code'); if (!f) return;
    btn.disabled = true;
    const r = await API.send('POST', '/pwa/register', { ...f, device_token: DeviceToken.get() });
    if (r.status === 401) { RegistrationGuard.handleRemoved(); return; }
    if (r.ok) {
      Profile.set(r.data.profile || { ...p, ...f });
      localStorage.removeItem('safe_pending_register');
      $('btn-save-txt').textContent = 'Profile updated';
    } else if (r.status === 0) {
      // Offline: keep the edit on the phone and sync it later (js/core/push.js retries on load)
      Profile.set({ ...p, ...f });
      localStorage.setItem('safe_pending_register', '1');
      $('btn-save-txt').textContent = 'Saved on your device — will sync when online';
    } else {
      btn.disabled = false;
      return showError(r.data.message || 'Could not update your profile.');
    }
    sessionStorage.removeItem('safe_edit');
    setTimeout(() => window.location.href = 'home.html', 900);
  }
}

// ── Boot ──
(async function boot() {
  lucide.createIcons();
  loadBuildingName();                     // not awaited: the form never waits on it
  if (EDIT_MODE) { showForm('edit'); return; }
  if (Profile.exists()) return;          // redirecting to Home
  showAuthScreen();
  const mode = await API.send('GET', '/pwa/auth/mode');
  if (mode.status === 0) { authError('No connection. Signing in for the first time needs internet.'); return; }
  if (mode.data.google) {
    ['gsi-btn', 'gsi-label', 'or-divider'].forEach(id => $(id).hidden = false);
    loadGoogle(mode.data.google);
  } else {
    // Say WHY Google is missing: study mode (on purpose) vs. a server that is not configured yet
    $('sso-off-note').textContent = mode.data.mode === 'study'
      ? 'OLFU Google sign-in is turned off for this session. Use the access code card you received.'
      : 'OLFU Google sign-in is not set up on this server yet (missing GOOGLE_CLIENT_ID / GOOGLE_ALLOWED_HD / CLAIM_PEPPER in server/.env, or the server was not restarted).';
    $('sso-off-note').hidden = false;
  }
  if (mode.data.codes === false) {
    $('btn-use-code').disabled = true;
    authError('Access codes are not set up on this server yet (CLAIM_PEPPER missing in server/.env). Ask the Building Safety Officer.');
    return;
  }
  const linked = extractCode(new URLSearchParams(window.location.search).get('code'));
  if (linked) {
    // Drop the code from the address bar and history once it is read
    try { const u = new URL(window.location.href); u.searchParams.delete('code'); history.replaceState(null, '', u.pathname + u.search + u.hash); } catch (_) {}
    applyCode(linked);
  }
})();
