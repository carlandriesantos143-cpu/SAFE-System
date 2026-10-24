/**
 * @file safe-alert/js/pages/register/register-qr-file.js
 * @description QR code from an image file (gallery / Files), scanner controls, the code input mask and the Cancel button.
 * register.html loads these files in order: register-fields → register-validation → register-screens → register-qr →
 * register-qr-file → register-erase → register-sso → register-submit, then register-install-guide. Shared state (FLOW, CODE_STEP, ACCOUNT, googleCredential,
 * selectedFloorValue, $) is declared in register-fields.js as top-level let/const, which classic scripts share.
 */

// ── QR from an image file (gallery / Files). Nothing leaves the phone: decode happens on an offscreen canvas. ──
let fileCanvas = null;
const NO_QR_MSG = 'No valid QR code detected in this image. Please try another photo.';
/**
 * Decodes a picked image file in memory.
 * @param {File} file
 * @returns {Promise<HTMLImageElement>}
 */
function loadImageFile(file) {
  return new Promise((ok, fail) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); ok(img); };
    img.onerror = () => { URL.revokeObjectURL(url); fail(new Error('decode')); };
    img.src = url;
  });
}
// Try native detection on the full image, then jsQR at a few sizes (screenshots carry a small QR in a tall image)
/**
 * Finds a QR code in an image (native detector first, then jsQR at several sizes).
 * @param {HTMLImageElement} img
 * @returns {Promise<string|null>} QR text, or null when none was found.
 * @throws {Error} "reader" when the decoder cannot load.
 */
async function decodeQrImage(img) {
  const detector = scanDetector || await makeDetector();
  if (detector) {
    try { const f = await detector.detect(img); if (f && f.length) return f[0].rawValue; } catch (_) {}
  }
  if (!(await loadJsQR())) throw new Error('reader');
  const w = img.naturalWidth, h = img.naturalHeight, longest = Math.max(w, h);
  const sizes = [...new Set([1280, 2048, 640].map(m => Math.min(m, longest)))];
  fileCanvas = fileCanvas || document.createElement('canvas');
  const ctx = fileCanvas.getContext('2d', { willReadFrequently: true });
  for (const max of sizes) {
    const k = max / longest;
    fileCanvas.width = Math.max(1, Math.round(w * k)); fileCanvas.height = Math.max(1, Math.round(h * k));
    ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, fileCanvas.width, fileCanvas.height);   // transparent PNGs read as white
    ctx.drawImage(img, 0, 0, fileCanvas.width, fileCanvas.height);
    const px = ctx.getImageData(0, 0, fileCanvas.width, fileCanvas.height);
    const r = window.jsQR(px.data, px.width, px.height, { inversionAttempts: 'attemptBoth' });
    if (r && r.data) return r.data;
  }
  fileCanvas.width = fileCanvas.height = 0;                       // drop the pixel buffer
  return null;
}
/**
 * Validates and decodes a picked QR image, then fills the code.
 * @param {File} [file]
 * @returns {Promise<void>}
 */
async function handleQrFile(file) {
  const job = ++scanFileJob, btn = $('btn-scan-upload');
  fileError('');
  if (!file) return;
  if (!/^image\//.test(file.type || 'image/')) return fileError('That file is not an image. Choose a screenshot or photo of the QR code.');
  if (file.size > 25 * 1024 * 1024) return fileError('That image is too large. Choose a screenshot or a smaller photo.');
  btn.disabled = true; btn.setAttribute('aria-busy', 'true');
  let text = null, failed = null;
  try { text = await decodeQrImage(await loadImageFile(file)); }
  catch (e) { failed = e && e.message; }
  btn.disabled = false; btn.removeAttribute('aria-busy');
  if (scanDlg.open && (!document.activeElement || document.activeElement === document.body)) btn.focus();   // keep keyboard place after the disabled state
  if (job !== scanFileJob || !scanDlg.open) return;              // sheet closed (or live scan won) while decoding
  if (failed === 'reader') return fileError('The QR reader could not load (no connection?). Type the code instead.');
  if (failed) return fileError('This image could not be opened. Please try another photo.');
  if (!text) return fileError(NO_QR_MSG);
  const code = extractCode(text);
  if (!code) return fileError('That QR code is not a SAFE access code. Use the QR on your card or the link from your officer.');
  scanSuccess(code);
}
const qrFileInput = $('qrFileInput');
$('btn-scan-upload').addEventListener('click', () => { qrFileInput.value = ''; qrFileInput.click(); });
qrFileInput.addEventListener('change', () => {
  const f = qrFileInput.files && qrFileInput.files[0];
  qrFileInput.value = '';                                         // same file can be picked again
  handleQrFile(f);
});
$('btn-scan').addEventListener('click', openScan);
$('btn-scan-close').addEventListener('click', closeScan);
scanDlg.addEventListener('close', stopScan);                     // Esc / back gesture also releases the camera
scanDlg.addEventListener('click', e => { if (e.target === scanDlg) closeScan(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && scanStream) closeScan(); });
window.addEventListener('pagehide', stopScan);
// XXXX-XXXX: uppercase, drop anything that is not a letter or digit, insert the hyphen automatically
$('inp-code').addEventListener('input', e => {
  const el = e.target, raw = el.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  const v = raw.length > 4 ? raw.slice(0, 4) + '-' + raw.slice(4) : raw;
  if (el.value !== v) { el.value = v; try { el.setSelectionRange(v.length, v.length); } catch (_) {} }
  clearFieldError('code');
});
$('btn-cancel').addEventListener('click', () => { sessionStorage.removeItem('safe_edit'); window.location.href = 'home.html'; });
