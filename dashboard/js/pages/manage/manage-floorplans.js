/**
 * @file dashboard/js/pages/manage/manage-floorplans.js
 * @description Manage → Building & Floor Plans: Card C (Evacuation Floor Plan Management), then the first
 * start-up loads (building, contacts, floor plans).
 * Each floor card shows exactly what occupants see on the PWA Exit Map: a valid admin upload, otherwise the
 * bundled official SVG. The status rule below MUST match safe-alert/js/pages/exit.js (validUpload,
 * OFFICIAL_PLAN_RELEASED, FLOORPLAN_VER, FLOOR_FILES).
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → manage-common → manage-building → manage-floorplans → manage-occupants →
 * manage-passcodes → manage-unaccounted → manage-headcount → manage-export → manage-add-occupant → manage-tabs → manage-init.
 */
// ── Same rule as the occupant Exit Map (safe-alert/js/pages/exit.js) ──
const FP_VER      = 25;                                              // = FLOORPLAN_VER in exit.js and the PWA service worker
const FP_FILES    = { ground: 'floor-ground', '2nd': 'floor-2', '3rd': 'floor-3', '4th': 'floor-4', '5th': 'floor-5' };
const FP_RELEASED = Date.parse('2026-10-23T00:00:00+08:00');         // = OFFICIAL_PLAN_RELEASED in exit.js
// ── Upload limits (the server enforces the same: server/routes/manage.routes.js) ──
const FP_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const FP_MAX   = 2 * 1024 * 1024;
const SITE     = API.replace(/\/api$/, '');                          // same origin as the PWA
/** @param {string} f Floor key. @returns {string} URL of the bundled official plan. */
const officialSrc = f => `${SITE}/safe-alert/assets/floorplans/${FP_FILES[f]}.svg?v=${FP_VER}`;

const FP_BADGE = {
  loading:    ['grey',  'Checking…'],
  official:   ['info',  'Official Vector SVG Active'],
  custom:     ['green', 'Custom Upload Active'],
  legacy:     ['amber', 'Upload Ignored (Legacy)'],
  unreadable: ['amber', 'Upload Ignored (Unreadable)'],
  error:      ['grey',  'Status unavailable · showing official plan'],
};
/** floor → { status, src, savedAt } */
const fpState = {};

/**
 * Decides what occupants see for a floor (mirror of validUpload() in exit.js).
 * @param {{image?: *, updated_at?: *}|null} data Reply of GET /api/manage/floorplan/:floor.
 * @returns {{status: 'official'|'custom'|'legacy', src?: string, savedAt?: number}}
 */
function floorStatus(data) {
  const img = typeof data?.image === 'string' ? data.image.trim() : '';
  if (!img) return { status: 'official' };
  const savedAt = Date.parse(data.updated_at || '');
  if (!/^(data:image\/|https?:\/\/|\/)/i.test(img) || !savedAt || savedAt < FP_RELEASED) return { status: 'legacy' };
  return { status: 'custom', src: img, savedAt };
}
/** @param {number} n Bytes. @returns {string} */
const fmtSize = n => n >= 1048576 ? `${(n / 1048576).toFixed(2)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
/** @param {string} f @returns {string} Status text as shown on the badge. */
function fpStatusText(f) {
  const st = fpState[f] || { status: 'loading' };
  const base = FP_BADGE[st.status][1];
  return st.status === 'custom' && st.savedAt ? `${base} · ${fmtStamp(new Date(st.savedAt).toISOString())}` : base;
}

/** Renders one card per floor, then loads each plan. */
function renderFloorGrid() {
  document.getElementById('floor-grid').innerHTML = FLOORS.map(f => `
    <article class="fp-card" aria-labelledby="fp-title-${f}">
      <h3 class="fp-title" id="fp-title-${f}">${FLOOR_LABELS[f]}</h3>
      <span class="badge grey fp-badge" id="fp-badge-${f}" aria-live="polite">Checking…</span>
      <button type="button" class="fp-frame" id="fp-frame-${f}" data-fp-act="zoom" data-floor="${f}" aria-label="Zoom ${FLOOR_LABELS[f]} plan">
        <img id="fp-img-${f}" alt=""/>
        <span class="fp-zoom-hint" aria-hidden="true"><i data-lucide="maximize-2"></i>Zoom</span>
      </button>
      <div class="fp-actions">
        <button type="button" class="btn btn-outline bt-btn" id="fp-upload-${f}" data-fp-act="upload" data-floor="${f}" aria-label="Upload new map for ${FLOOR_LABELS[f]}">+ Upload New Map</button>
        <button type="button" class="btn btn-danger-ghost bt-btn" id="fp-reset-${f}" data-fp-act="reset" data-floor="${f}" aria-label="Reset ${FLOOR_LABELS[f]} to the default SVG" hidden>Reset to Default SVG</button>
      </div>
    </article>`).join('');
  lucide.createIcons();
  FLOORS.forEach(f => loadFloorPlan(f));
}

/**
 * Paints a floor card from fpState: badge, preview (exactly what occupants see) and the Reset button.
 * @param {string} f
 */
function paintFloor(f) {
  const st = fpState[f] || { status: 'loading' };
  const [tone] = FP_BADGE[st.status];
  const badge = document.getElementById(`fp-badge-${f}`);
  badge.className = `badge ${tone} fp-badge`;
  badge.textContent = fpStatusText(f);
  const img = document.getElementById(`fp-img-${f}`);
  const src = st.status === 'custom' ? st.src : officialSrc(f);
  img.onerror = st.status === 'custom'
    ? () => { fpState[f] = { status: 'unreadable' }; paintFloor(f); }   // the PWA falls back the same way
    : null;
  if (img.getAttribute('src') !== src) img.src = src;
  img.alt = `${FLOOR_LABELS[f]} evacuation plan (${st.status === 'custom' ? 'custom upload' : 'official vector plan'})`;
  document.getElementById(`fp-frame-${f}`).setAttribute('aria-label', `Zoom ${FLOOR_LABELS[f]} plan. ${fpStatusText(f)}`);
  document.getElementById(`fp-reset-${f}`).hidden = st.status !== 'custom';
}

/**
 * Reads a floor's stored plan and paints its card.
 * @param {string} floor
 * @returns {Promise<void>}
 */
async function loadFloorPlan(floor) {
  fpState[floor] = { status: 'loading' }; paintFloor(floor);
  const data = await getJSON(`${API}/manage/floorplan/${floor}?t=${Date.now()}`);
  fpState[floor] = data ? floorStatus(data) : { status: 'error' };
  paintFloor(floor);
}

// ── Zoom ──
/** @param {string} f */
function openFloorZoom(f) {
  const img = document.getElementById(`fp-img-${f}`);
  document.getElementById('fp-zoom-title').textContent = `${FLOOR_LABELS[f]} plan`;
  document.getElementById('fp-zoom-sub').textContent = fpStatusText(f);
  const z = document.getElementById('fp-zoom-img');
  z.src = img.currentSrc || img.src;
  z.alt = img.alt;
  safeModal.open('fp-zoom-dialog');
}

// ── Upload: pick → validate → side-by-side confirmation → POST ──
/** { floor, trigger, dataUrl?, file? } while an upload is being prepared. */
let fpPending = null;
/**
 * Opens the file picker for a floor.
 * @param {string} floor
 * @param {HTMLElement} trigger Button that started the upload (focus returns there).
 */
function pickFloorPlan(floor, trigger) {
  fpPending = { floor, trigger };
  const inp = document.getElementById('fp-input');
  inp.value = '';                                          // allow re-selecting the same file
  inp.click();
}
/**
 * @param {File} file
 * @returns {Promise<string>} data URL
 */
function readDataUrl(file) {
  return new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => fail(r.error); r.readAsDataURL(file); });
}
/**
 * @param {string} src
 * @returns {Promise<{w: number, h: number}|null>} Pixel size, or null when the browser cannot decode it.
 */
function imageSize(src) {
  return new Promise(ok => { const i = new Image(); i.onload = () => ok({ w: i.naturalWidth, h: i.naturalHeight }); i.onerror = () => ok(null); i.src = src; });
}
document.getElementById('fp-input').addEventListener('change', async e => {
  const file = e.target.files && e.target.files[0];
  if (!file || !fpPending) return;
  const { floor, trigger } = fpPending;
  if (trigger) trigger.focus();                            // the dialog returns focus here when it closes
  if (!FP_TYPES.includes(file.type)) { showToast('⚠ Choose a PNG, JPEG or WebP image', false); fpPending = null; return; }
  if (file.size > FP_MAX) { showToast(`⚠ ${file.name} is ${fmtSize(file.size)}. The limit is 2 MB.`, false); fpPending = null; return; }
  let dataUrl;
  try { dataUrl = await readDataUrl(file); } catch (err) { showToast('✗ Could not read that file', false); fpPending = null; return; }
  const dim = await imageSize(dataUrl);
  if (!dim) { showToast('✗ That file is not a readable image', false); fpPending = null; return; }
  fpPending = { floor, trigger, dataUrl, file };
  const label = FLOOR_LABELS[floor];
  document.getElementById('fp-upload-title').textContent = `Replace the ${label} plan?`;
  document.getElementById('fp-upload-sub').textContent = `Occupants on the ${label} will see the new map on their Exit Map as soon as it is uploaded.`;
  const cur = document.getElementById('fp-upload-current'), now = document.getElementById(`fp-img-${floor}`);
  cur.src = now.currentSrc || now.src; cur.alt = `Current ${label} plan`;
  const nw = document.getElementById('fp-upload-new');
  nw.src = dataUrl; nw.alt = `New ${label} plan: ${file.name}`;
  document.getElementById('fp-upload-file').textContent = `${file.name} · ${fmtSize(file.size)} · ${dim.w} × ${dim.h} px · ${file.type.replace('image/', '').toUpperCase()}`;
  document.getElementById('fp-upload-err').textContent = '';
  safeModal.open('fp-upload-dialog', 'fp-upload-go');
});
document.getElementById('fp-upload-dialog').addEventListener('click', e => {
  if (e.target.closest('[data-fp-cancel]')) safeModal.close('fp-upload-dialog');
});
document.getElementById('fp-upload-dialog').addEventListener('sx-close', () => {
  fpPending = null;
  ['fp-upload-current', 'fp-upload-new'].forEach(id => document.getElementById(id).removeAttribute('src'));   // drop the data URL
});
document.getElementById('fp-upload-go').addEventListener('click', e => withBusy(e.currentTarget, async () => {
  if (!fpPending || !fpPending.dataUrl) return false;
  const { floor, dataUrl } = fpPending;
  const res = await fetch(`${API}/manage/floorplan/${floor}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: dataUrl }),
  }).then(r => r.json().catch(() => ({ success: false, error: `HTTP ${r.status}` }))).catch(() => null);
  if (!res?.success) {
    document.getElementById('fp-upload-err').textContent = `Upload failed: ${res?.error || 'no connection to the server.'}`;
    return false;
  }
  safeModal.close('fp-upload-dialog');
  await loadFloorPlan(floor);
  showToast(`✓ ${FLOOR_LABELS[floor]} plan published to occupants`);
  return true;
}));

// ── Reset to the bundled official SVG ──
/**
 * Deletes the custom upload after confirmation (DELETE /api/manage/floorplan/:floor).
 * @param {string} floor
 * @param {HTMLElement} btn
 * @returns {Promise<void>}
 */
async function resetFloorPlan(floor, btn) {
  const label = FLOOR_LABELS[floor];
  const ok = await confirmDialog({
    title: `Reset the ${label} to the default plan?`,
    body: `Occupants on the ${label} will see the bundled official vector evacuation plan again. The uploaded image is deleted from the server and cannot be restored.`,
    confirm: 'Reset to Default SVG',
  });
  if (!ok) return;
  await withBusy(btn, async () => {
    const res = await fetch(`${API}/manage/floorplan/${floor}`, { method: 'DELETE' }).then(r => r.json()).catch(() => null);
    if (!res?.success) { showToast(`✗ Could not reset the ${label} plan${res?.error ? ': ' + res.error : ''}`, false); return false; }
    await loadFloorPlan(floor);
    showToast(`✓ ${label} reset to the official plan`);
    return true;
  });
  document.getElementById(`fp-upload-${floor}`).focus();   // the Reset button is hidden now
}

document.getElementById('floor-grid').addEventListener('click', e => {
  const b = e.target.closest('[data-fp-act]'); if (!b) return;
  const f = b.dataset.floor; if (!FP_FILES[f]) return;
  if (b.dataset.fpAct === 'zoom')   openFloorZoom(f);
  if (b.dataset.fpAct === 'upload') pickFloorPlan(f, b);
  if (b.dataset.fpAct === 'reset')  resetFloorPlan(f, b);
});

// ── Init ──────────────────────────────────────────────────────
loadBuilding();
loadContacts();
renderFloorGrid();
