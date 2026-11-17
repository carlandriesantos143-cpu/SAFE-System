/**
 * @file dashboard/js/pages/manage/manage-add-occupant.js
 * @description Manage: role / department taxonomy, filter options and the Add Occupant / Visitor form (issues a single-use access code).
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → manage-common → manage-building → manage-floorplans → manage-occupants →
 * manage-passcodes → manage-unaccounted → manage-headcount → manage-export → manage-add-occupant → manage-tabs → manage-init.
 * OCC_ROLES / OCC_DEPTS / OCC_ROLE_DEPTS must stay identical to server/occupant-taxonomy.js and the PWA form.
 */
// ── Roles/Departments + Manual Add Occupant (Feature G) ──
/* Demographic Profile taxonomy. MUST stay identical to safe-alert/register.html (ROLES, DEPTS, ROLE_DEPTS),
   server/occupant-taxonomy.js and GET /api/pwa/roles + /api/pwa/departments. Records store the readable LABELS, never the codes,
   so the table, filters and CSV export show formal names. Defined here (not fetched) so the filters and
   the Add form are correct even before the server is restarted. */
const OCC_ROLES = {
  Student:             'Student',
  Faculty:             'Faculty / Teaching Staff',
  AdminStaff:          'Non-Teaching Staff / Administrative',
  SecurityMaintenance: 'Security / Maintenance',
  Visitor:             'Visitor / Guest',
};
const OCC_DEPTS = {
  CCS:          'College of Computer Studies (CCS)',
  CRT:          'College of Radiologic Technology (CRT)',
  CPT:          'College of Physical Therapy (CPT)',
  PSY:          'Department of Psychology',
  AdminOffice:  'Administrative / Non-Teaching Office',
  SecurityDept: 'Security / Maintenance Department',
  Others:       'Others',
};
const OCC_ROLE_DEPTS = {
  Student:             ['CCS', 'CRT', 'CPT', 'PSY', 'Others'],
  Faculty:             ['CCS', 'CRT', 'CPT', 'PSY', 'Others'],
  AdminStaff:          ['AdminOffice'],
  SecurityMaintenance: ['SecurityDept'],
  Visitor:             ['Others'],
};
const OCC_OTHERS_PREFIX = 'Others: ';
const OCC_OTHERS_DEFAULT = 'Visitor / Guest';

/** Fills the role / department filters and the Add form role list. */
function loadRolesDepts() {
  // Filters match on the stored label, so their option values are the labels
  const rOpts = Object.values(OCC_ROLES).map(r => `<option value="${r}">${r}</option>`).join('');
  const dOpts = Object.values(OCC_DEPTS).map(d => `<option value="${d}">${d}</option>`).join('');
  document.getElementById('occ-filter-role').innerHTML = '<option value="">All roles</option>' + rOpts;
  document.getElementById('occ-filter-dept').innerHTML = '<option value="">All departments</option>' + dOpts;
  syncDeptFilter();
  // Add form uses the codes (like the PWA) and converts to labels on save
  // Regular mode lists the 4 occupant roles; visitors use the "Visitor / Guest" toggle instead
  document.getElementById('add-role').innerHTML = '<option value="">Select role...</option>' +
    Object.keys(OCC_ROLES).filter(c => c !== 'Visitor').map(c => `<option value="${c}">${OCC_ROLES[c]}</option>`).join('');
  applyAddRole();
}
/**
 * @param {string} id
 * @param {string} [msg]
 */
function addFieldErr(id, msg) {
  const el = document.getElementById(id), e = document.getElementById(id + '-err');
  if (e) e.textContent = msg || '';
  if (el) { el.classList.toggle('is-invalid', !!msg); el.setAttribute('aria-invalid', msg ? 'true' : 'false'); }
}
// "Others": reveal the text box, pre-fill "Visitor / Guest" and select it (one keystroke replaces it)
/**
 * Shows the "Others" text box (pre-filled with Visitor / Guest).
 * @param {boolean} [fromUser]
 */
function syncAddOther(fromUser) {
  const show = document.getElementById('add-dept').value === 'Others';
  const inp = document.getElementById('add-dept-other');
  document.getElementById('add-dept-other-wrap').hidden = !show;
  if (!show) { inp.value = ''; addFieldErr('add-dept-other', ''); return; }
  if (fromUser) {
    if (!inp.value.trim()) inp.value = OCC_OTHERS_DEFAULT;
    requestAnimationFrame(() => { inp.focus(); inp.select(); });
  }
}
// Dependent dropdown: rebuild Department for the chosen Role (same behaviour as the PWA form)
/**
 * Rebuilds the department list for the selected role.
 * @param {boolean} [fromUser]
 */
function applyAddRole(fromUser) {
  const roleSel = document.getElementById('add-role'), deptSel = document.getElementById('add-dept');
  const note = document.getElementById('add-dept-note');
  const role = roleSel.value, allowed = OCC_ROLE_DEPTS[role] || [], prev = deptSel.value;
  const locked = allowed.length === 1;
  if (!role) deptSel.innerHTML = '<option value="">Select a role first</option>';
  else if (locked) deptSel.innerHTML = `<option value="${allowed[0]}">${OCC_DEPTS[allowed[0]]}</option>`;
  else deptSel.innerHTML = '<option value="">Select department...</option>' +
    allowed.map(c => `<option value="${c}">${OCC_DEPTS[c]}</option>`).join('');
  deptSel.value = locked ? allowed[0] : (allowed.includes(prev) ? prev : '');
  deptSel.disabled = !role || locked;
  note.hidden = !locked;
  note.textContent = !locked ? '' : (allowed[0] === 'Others'
    ? `Set automatically for ${OCC_ROLES[role]}. Describe the visit or affiliation below.`
    : `Set automatically for ${OCC_ROLES[role]}.`);
  if (locked) addFieldErr('add-dept', '');
  syncAddOther(fromUser);
}
document.getElementById('add-role').addEventListener('change', () => { addFieldErr('add-role', ''); applyAddRole(true); });
document.getElementById('add-dept').addEventListener('change', () => { addFieldErr('add-dept', ''); syncAddOther(true); });
document.getElementById('add-dept-other').addEventListener('input', () => addFieldErr('add-dept-other', ''));

// ── Strict integer-only input lock for Student/Employee ID and Contact Number ──
function bindDigitsOnly(id, maxLen, normalizePhone) {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key.length === 1 && !/[0-9]/.test(e.key)) e.preventDefault();
  });
  el.addEventListener('beforeinput', e => {
    if (e.data && /[^0-9]/.test(e.data) && !(normalizePhone && /^\+?639\d*$/.test(e.data.replace(/\s+/g, '')))) {
      e.preventDefault();
    }
  });
  el.addEventListener('input', function () {
    let v = this.value;
    if (normalizePhone) v = v.replace(/^\+?639/, '09');
    const cleaned = v.replace(/\D/g, '').slice(0, maxLen);
    if (this.value !== cleaned) this.value = cleaned;
  });
  el.addEventListener('paste', function (e) {
    e.preventDefault();
    let text = (e.clipboardData || window.clipboardData).getData('text') || '';
    if (normalizePhone) text = text.trim().replace(/^\+?639/, '09');
    const digits = text.replace(/\D/g, '');
    const start = this.selectionStart || 0;
    const end = this.selectionEnd || 0;
    this.value = (this.value.slice(0, start) + digits + this.value.slice(end)).replace(/\D/g, '').slice(0, maxLen);
  });
}
bindDigitsOnly('add-id', 15, false);
bindDigitsOnly('add-contact', 11, true);

// ── Occupant type toggle (Regular / Visitor) ──
let addKind = 'regular';
/**
 * Switches the form between Regular occupant and Visitor / Guest.
 * @param {"regular"|"visitor"} kind
 * @param {boolean} [focusBtn]
 */
function setAddKind(kind, focusBtn) {
  addKind = kind === 'visitor' ? 'visitor' : 'regular';
  const vis = addKind === 'visitor';
  document.querySelectorAll('.kind-opt').forEach(b => {
    const on = b.dataset.kind === addKind;
    b.setAttribute('aria-checked', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1;
    if (on && focusBtn) b.focus();
  });
  document.querySelectorAll('#add-occupant-modal [data-kind-only]').forEach(el => { el.hidden = el.dataset.kindOnly !== addKind; });
  document.getElementById('add-kind-note').hidden = !vis;
  document.getElementById('add-title').textContent = vis ? 'Add Visitor / Guest' : 'Add Occupant';
  document.getElementById('add-name-label').textContent = vis ? 'Visitor Name / Description *' : 'Full Name *';
  document.getElementById('add-name').placeholder = vis ? 'e.g. Parent - Maria Santos, Contractor / Aircon Tech' : 'e.g. Juan Dela Cruz';
  document.getElementById('add-floor-label').textContent = vis ? 'Visiting Floor *' : 'Floor *';
  document.getElementById('add-submit').textContent = vis ? 'Generate Visitor Pass Code' : 'Add Occupant';
  ['add-role','add-dept','add-dept-other'].forEach(id => addFieldErr(id, ''));
}
document.querySelector('.kind-seg').addEventListener('click', e => {
  const b = e.target.closest('.kind-opt'); if (b) setAddKind(b.dataset.kind);
});
document.querySelector('.kind-seg').addEventListener('keydown', e => {
  if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) {
    e.preventDefault(); setAddKind(addKind === 'visitor' ? 'regular' : 'visitor', true);
  }
});

/** Opens the Add Occupant modal with an empty form. */
function openAddOccupant() {
  ['add-name','add-id','add-contact','add-dept-other'].forEach(id => document.getElementById(id).value = '');
  ['add-role','add-floor'].forEach(id => document.getElementById(id).value = '');
  ['add-role','add-dept','add-dept-other'].forEach(id => addFieldErr(id, ''));
  applyAddRole();
  setAddKind('regular');
  document.getElementById('add-occupant-modal').classList.add('show');
  setTimeout(() => document.getElementById('add-name').focus(), 0);
}
/** Closes the Add Occupant modal. */
function closeAddOccupant() { document.getElementById('add-occupant-modal').classList.remove('show'); }
/**
 * @param {HTMLElement} btn
 * @returns {Promise<boolean>}
 */
async function saveOccupant(btn) { return withBusy(btn, saveOccupantNow); }
/** Validates and creates the occupant (POST /api/pwa/occupant), then shows the issued code. @returns {Promise<boolean>} */
async function saveOccupantNow() {
  const name    = document.getElementById('add-name').value.trim();
  const id      = document.getElementById('add-id').value.trim();
  const contact = document.getElementById('add-contact').value.trim();
  const roleCode = document.getElementById('add-role').value;
  const deptCode = document.getElementById('add-dept').value;
  const deptOther = document.getElementById('add-dept-other').value.replace(/\s+/g, ' ').trim();
  const floor   = document.getElementById('add-floor').value;
  if (addKind === 'visitor') return saveVisitorNow(name, contact, floor);
  if (!name || !id) { showToast('Full Name and ID are required', false); return false; }
  if (!/^[0-9]{3,15}$/.test(id)) { showToast('Student / Employee ID must contain numbers only', false); document.getElementById('add-id').focus(); return false; }
  if (contact && !/^09\d{9}$/.test(contact)) { showToast('Contact number must be an 11-digit PH mobile number starting with 09', false); document.getElementById('add-contact').focus(); return false; }
  // Same rules as the PWA register form
  if (!OCC_ROLES[roleCode]) { addFieldErr('add-role', 'Select a role.'); document.getElementById('add-role').focus(); return false; }
  if (!(OCC_ROLE_DEPTS[roleCode] || []).includes(deptCode)) { addFieldErr('add-dept', 'Select a department.'); document.getElementById('add-dept').focus(); return false; }
  if (deptCode === 'Others' && deptOther.length < 2) { addFieldErr('add-dept-other', 'Please specify the department.'); document.getElementById('add-dept-other').focus(); return false; }
  if (!floor) { showToast('Select the occupant\'s floor', false); document.getElementById('add-floor').focus(); return false; }
  const role = OCC_ROLES[roleCode];
  const dept = deptCode === 'Others' ? OCC_OTHERS_PREFIX + deptOther : OCC_DEPTS[deptCode];
  // Officer-issued enrollment: the server creates the record and returns a single-use access code ONCE.
  // The occupant enters it in SAFE Alert ("Use Visitor Access Code") to link their phone.
  const res = await fetch(`${API}/pwa/occupant`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, student_id: id, contact_number: contact, role, department: dept, floor })
  }).then(r => r.json()).catch(() => null);
  if (res?.success) {
    closeAddOccupant(); await loadOccupants();
    showIssuedCode(name, res.student_id || id, res.access_code, false, floor);
    return true;
  }
  showToast(`✗ Could not add occupant${res && res.message ? ' — ' + res.message : ''}`, false); return false;
}
// Visitor pass: name + visiting floor (+ optional contact). The server assigns the VIS-YYYY-NNN ID and
// binds role "Visitor / Guest" + department "Others: Visitor", so nothing else is sent.
/**
 * Creates a visitor pass (the server assigns VIS-YYYY-NNN), then shows the issued code.
 * @param {string} name
 * @param {string} contact
 * @param {string} floor
 * @returns {Promise<boolean>}
 */
async function saveVisitorNow(name, contact, floor) {
  if (!name) { showToast('Enter the visitor name or a short description', false); document.getElementById('add-name').focus(); return false; }
  if (contact && !/^09\d{9}$/.test(contact)) { showToast('Contact number must be an 11-digit PH mobile number starting with 09', false); document.getElementById('add-contact').focus(); return false; }
  if (!floor) { showToast('Select the visiting floor', false); document.getElementById('add-floor').focus(); return false; }
  const res = await fetch(`${API}/pwa/occupant`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'visitor', name, contact_number: contact, floor })
  }).then(r => r.json()).catch(() => null);
  if (res?.success) {
    closeAddOccupant(); await loadOccupants();
    showIssuedCode(name, res.student_id, res.access_code, true, floor);
    return true;
  }
  showToast(`✗ Could not create the visitor pass${res && res.message ? ' — ' + res.message : ''}`, false); return false;
}
// Modals: Esc or a click on the dimmed backdrop closes them
['contact-modal', 'add-occupant-modal'].forEach(id => {
  const m = document.getElementById(id);
  m.addEventListener('click', e => { if (e.target === m) m.classList.remove('show'); });
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') document.querySelectorAll('.modal-overlay.show').forEach(m => m.classList.remove('show'));
});