/**
 * @file dashboard/js/pages/manage/manage-init.js
 * @description Manage start-up: occupants, filters, responses and the adaptive refresh loop (5 s during an event, else 15 s).
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → manage-common → manage-building → manage-floorplans → manage-occupants →
 * manage-passcodes → manage-unaccounted → manage-headcount → manage-export → manage-add-occupant → manage-tabs → manage-init.
 */
// Init
loadOccupants();
loadRolesDepts();
loadHeadcount();
/* Adaptive refresh (audit #4): every 5 s while a drill or alarm is active or any response is open,
   so this list keeps pace with the 5 s help alerts in js/shell/shell-help-alerts.js; every 15 s when the building is quiet. */
/** @returns {boolean} True during an alarm / drill or while any response is open. */
function hcActive() {
  const pill = document.getElementById('shell-pill');
  return !!(pill && /\bis-(alarm|drill)\b/.test(pill.className)) || (respondedList && respondedList.length > 0);
}
(function hcLoop(){
  setTimeout(async () => { try { await loadHeadcount({ keepPage: true }); } finally { hcLoop(); } }, hcActive() ? 5000 : 15000);
})();
