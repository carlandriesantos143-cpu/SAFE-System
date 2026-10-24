/**
 * @file safe-alert/js/pages/register/register-erase.js
 * @description Self-erasure dialog (RA 10173 right to erasure) and the Back button.
 * register.html loads these files in order: register-fields → register-validation → register-screens → register-qr →
 * register-qr-file → register-erase → register-sso → register-submit, then register-install-guide. Shared state (FLOW, CODE_STEP, ACCOUNT, googleCredential,
 * selectedFloorValue, $) is declared in register-fields.js as top-level let/const, which classic scripts share.
 */
// ── Self-erasure (RA 10173): step 1 = Danger Zone link, step 2 = this dialog ──
const eraseDlg = $('erase-dialog');
/** Opens the confirmation dialog with the safe choice focused. */
function openErase() {
  $('erase-error').hidden = true;
  const c = $('btn-erase-confirm'); c.disabled = false; c.textContent = 'Yes, Delete Everything';
  if (eraseDlg.showModal) eraseDlg.showModal(); else eraseDlg.setAttribute('open', '');
  $('btn-erase-keep').focus();                         // safe choice has default focus
}
/** Closes the confirmation dialog. */
function closeErase() { if (eraseDlg.close) eraseDlg.close(); else eraseDlg.removeAttribute('open'); $('btn-erase-open').focus(); }
$('btn-erase-open').addEventListener('click', openErase);
$('btn-erase-keep').addEventListener('click', closeErase);
eraseDlg.addEventListener('click', e => { if (e.target === eraseDlg) closeErase(); });   // tap on the backdrop
$('btn-erase-confirm').addEventListener('click', async () => {
  const btn = $('btn-erase-confirm'), err = $('erase-error');
  btn.disabled = true; btn.textContent = 'Deleting…'; err.hidden = true;
  const r = await API.send('POST', '/pwa/forget', { device_token: DeviceToken.get(), fcm_token: FCMStore.get() || undefined });
  // 401 = the server no longer links this phone to anyone (e.g. already removed by an admin): only the phone copy is left
  if (!r.ok && r.status !== 401) {
    btn.disabled = false; btn.textContent = 'Yes, Delete Everything';
    err.textContent = r.status === 0
      ? 'No connection, so nothing was deleted yet. Try again when you are online, or ask the Building Safety Officer to remove your record.'
      : (r.data.message || 'The server could not delete your profile. Please try again.');
    err.hidden = false; return;
  }
  await unsubscribePush();
  eraseLocalEverything();
  if (eraseDlg.close) eraseDlg.close();
  showToast('Your profile has been removed.', 2000);
  setTimeout(() => window.location.replace('register.html?erased=1'), 1500);
});
$('btn-back').addEventListener('click', showAuthScreen);
