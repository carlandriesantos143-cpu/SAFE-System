/**
 * @file dashboard/js/pages/settings/settings-init.js
 * @description Settings start-up: load values, poll sensor status every 5 s and load accounts for a Super Admin.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → settings-config → settings-commands → settings-users → settings-user-edit → settings-init.
 * The start-up calls are in settings-init.js (loaded last) so every function they reach is already defined.
 */
// ── Init ──────────────────────────────────────────────────────
loadSettings();
checkStatus();
setInterval(checkStatus, 5000);
if ((sessionStorage.getItem('safe_role') || 'superadmin') === 'superadmin') loadUsers();
