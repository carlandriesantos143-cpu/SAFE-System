/**
 * @file dashboard/js/pages/settings/settings-users.js
 * @description User Management (Super Admin): account list with pagination, Add New User and Delete.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → settings-config → settings-commands → settings-users → settings-user-edit → settings-init.
 * The start-up calls are in settings-init.js (loaded last) so every function they reach is already defined.
 */
/* ── User Management (Super Admin only) ── */
/**
 * @param {*} v
 * @returns {string} HTML-escaped text.
 */
function umEsc(v){ return String(v==null?'':v).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])); }
/**
 * @param {string} r Role key.
 * @returns {string} Display label.
 */
function umRoleLabel(r){ return r==='superadmin' ? 'Super Admin (IT)' : r==='buildingadmin' ? 'Building Safety Officer' : r; }

// Client-side pagination for the accounts table (UM_PER_PAGE rows per page)
const UM_PER_PAGE = 10;
let umPage = 1, umUsers = [];
/**
 * @param {number} dir -1 or 1.
 */
function umChangePage(dir){ umPage = Math.max(1, umPage + dir); renderUsers(); }
/** Loads accounts (GET /api/auth/users). @returns {Promise<void>} */
async function loadUsers(){
  const tb = document.getElementById('um-tbody');
  if (!tb) return;
  try {
    const users = await fetch(`${API}/auth/users`).then(r => r.ok ? r.json() : Promise.reject(r.status));
    umUsers = Array.isArray(users) ? users : [];
    renderUsers();
  } catch(e){
    document.getElementById('um-pager').hidden = true;
    tb.innerHTML = '<tr><td colspan="3" style="padding:14px 8px;color:#B91C1C;">Could not load users (Super Admin only).</td></tr>';
  }
}
/** Renders the current page of accounts (own account opens My Profile). */
function renderUsers(){
  const tb = document.getElementById('um-tbody');
  const pg = document.getElementById('um-pager');
  const users = umUsers;
  {
    const me = sessionStorage.getItem('safe_user') || '';
    if (!users.length){
      pg.hidden = true;
      tb.innerHTML = '<tr><td colspan="3" style="padding:14px 8px;color:#64748B;">No accounts yet.</td></tr>'; return;
    }
    const pages = Math.max(1, Math.ceil(users.length / UM_PER_PAGE));
    if (umPage > pages) umPage = pages;
    pg.hidden = users.length <= UM_PER_PAGE;
    document.getElementById('um-page-info').textContent = `Page ${umPage} of ${pages} · ${users.length} accounts`;
    document.getElementById('um-prev').disabled = umPage <= 1;
    document.getElementById('um-next').disabled = umPage >= pages;
    tb.innerHTML = users.slice((umPage - 1) * UM_PER_PAGE, umPage * UM_PER_PAGE).map(u => {
      const isMe = u.username === me;
      const badge = u.role === 'superadmin' ? 'badge orange' : 'badge info';
      const safeName = umEsc(u.username);
      const jsName = safeName.replace(/'/g, "\\'");
      return `<tr style="border-top:1px solid #E2E8F0;">
        <td style="padding:9px 8px;color:#0F172A;font-weight:600;">${safeName}${isMe ? ' <span style="color:#64748B;font-weight:400;">(you)</span>' : ''}</td>
        <td style="padding:9px 8px;"><span class="${badge}"><span class="dot"></span>${umRoleLabel(u.role)}</span></td>
        <td style="padding:9px 8px;text-align:right;">
          <div class="um-actions">
            ${isMe
              ? '<button type="button" class="btn btn-secondary um-act" onclick="openMyProfile()">My Profile</button>'
              : `<button type="button" class="btn btn-secondary um-act" data-user="${safeName}" onclick="openEditUser(this.dataset.user)">Edit</button>
                 <button type="button" class="btn btn-danger um-act" onclick="deleteUser('${jsName}')">Delete</button>`}
          </div>
        </td></tr>`;
    }).join('');
  }
}

/* Field-level error helper for the Add/Edit modals */
/**
 * Shows or clears a field error in the Add / Edit modals.
 * @param {string} id
 * @param {string} [msg]
 */
function umFieldErr(id, msg){
  const inp = document.getElementById(id), e = document.getElementById(id + '-err');
  if (e) e.textContent = msg || '';
  if (inp){ inp.classList.toggle('is-invalid', !!msg); inp.setAttribute('aria-invalid', msg ? 'true' : 'false'); }
}
/** Opens the shell's My Profile modal. */
function openMyProfile(){
  if (window.safeOpenProfile) window.safeOpenProfile();
  else showToast('✗ Open My Profile from the account menu (bottom left)', false);
}

/* ── Add New User (POST /api/auth/users; create only, duplicates rejected with 409) ── */
const UM_NAME_RX = /^[A-Za-z0-9._@-]{3,64}$/;
/** Opens the Add New User modal with empty fields. */
function openAddUser(){
  ['um-username', 'um-password'].forEach(id => { const el = document.getElementById(id); el.value = ''; umFieldErr(id, ''); });
  const pw = document.getElementById('um-password'); pw.type = 'password';
  const tg = document.querySelector('#um-add-modal .sx-pass-toggle'); if (tg) tg.textContent = 'Show';
  document.getElementById('um-role').value = 'buildingadmin';
  const save = document.getElementById('um-add-save'); save.disabled = false; save.textContent = 'Create account';
  safeModal.open('um-add-modal', 'um-username');
}
/**
 * Validates and creates an account (POST /api/auth/users; 409 = username taken).
 * @param {Event} [ev]
 * @returns {Promise<void>}
 */
async function addUser(ev){
  if (ev) ev.preventDefault();
  const save = document.getElementById('um-add-save');
  if (save.disabled) return;
  const username = document.getElementById('um-username').value.trim();
  const password = document.getElementById('um-password').value;
  const role     = document.getElementById('um-role').value;
  umFieldErr('um-username', ''); umFieldErr('um-password', '');
  let bad = null;
  if (!username){ umFieldErr('um-username', 'Enter a username.'); bad = bad || 'um-username'; }
  else if (!UM_NAME_RX.test(username)){ umFieldErr('um-username', 'Use 3–64 characters: letters, numbers, dot, underscore, @ or hyphen.'); bad = bad || 'um-username'; }
  else if (umUsers.some(u => u.username === username)){ umFieldErr('um-username', 'This username is already taken.'); bad = bad || 'um-username'; }
  if (!password){ umFieldErr('um-password', 'Enter a password.'); bad = bad || 'um-password'; }
  else if (password.length < 6){ umFieldErr('um-password', 'Use at least 6 characters.'); bad = bad || 'um-password'; }
  if (bad){ document.getElementById(bad).focus(); return; }

  save.disabled = true; save.textContent = 'Creating…';
  let res = null, status = 0;
  try {
    const r = await fetch(`${API}/auth/users`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, role })
    });
    status = r.status; res = await r.json().catch(() => null);
  } catch { res = null; }
  if (res && res.success){
    safeModal.close('um-add-modal');
    showToast(`✓ Account '${username}' created (${umRoleLabel(role)})`);
    loadUsers();
    return;
  }
  save.disabled = false; save.textContent = 'Create account';
  const msg = (res && res.message) || (status === 403 ? 'Super Admin access required' : 'Failed to create user');
  if (status === 409 || (res && res.code === 'invalid_username')){ umFieldErr('um-username', msg); document.getElementById('um-username').focus(); }
  else if (res && res.code === 'weak_password'){ umFieldErr('um-password', msg); document.getElementById('um-password').focus(); }
  else showToast('✗ ' + msg, false);
}

/**
 * Deletes an account after confirmation.
 * @param {string} username
 * @returns {Promise<void>}
 */
async function deleteUser(username){
  const confirmed = await showCustomConfirm({
    title: `Delete account "${username}"?`,
    message: 'They will lose dashboard access immediately. This cannot be undone.',
    confirmText: 'Delete account', type: 'danger',
  });
  if (!confirmed) return;
  const res = await fetch(`${API}/auth/users/${encodeURIComponent(username)}`, { method: 'DELETE' })
    .then(r => r.json()).catch(() => null);
  if (res && res.success){ showToast(`\u2713 Account '${username}' deleted`); loadUsers(); }
  else { showToast('\u2717 ' + ((res && res.message) || 'Failed to delete user'), false); }
}
