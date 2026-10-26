// SAFE System — occupant Role / Department taxonomy (single source for the server).
// MUST stay identical to safe-alert/register.html (ROLES, DEPTS, ROLE_DEPTS) and
// dashboard/manage.html (OCC_ROLES, OCC_DEPTS, OCC_ROLE_DEPTS). Records store the readable labels.
'use strict';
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
// One entry = department is set automatically and locked for that role
const ROLE_DEPTS = {
  Student:             ['CCS', 'CRT', 'CPT', 'PSY', 'Others'],
  Faculty:             ['CCS', 'CRT', 'CPT', 'PSY', 'Others'],
  AdminStaff:          ['AdminOffice'],
  SecurityMaintenance: ['SecurityDept'],
  Visitor:             ['Others'],
};
const OTHERS_PREFIX = 'Others: ';
const FLOORS = ['Ground Floor', '2nd Floor', '3rd Floor', '4th Floor', '5th Floor'];

const codeOf = (map, label) => Object.keys(map).find(k => map[k] === label);

// Validate a (role label, department label) pair. Returns the normalized labels or an error string.
function checkRoleDept(roleLabel, deptLabel) {
  const rc = codeOf(ROLES, roleLabel);
  if (!rc) return { error: 'Invalid role' };
  const d = String(deptLabel || '').replace(/[<>"`]/g, '').replace(/\s+/g, ' ').trim();
  const allowed = ROLE_DEPTS[rc];
  if (d.startsWith(OTHERS_PREFIX)) {
    const txt = d.slice(OTHERS_PREFIX.length).trim().slice(0, 60);
    if (!allowed.includes('Others') || txt.length < 2) return { error: 'Invalid department' };
    return { role: ROLES[rc], department: OTHERS_PREFIX + txt };
  }
  const dc = codeOf(DEPTS, d);
  if (!dc || dc === 'Others' || !allowed.includes(dc)) return { error: 'Invalid department for this role' };
  return { role: ROLES[rc], department: DEPTS[dc] };
}

// OLFU Google Workspace account type, from the VERIFIED email domain (exact match, no suffix match).
// Only the type is stored on the record; the email address itself is never stored.
const ACCOUNT_DOMAINS = { 'student.fatima.edu.ph': 'student', 'fatima.edu.ph': 'employee' };
// What each account type may hold. MUST stay identical to ACCOUNT_RULES in safe-alert/register.html.
//  student : role locked to Student · department one of the four academic units (CCS, CRT, CPT, Psychology) (no "Others") · numeric Student ID
//  employee: Faculty / Teaching Staff, Non-Teaching Staff / Administrative or Security / Maintenance
//            (departments follow ROLE_DEPTS: Faculty may use "Others", the other two are locked)
const ACCOUNT_RULES = {
  student:  { roles: ['Student'], depts: { Student: ['CCS', 'CRT', 'CPT', 'PSY'] }, idPattern: /^\d{4,32}$/ },
  employee: { roles: ['Faculty', 'AdminStaff', 'SecurityMaintenance'], depts: {} },
};
function accountTypeOfEmail(email) {
  const e = String(email || '').toLowerCase();
  return e.includes('@') ? (ACCOUNT_DOMAINS[e.slice(e.lastIndexOf('@') + 1)] || null) : null;
}
// Returns an error message when (role, department) is not allowed for this account type, else null.
// An unknown type (codes, legacy records, other allowed domains) keeps the general ROLE_DEPTS rules.
function checkAccountProfile(type, roleLabel, deptLabel) {
  const rule = ACCOUNT_RULES[type];
  if (!rule) return null;
  const rc = codeOf(ROLES, roleLabel);
  if (!rule.roles.includes(rc)) return type === 'student'
    ? 'Student accounts are registered with the role Student.'
    : 'Employee accounts must choose Faculty / Teaching Staff, Non-Teaching Staff / Administrative or Security / Maintenance.';
  const allowed = rule.depts[rc];
  if (allowed && !allowed.includes(codeOf(DEPTS, deptLabel))) return 'Choose your college or department: CCS, CRT, CPT or Psychology.';
  return null;
}

module.exports = { ROLES, DEPTS, ROLE_DEPTS, OTHERS_PREFIX, FLOORS, checkRoleDept,
                   ACCOUNT_RULES, accountTypeOfEmail, checkAccountProfile };
