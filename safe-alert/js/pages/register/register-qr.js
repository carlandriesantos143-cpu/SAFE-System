/**
 * @file safe-alert/js/pages/register/register-qr.js
 * @description Access code entry from a link and the in-app QR scanner (camera). Nothing leaves the phone.
 * register.html loads these files in order: register-fields → register-validation → register-screens → register-qr →
 * register-qr-file → register-erase → register-sso → register-submit, then register-install-guide. Shared state (FLOW, CODE_STEP, ACCOUNT, googleCredential,
 * selectedFloorValue, $) is declared in register-fields.js as top-level let/const, which classic scripts share.
 */
// ── Access code from a link or a QR code ──
// Accepts "XXXX-XXXX", "xxxxxxxx", or a URL carrying ?code=XXXX-XXXX (the printed cards and the dashboard QR).
const CODE_ALPHABET = /^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{8}$/;
/**
 * Reads an access code from text or a URL with ?code=.
 * @param {string} text
 * @returns {string|null} "XXXX-XXXX", or null when it is not a valid code.
 */
function extractCode(text) {
  let t = String(text || '').trim();
  try { const u = new URL(t); if (u.searchParams.get('code')) t = u.searchParams.get('code'); } catch (_) {}
  const raw = t.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return CODE_ALPHABET.test(raw) ? raw.slice(0, 4) + '-' + raw.slice(4) : null;
}
// Fill the code, then move the user to the consent box: they only tick it and press Enter / Verify Code
/**
 * Fills the code field and moves the user to the consent box.
 * @param {string} code
 */
function applyCode(code) {
  if (FLOW !== 'code') showForm('code');
  $('inp-code').value = code;
  clearFieldError('code');
  setTimeout(() => { $('inp-consent').focus(); $('consent-box').scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 80);
}

// ── In-app QR scanner: BarcodeDetector when the browser has it, jsQR (vendor/jsQR.js, lazy) otherwise ──
const scanDlg = $('scan-dialog'), scanVideo = $('scan-video');
let scanStream = null, scanTimer = null, scanDetector = null, scanCanvas = null, scanBusy = false, scanFileJob = 0;
/**
 * Updates the scanner status line.
 * @param {string} t
 */
function scanStatus(t) { $('scan-status').textContent = t; }
/**
 * Loads vendor/jsQR.js on demand.
 * @returns {Promise<boolean>} true when the decoder is available.
 */
function loadJsQR() {
  if (window.jsQR) return Promise.resolve(true);
  return new Promise(ok => {
    const s = document.createElement('script');
    s.src = 'vendor/jsQR.js'; s.onload = () => ok(!!window.jsQR); s.onerror = () => ok(false);
    document.head.appendChild(s);
  });
}
/**
 * Native BarcodeDetector for QR codes when the browser has one.
 * @returns {Promise<BarcodeDetector|null>}
 */
async function makeDetector() {
  try {
    if ('BarcodeDetector' in window) {
      const f = window.BarcodeDetector.getSupportedFormats ? await window.BarcodeDetector.getSupportedFormats() : ['qr_code'];
      if (f.includes('qr_code')) return new window.BarcodeDetector({ formats: ['qr_code'] });
    }
  } catch (_) {}
  return null;
}
// Release the camera: every track stopped, the video detached, the loop cancelled
/** Releases the camera and stops the scan loop. */
function stopScan() {
  clearTimeout(scanTimer); scanTimer = null; scanBusy = false;
  if (scanStream) { scanStream.getTracks().forEach(t => t.stop()); scanStream = null; }
  scanVideo.pause(); scanVideo.srcObject = null;
}
/** Closes the scanner sheet and returns focus to the Scan button. */
function closeScan() { stopScan(); scanFileJob++; if (scanDlg.open) scanDlg.close(); $('btn-scan').focus(); }
// Camera missing or blocked: keep the sheet open with only the image route
/**
 * Keeps the sheet open with only the image-upload option.
 * @param {string} msg Reason shown to the user.
 */
function cameraUnavailable(msg) {
  stopScan();
  scanDlg.classList.add('no-camera');
  scanStatus(msg);
  if (scanDlg.open) $('btn-scan-upload').focus();
}
/**
 * Shows or clears the image-upload error.
 * @param {string} [msg]
 */
function fileError(msg) { const e = $('scan-file-error'); e.textContent = msg || ''; e.hidden = !msg; }
// Same success path as the live camera: haptic tick, camera released, sheet closed, code filled
/**
 * Common success path: haptic tick, close the sheet, fill the code.
 * @param {string} code
 */
function scanSuccess(code) {
  try { navigator.vibrate && navigator.vibrate(50); } catch (_) {}
  closeScan();
  applyCode(code);
}
/** Reads one video frame and schedules the next one until a SAFE code is found. @returns {Promise<void>} */
async function scanOnce() {
  if (!scanStream || scanBusy) return;
  scanBusy = true;
  let text = null;
  try {
    if (scanVideo.readyState >= 2) {
      if (scanDetector) {
        const found = await scanDetector.detect(scanVideo);
        if (found && found[0]) text = found[0].rawValue;
      } else if (window.jsQR) {
        const w = scanVideo.videoWidth, h = scanVideo.videoHeight, k = Math.min(1, 640 / Math.max(w, h));
        scanCanvas = scanCanvas || document.createElement('canvas');
        scanCanvas.width = Math.round(w * k); scanCanvas.height = Math.round(h * k);
        const ctx = scanCanvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(scanVideo, 0, 0, scanCanvas.width, scanCanvas.height);
        const img = ctx.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
        const r = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        if (r) text = r.data;
      }
    }
  } catch (_) {}
  scanBusy = false;
  if (text) {
    const code = extractCode(text);
    if (code) {
      scanSuccess(code);
      return;
    }
    scanStatus('That QR code is not a SAFE access code. Try the code on your card.');
  }
  if (scanStream) scanTimer = setTimeout(scanOnce, 150);
}
/** Opens the scanner sheet and starts the rear camera. @returns {Promise<void>} */
async function openScan() {
  clearFieldError('code');
  fileError('');
  scanDlg.classList.remove('no-camera');
  if (scanDlg.showModal) scanDlg.showModal(); else scanDlg.setAttribute('open', '');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia)
    return cameraUnavailable('This browser cannot open the camera. Upload a screenshot or photo of the QR code, or type the code.');
  scanStatus('Starting camera…');
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    if (!scanDlg.open) { stopScan(); return; }               // closed while the permission prompt was up
    scanVideo.srcObject = scanStream;
    await scanVideo.play();
    scanDetector = await makeDetector();
    if (!scanDetector && !(await loadJsQR())) { closeScan(); return showError('The QR reader could not load (no connection?). Type the code instead.', 'code'); }
    if (!scanStream) return;
    scanStatus('Point the camera at the QR code on your card.');
    scanOnce();
  } catch (e) {
    if (!scanDlg.open) return stopScan();
    cameraUnavailable(e && e.name === 'NotAllowedError'
      ? 'Camera access is blocked. Upload a screenshot or photo of the QR code, or allow the camera for this site.'
      : 'The camera could not start. Upload a screenshot or photo of the QR code instead.');
  }
}
