/**
 * @file dashboard/js/pages/manage/manage-floorplans.js
 * @description Manage → Building: floor plan uploads per floor, then the first start-up loads (building, contacts, floor plans).
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → manage-common → manage-building → manage-floorplans → manage-occupants →
 * manage-passcodes → manage-unaccounted → manage-headcount → manage-export → manage-add-occupant → manage-tabs → manage-init.
 */
// ── Floor Plans ───────────────────────────────────────────────
/** Renders one card per floor and loads each plan. */
function renderFloorGrid() {
  document.getElementById('floor-grid').innerHTML = FLOORS.map(f => `
    <div class="floor-card">
      <div style="font-size:11px;font-weight:600;color:#64748B;margin-bottom:8px;text-transform:uppercase;letter-spacing:.5px;">${FLOOR_LABELS[f]}</div>
      <img id="fp-img-${f}" class="floor-preview" src="" alt="Floor plan"/>
      <div class="floor-placeholder" id="fp-placeholder-${f}">
        <i data-lucide="map" style="width:28px;height:28px;stroke:#64748B;"></i>
      </div>
      <button class="upload-btn" onclick="triggerUpload('${f}')">
        <i data-lucide="upload"></i>Upload
      </button>
      <button class="remove-btn" id="fp-remove-${f}" style="display:none;" onclick="removeFloorPlan('${f}')">
        Remove
      </button>
      <input type="file" id="fp-input-${f}" accept="image/jpeg,image/png" style="display:none;" onchange="uploadFloorPlan('${f}', this)"/>
    </div>`).join('');
  lucide.createIcons();
  FLOORS.forEach(f => loadFloorPlan(f));
}

/**
 * @param {string} floor
 * @returns {Promise<void>}
 */
async function loadFloorPlan(floor) {
  const data = await fetch(`${API}/manage/floorplan/${floor}`).then(r => r.json()).catch(() => null);
  if (!data?.image) return;
  showFloorImage(floor, data.image);
}

/**
 * @param {string} floor
 * @param {string} base64 Image data URL.
 */
function showFloorImage(floor, base64) {
  const img         = document.getElementById(`fp-img-${floor}`);
  const placeholder = document.getElementById(`fp-placeholder-${floor}`);
  const removeBtn   = document.getElementById(`fp-remove-${floor}`);
  img.src           = base64;
  img.style.display = 'block';
  placeholder.style.display = 'none';
  removeBtn.style.display   = 'block';
}

/**
 * Opens the file picker for a floor.
 * @param {string} floor
 */
function triggerUpload(floor) {
  document.getElementById(`fp-input-${floor}`).click();
}

/**
 * Uploads a JPEG/PNG up to 2 MB (POST /api/manage/floorplan/:floor).
 * @param {string} floor
 * @param {HTMLInputElement} input
 */
function uploadFloorPlan(floor, input) {
  const file = input.files[0];
  input.value = '';                    // allow re-selecting the same file later
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) {
    showToast('⚠ Image too large — max 2MB', false);
    return;
  }

  const reader = new FileReader();
  reader.onload = async (e) => {
    const base64 = e.target.result;
    const res = await fetch(`${API}/manage/floorplan/${floor}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: base64 }),
    }).then(r => r.json()).catch(() => null);

    if (res?.success) {
      showFloorImage(floor, base64);
      showToast(`✓ ${FLOOR_LABELS[floor]} floor plan saved`);
    } else {
      showToast('✗ Upload failed', false);
    }
  };
  reader.readAsDataURL(file);
}

/**
 * Removes a floor plan after confirmation (DELETE /api/manage/floorplan/:floor).
 * @param {string} floor
 * @returns {Promise<void>}
 */
async function removeFloorPlan(floor) {
  if (!confirm(`Remove ${FLOOR_LABELS[floor]} floor plan?`)) return;
  const res = await fetch(`${API}/manage/floorplan/${floor}`, {
    method: 'DELETE',
  }).then(r => r.json()).catch(() => null);

  if (!res || !res.success) { showToast('✗ Could not remove floor plan', false); return; }

  const img         = document.getElementById(`fp-img-${floor}`);
  const placeholder = document.getElementById(`fp-placeholder-${floor}`);
  const removeBtn   = document.getElementById(`fp-remove-${floor}`);
  img.src = '';
  img.style.display         = 'none';
  placeholder.style.display = 'flex';
  removeBtn.style.display   = 'none';
  showToast(`✓ ${FLOOR_LABELS[floor]} floor plan removed`);
}

// ── Init ──────────────────────────────────────────────────────
loadBuilding();
loadContacts();
renderFloorGrid();
