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
  AdminOffice:  'Administrative / Non-Teaching Office',
  SecurityDept: 'Security / Maintenance Department',
  Others:       'Others',
};
// One entry = department is set automatically and locked for that role
const ROLE_DEPTS = {
  Student:             ['CCS', 'CRT', 'CPT', 'Others'],
  Faculty:             ['CCS', 'CRT', 'CPT', 'Others'],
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

module.exports = { ROLES, DEPTS, ROLE_DEPTS, OTHERS_PREFIX, FLOORS, checkRoleDept };
