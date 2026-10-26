/**
 * @file safe-alert/js/pages/register/register-fields.js
 * @description Sign-in / profile form state and the role-department taxonomy with its dependent dropdowns.
 * register.html loads these files in order: register-fields → register-validation → register-screens → register-qr →
 * register-qr-file → register-erase → register-sso → register-submit, then register-install-guide. Shared state (FLOW, CODE_STEP, ACCOUNT, googleCredential,
 * selectedFloorValue, $) is declared in register-fields.js as top-level let/const, which classic scripts share.
 */
/* ════════════════════════════════════════════════════════════════
   Flows
     'code'   Visitor Access Code: alias + ID come from the server; no name, ID or phone typed
     'google' first OLFU Google sign-in: name from Google (read-only) + Student/Employee ID once
     'edit'   Edit Profile: name + ID locked; role, department, floor (+ contact) editable
   ════════════════════════════════════════════════════════════════ */
const EDIT_MODE = sessionStorage.getItem('safe_edit') === '1' && Profile.exists();
if (Profile.exists() && !EDIT_MODE) window.location.href = 'home.html';

let FLOW = null;              // 'code' | 'google' | 'edit'
let CODE_STEP = 1;            // code flow: 1 = code + consent only · 2 = survey card asks role / department / floor once
/**
 * Shows or hides the role / department / floor section.
 * @param {boolean} on
 */
function setProfileFieldsVisible(on) { document.querySelectorAll('.profile-only').forEach(el => { el.hidden = !on; }); }
let googleCredential = null;  // ID token from Google Identity Services (valid ~1 h)
let selectedFloorValue = null;
/** Shorthand for document.getElementById. */
const $ = id => document.getElementById(id);

/**
 * Adds a notice above the form (logged out, removed, erased).
 * @param {string} cls  notice-ok | notice-err
 * @param {string} text
 */
function banner(cls, text) {
  const b = document.createElement('div'); b.className = 'notice ' + cls; b.textContent = text;
  $('banner-slot').appendChild(b);
}
const qs = new URLSearchParams(location.search);
if (qs.get('erased') === '1')    banner('notice-ok', 'Your data has been deleted from the SAFE system and this device. You can sign in again anytime to receive earthquake alerts.');
// Why this phone was signed out: shown from the server's reason only (GET /api/pwa/status → reason).
// The administrator message appears ONLY when the server confirmed removed_by_admin.
const REMOVED_NOTICE = {
  session_replaced: 'You were signed in on another device. Please sign in again on this phone to continue receiving emergency headcount alerts.',
  removed_by_admin: 'Your registration was removed by an administrator. Please sign in again to keep appearing in the emergency headcount.',
  reset_by_admin:   'Your access code was re-issued by the Building Safety Officer, so this phone was signed out. Sign in with the new code to stay active.',
  session_expired:  'Your session has expired. Please sign in again to stay active.',
};
if (qs.has('removed')) banner('notice-err', REMOVED_NOTICE[qs.get('removed')] || REMOVED_NOTICE.session_expired);
if (qs.get('loggedout') === '1') banner('notice-ok', 'You are logged out on this phone.');
if (qs.get('loggedout') === 'offline') banner('notice-err', 'Logged out on this phone. The server could not be reached. Access codes are single-use, so ask the Building Safety Officer for a new code to sign in again.');

/* Demographic Profile taxonomy. MUST stay identical to server/occupant-taxonomy.js and dashboard/manage.html.
   <option value> holds the short code; the payload stores the readable label. */
const ROLES = {
  Student:             'Student',
  Faculty:             'Faculty / Teaching Staff',
  AdminStaff:          'Non-Teaching Staff / Administrative',
  SecurityMaintenance: 'Security / Maintenance',
  Visitor:             'Visitor / Guest',
};
const DEPTS = {
  CCS:          'College of Computer Studies (CCS)',
  CRT:          'College of Radiologic Technology (CRT)',
  CPT:          'College of Physical Therapy (CPT)',
  PSY:          'Department of Psychology',
  AdminOffice:  'Administrative / Non-Teaching Office',
  SecurityDept: 'Security / Maintenance Department',
  Others:       'Others',
};
// Which departments each role may pick (one entry = set automatically and locked)
const ROLE_DEPTS = {
  Student:             ['CCS', 'CRT', 'CPT', 'PSY', 'Others'],
  Faculty:             ['CCS', 'CRT', 'CPT', 'PSY', 'Others'],
  AdminStaff:          ['AdminOffice'],
  SecurityMaintenance: ['SecurityDept'],
  Visitor:             ['Others'],
};
const OTHERS_PREFIX = 'Others: ';
// OLFU Google account type (from the server, which reads the verified email domain; the email itself never
// reaches this page). MUST stay identical to ACCOUNT_RULES in server/occupant-taxonomy.js, which enforces it too.
//  student  (@student.fatima.edu.ph): role locked to Student · CCS / CRT / CPT / Psychology only (no "Others") · numeric Student ID
//  employee (@fatima.edu.ph): staff roles only · departments follow ROLE_DEPTS
//  null (access code / survey card / older records): every role, as before
const ACCOUNT_RULES = {
  student:  { roles: ['Student'], depts: { Student: ['CCS', 'CRT', 'CPT', 'PSY'] } },
  employee: { roles: ['Faculty', 'AdminStaff', 'SecurityMaintenance'], depts: {} },
};
let ACCOUNT = null;
const deptsFor = role => (ACCOUNT_RULES[ACCOUNT] && ACCOUNT_RULES[ACCOUNT].depts[role]) || ROLE_DEPTS[role] || [];
// Older saved profiles used these labels; map them to the current codes when possible.
const LEGACY_ROLE = { 'Faculty': 'Faculty', 'Non-Teaching Staff': 'AdminStaff', 'Security Guard': 'SecurityMaintenance', 'Maintenance Staff': 'SecurityMaintenance' };
const LEGACY_DEPT = { 'Administration': 'AdminOffice' };
const codeOf = (map, label) => Object.keys(map).find(k => map[k] === label);

const roleSel = $('inp-role'), deptSel = $('inp-dept'), deptBox = $('dept-box');
const deptNote = $('dept-note'), otherWrap = $('dept-other-wrap'), otherInp = $('deptOther');

// "Others": reveal an EMPTY, required text box (no pre-filled value) and move the cursor into it.
/**
 * Shows the required "Others" text box only when Department = Others.
 * @param {boolean} fromUser Move the cursor into the box (user action).
 */
function syncOtherField(fromUser) {
  const show = deptSel.value === 'Others';
  otherWrap.hidden = !show;
  otherInp.required = show;
  if (!show) { otherInp.value = ''; clearFieldError('deptOther'); return; }
  if (fromUser) requestAnimationFrame(() => otherInp.focus());
}
// Role list for the account type. Student accounts: one locked option. Employees: the three staff roles.
/**
 * Rebuilds the Role list for the Google account type (student: locked to Student; employee: staff roles).
 * @param {string} [preferred] Role code to keep selected when allowed.
 */
function applyAccountToRole(preferred) {
  const rule = ACCOUNT_RULES[ACCOUNT];
  const codes = rule ? rule.roles : Object.keys(ROLES);
  const want = preferred !== undefined ? preferred : roleSel.value;
  const locked = codes.length === 1;
  roleSel.innerHTML = (locked ? '' : `<option value="">${ACCOUNT === 'employee' ? 'Select your position...' : 'Select your role...'}</option>`) +
    codes.map(c => `<option value="${c}">${ROLES[c]}</option>`).join('');
  roleSel.value = locked ? codes[0] : (codes.includes(want) ? want : '');
  roleSel.disabled = locked;
  $('role-box').classList.toggle('locked', locked);
  $('role-icon-open').style.display = locked ? 'none' : 'flex';
  $('role-icon-lock').style.display = locked ? 'flex' : 'none';
  const note = $('role-note');
  note.hidden = !ACCOUNT;
  note.textContent = ACCOUNT === 'student' ? 'Student · Verified from your OLFU student Google account.'
    : ACCOUNT === 'employee' ? 'Employee positions only, from your OLFU employee Google account.' : '';
  if (locked) clearFieldError('role');
}
// Rebuild the Department list for the chosen role (options that do not apply are removed, not just greyed)
/**
 * Rebuilds the Department list for the selected role (one option = set and locked).
 * @param {boolean} fromUser
 */
function applyRoleToDepartment(fromUser) {
  const role = roleSel.value;
  const allowed = deptsFor(role);
  const prev = deptSel.value;
  const locked = allowed.length === 1;
  if (!role) deptSel.innerHTML = '<option value="">Select your role first</option>';
  else if (locked) deptSel.innerHTML = `<option value="${allowed[0]}">${DEPTS[allowed[0]]}</option>`;
  else deptSel.innerHTML = '<option value="">Select department...</option>' +
    allowed.map(c => `<option value="${c}">${DEPTS[c]}</option>`).join('');
  deptSel.value = locked ? allowed[0] : (allowed.includes(prev) ? prev : '');
  deptSel.disabled = !role || locked;
  deptBox.classList.toggle('locked', locked);
  $('dept-icon-open').style.display = locked ? 'none' : 'flex';
  $('dept-icon-lock').style.display = locked ? 'flex' : 'none';
  deptNote.hidden = !locked;
  deptNote.textContent = !locked ? '' : (allowed[0] === 'Others'
    ? `Set automatically for ${ROLES[role]}. Describe your visit or affiliation below.`
    : `Set automatically for ${ROLES[role]}.`);
  if (locked) clearFieldError('dept');
  syncOtherField(fromUser);
}
roleSel.addEventListener('change', () => { clearFieldError('role'); applyRoleToDepartment(true); });
deptSel.addEventListener('change', () => { clearFieldError('dept'); syncOtherField(true); });
otherInp.addEventListener('input', () => clearFieldError('deptOther'));
