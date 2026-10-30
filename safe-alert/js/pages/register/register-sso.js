/**
 * @file safe-alert/js/pages/register/register-sso.js
 * @description OLFU Google sign-in (Google Identity Services, loaded only when the server allows it) and the enrollment finish step.
 * register.html loads these files in order: register-fields → register-validation → register-screens → register-qr →
 * register-qr-file → register-erase → register-sso → register-submit, then register-install-guide. Shared state (FLOW, CODE_STEP, ACCOUNT, googleCredential,
 * selectedFloorValue, $) is declared in register-fields.js as top-level let/const, which classic scripts share.
 */
// ── Google Identity Services: loaded ONLY when the server allows SSO (never in study mode) ──
/**
 * Loads Google Identity Services and renders the Sign in with Google button.
 * @param {{client_id: string, hd?: string}} cfg From GET /api/pwa/auth/mode.
 */
function loadGoogle(cfg) {
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.defer = true;
  s.onload = () => {
    try {
      google.accounts.id.initialize({
        client_id: cfg.client_id, hd: cfg.hd, callback: onGoogleCredential,
        ux_mode: 'popup', auto_select: false, cancel_on_tap_outside: true, context: 'signin',
      });
      const slot = $('gsi-btn');
      google.accounts.id.renderButton(slot, {
        theme: document.documentElement.getAttribute('data-theme') === 'dark' ? 'filled_black' : 'outline',
        size: 'large', text: 'signin_with', shape: 'rectangular', logo_alignment: 'left',
        width: Math.min(Math.max(slot.clientWidth, 240), 400),
      });
    } catch (e) { onGoogleUnavailable(); }
  };
  s.onerror = onGoogleUnavailable;
  document.head.appendChild(s);
}
/** Hides the Google button and points to the access-code option. */
function onGoogleUnavailable() {
  ['gsi-btn', 'gsi-label', 'or-divider'].forEach(id => $(id).hidden = true);
  authError('Google sign-in could not load (no connection?). You can still use a Visitor Access Code.');
}
/**
 * Sends the Google ID token to POST /api/pwa/auth/google; opens the profile step when the server asks for it.
 * @param {{credential: string}} resp Google callback payload.
 * @returns {Promise<void>}
 */
async function onGoogleCredential(resp) {
  googleCredential = resp && resp.credential;
  if (!googleCredential) return;
  authError('');
  const r = await API.send('POST', '/pwa/auth/google', { credential: googleCredential, device_token: localStorage.getItem(DeviceToken.KEY) || undefined });
  if (r.ok) return finishEnrollment(r.data, 'Signed in');
  if (r.data.code === 'profile_required') return showForm('google', { name: r.data.name, account_type: r.data.account_type });
  authError(r.status === 0 ? 'No connection. Signing in for the first time needs internet.' : (r.data.message || 'Sign-in failed. Please try again.'));
}

/**
 * Reads the `picture` URL from a Google ID token payload, for display only (the server verifies the token itself).
 * @param {string} credential Google ID token (JWT).
 * @returns {string|null}
 */
function googlePictureFrom(credential) {
  try {
    let b64 = String(credential).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))));
    return typeof json.picture === 'string' ? json.picture : null;
  } catch (e) { return null; }
}

/**
 * Saves the device token and profile from the server and opens Home.
 * After a Google sign-in, the profile photo URL is kept on this phone only (Avatar.PHOTO_KEY), never in safe_data.db.
 * @param {{device_token: string, profile: object}} data
 * @param {string} label Button text prefix ("Enrolled", "Signed in").
 */
function finishEnrollment(data, label) {
  DeviceToken.set(data.device_token);
  Profile.set(data.profile);
  try {
    const pic = googleCredential ? googlePictureFrom(googleCredential) : null;
    if (pic) localStorage.setItem(Avatar.PHOTO_KEY, pic); else localStorage.removeItem(Avatar.PHOTO_KEY);
  } catch (e) {}
  localStorage.removeItem('safe_pending_register');
  sessionStorage.removeItem('safe_edit');
  $('btn-save').disabled = true;
  $('btn-save-txt').textContent = label + ' successfully!';
  setTimeout(() => window.location.href = 'home.html', 700);
}
