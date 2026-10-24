/**
 * @file dashboard/js/pages/settings/settings-user-edit.js
 * @description User Management (Super Admin): edit another account's role and/or reset its password.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → settings-config → settings-commands → settings-users → settings-user-edit → settings-init.
 * The start-up calls are in settings-init.js (loaded last) so every function they reach is already defined.
 */
/* ── Edit User (PUT /api/auth/users/:username) — role and/or password reset for OTHER staff ── */
let umEditTarget = null;
/**
 * Opens Edit User (the only Super Admin's role is locked).
 * @param {string} username
 */
function openEditUser(username){
  const me = sessionStorage.getItem('safe_user') || '';
  if (username === me){ openMyProfile(); return; }              // own account → My Profile (current password required)
  const u = umUsers.find(x => x.username === username);
  if (!u) { showToast('✗ Account not found. Refresh the list.', false); return; }
  const supers = umUsers.filter(x => x.role === 'superadmin').length;
  umEditTarget = u;
  document.getElementById('um-edit-username').value = u.username;
  const sel = document.getElementById('um-edit-role');
  const hint = document.getElementById('um-edit-role-hint');
  sel.value = u.role;
  const lock = (u.role === 'superadmin' && supers <= 1)
    ? 'This is the only Super Admin. Add another Super Admin before changing this role.' : '';
  sel.disabled = !!lock;
  hint.textContent = lock; hint.hidden = !lock;
  const pw = document.getElementById('um-edit-password');
  pw.value = ''; pw.type = 'password'; umFieldErr('um-edit-password', '');
  const tg = document.querySelector('#um-edit-modal .sx-pass-toggle'); if (tg) tg.textContent = 'Show';
  const save = document.getElementById('um-edit-save');
  save.disabled = false; save.textContent = 'Save changes';
  safeModal.open('um-edit-modal', sel.disabled ? pw : sel);
}
/**
 * Saves role / password changes (PUT /api/auth/users/:username).
 * @param {Event} [ev]
 * @returns {Promise<void>}
 */
async function saveEditUser(ev){
  if (ev) ev.preventDefault();
  const save = document.getElementById('um-edit-save');
  if (!umEditTarget || save.disabled) return;
  const username = umEditTarget.username;
  const sel = document.getElementById('um-edit-role');
  const role = sel.value;
  const password = document.getElementById('um-edit-password').value;
  const roleChanged = !sel.disabled && role !== umEditTarget.role;
  umFieldErr('um-edit-password', '');
  if (password && password.length < 6){ umFieldErr('um-edit-password', 'Use at least 6 characters.'); document.getElementById('um-edit-password').focus(); return; }
  if (!roleChanged && !password){ showToast('No changes to save'); safeModal.close('um-edit-modal'); return; }
  const payload = {};
  if (roleChanged) payload.role = role;
  if (password) payload.password = password;
  save.disabled = true; save.textContent = 'Saving…';
  let res = null;
  try {
    const r = await fetch(`${API}/auth/users/${encodeURIComponent(username)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    });
    res = await r.json().catch(() => null);
    if (!r.ok && res && !res.message && res.error) res.message = res.error === 'Forbidden' ? 'Super Admin access required' : res.error;
  } catch { res = null; }
  if (res && res.success){
    const parts = [];
    if (roleChanged) parts.push(`role set to ${umRoleLabel(role)}`);
    if (password) parts.push('password reset');
    safeModal.close('um-edit-modal');
    showToast(`✓ '${username}' updated: ${parts.join(', ')}`);
    loadUsers();
  } else {
    save.disabled = false; save.textContent = 'Save changes';
    showToast('✗ ' + ((res && res.message) || 'Failed to update user'), false);
  }
}
(function initUserModals(){
  const addF = document.getElementById('um-add-form'), editF = document.getElementById('um-edit-form');
  if (addF) addF.addEventListener('submit', addUser);
  if (editF) editF.addEventListener('submit', saveEditUser);
  const em = document.getElementById('um-edit-modal');
  if (em) em.addEventListener('sx-close', () => { document.getElementById('um-edit-password').value = ''; umEditTarget = null; });
  const am = document.getElementById('um-add-modal');
  if (am) am.addEventListener('sx-close', () => { document.getElementById('um-password').value = ''; });
  ['um-username', 'um-password', 'um-edit-password'].forEach(id => {
    const el = document.getElementById(id); if (el) el.addEventListener('input', () => umFieldErr(id, ''));
  });
})();

/**
 * Shows or hides a password field. Used by onclick handlers.
 * @param {string} id
 * @param {HTMLElement} btn
 */
function togglePass(id, btn) {
  const inp = document.getElementById(id);
  if (inp.type === 'password') {
    inp.type = 'text';
    btn.textContent = 'Hide';
  } else {
    inp.type = 'password';
    btn.textContent = 'Show';
  }
}
