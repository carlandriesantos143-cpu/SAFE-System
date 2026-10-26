/**
 * @file dashboard/js/pages/manage/manage-building.js
 * @description Manage → Building: building information and the emergency contacts editor.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → manage-common → manage-building → manage-floorplans → manage-occupants →
 * manage-passcodes → manage-unaccounted → manage-headcount → manage-export → manage-add-occupant → manage-tabs → manage-init.
 */
// ── Building Info ─────────────────────────────────────────────
/** Fills the building form (GET /api/manage/building). @returns {Promise<void>} */
async function loadBuilding() {
  const data = await fetch(`${API}/manage/building`).then(r => r.json()).catch(() => null);
  if (!data) return;
  document.getElementById('bld-name').value     = data.name     || '';
  document.getElementById('bld-address').value  = data.address  || '';
  document.getElementById('bld-drrmo').value     = data.drrmo    || '';
  document.getElementById('bld-assembly').value  = data.assembly || '';
}

/**
 * @param {HTMLElement} btn
 * @returns {Promise<boolean>}
 */
async function saveBuilding(btn) { return withBusy(btn, saveBuildingNow); }
/** Saves the building form (POST /api/manage/building). @returns {Promise<boolean>} */
async function saveBuildingNow() {
  const data = {
    name:     document.getElementById('bld-name').value.trim(),
    address:  document.getElementById('bld-address').value.trim(),
    drrmo:    document.getElementById('bld-drrmo').value.trim(),
    assembly: document.getElementById('bld-assembly').value.trim(),
  };
  const res = await fetch(`${API}/manage/building`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  }).then(r => r.json()).catch(() => null);
  if (res?.success) { showToast('✓ Building info saved'); return true; }
  showToast(`✗ Could not save building info${res?.error ? ': ' + res.error : ''}`, false); return false;
}

// ── Contacts ──────────────────────────────────────────────────
/** Loads the contact list (GET /api/manage/contacts). @returns {Promise<void>} */
async function loadContacts() {
  const got = await getJSON(`${API}/manage/contacts`);
  contacts = Array.isArray(got) ? got.filter(c => c && typeof c === 'object' && !Array.isArray(c)) : [];
  renderContacts();
}

/** Renders national and building contacts. */
function renderContacts() {
  const national = contacts.filter(c => c.type === 'national');
  const building = contacts.filter(c => c.type === 'building');

  document.getElementById('national-contacts').innerHTML = national.map(c => contactRow(c)).join('') || '<div style="font-size:12px;color:#64748B;padding:8px 0;">No national contacts.</div>';
  document.getElementById('building-contacts').innerHTML = building.map(c => contactRow(c)).join('') || '<div style="font-size:12px;color:#64748B;padding:8px 0;">No building contacts.</div>';
  lucide.createIcons();
}

/**
 * @param {object} c Contact.
 * @returns {string} Row HTML with Edit / Delete. Stored values are escaped (text, id) or whitelisted (icon);
 *   the id travels in a data attribute, never inside the onclick code.
 */
function contactRow(c) {
  const id = escAttr(c.id), name = escAttr(c.name);
  return `
    <div class="contact-row">
      <div class="ic ic-sm ic-navy" style="flex-shrink:0;">
        <i data-lucide="${safeIcon(c.icon)}" style="width:16px;height:16px;stroke:#0F172A;"></i>
      </div>
      <div style="flex:1;">
        <div style="font-size:14px;font-weight:500;">${name}</div>
        <div style="font-size:12px;color:var(--text-low);font-family:var(--mono);">${escAttr(c.number)}</div>
      </div>
      <div class="contact-actions">
        <button type="button" data-id="${id}" onclick="editContact(this.dataset.id)" aria-label="Edit ${name}" style="background:none;border:none;cursor:pointer;padding:4px;">
          <i data-lucide="edit-3" style="width:15px;height:15px;stroke:#64748B;"></i>
        </button>
        <button type="button" data-id="${id}" onclick="deleteContact(this.dataset.id)" aria-label="Delete ${name}" style="background:none;border:none;cursor:pointer;padding:4px;">
          <i data-lucide="trash-2" style="width:15px;height:15px;stroke:#DC2626;"></i>
        </button>
      </div>
    </div>`;
}

/**
 * @param {*} id Contact id (number, or the string from a data-id attribute).
 * @returns {object|undefined}
 */
function findContact(id) { return contacts.find(x => String(x.id) === String(id)); }

/** Opens the contact modal for a new contact. */
function openAddContact() {
  editingId = null;
  document.getElementById('modal-title').textContent  = 'Add Contact';
  document.getElementById('modal-id').value           = '';
  document.getElementById('modal-name').value         = '';
  document.getElementById('modal-number').value       = '';
  setType('national');
  renderIconSelect('phone');
  document.getElementById('contact-modal').classList.add('show');
}

/**
 * Opens the contact modal for an existing contact.
 * @param {number} id
 */
function editContact(id) {
  const c = findContact(id);
  if (!c) return;
  editingId = c.id;
  document.getElementById('modal-title').textContent  = 'Edit Contact';
  document.getElementById('modal-id').value           = String(c.id);
  document.getElementById('modal-name').value         = c.name == null ? '' : String(c.name);
  document.getElementById('modal-number').value       = c.number == null ? '' : String(c.number);
  setType(c.type === 'building' ? 'building' : 'national');
  renderIconSelect(safeIcon(c.icon));
  document.getElementById('contact-modal').classList.add('show');
}

/**
 * Removes a contact from the list (saved with Save).
 * @param {number|string} id
 */
function deleteContact(id) {
  const c = findContact(id);
  if (!c) return;
  if (!confirm(`Delete "${String(c.name == null ? '' : c.name)}"? Occupants will no longer see it after you click Save All Contacts.`)) return;
  contacts = contacts.filter(x => x !== c);
  renderContacts();
  showToast('Contact removed — click Save to confirm');
}

/** Closes the contact modal. */
function closeModal() {
  document.getElementById('contact-modal').classList.remove('show');
}

/**
 * @param {"national"|"building"} type
 */
function setType(type) {
  selectedType = type;
  document.getElementById('type-national').className = `type-btn ${type === 'national' ? 'on' : ''}`;
  document.getElementById('type-building').className = `type-btn ${type === 'building' ? 'on' : ''}`;
}

/**
 * @param {string} current Selected icon name.
 */
function renderIconSelect(current) {
  selectedIcon = current;
  document.getElementById('icon-select').innerHTML = ICONS.map(ic => `
    <div class="icon-opt ${ic === current ? 'on' : ''}" onclick="selectIcon('${ic}')" id="icon-${ic}">
      <i data-lucide="${ic}" style="width:16px;height:16px;"></i>
    </div>`).join('');
  lucide.createIcons();
}

/**
 * @param {string} ic Icon name.
 */
function selectIcon(ic) {
  selectedIcon = safeIcon(ic);
  ic = selectedIcon;
  document.querySelectorAll('.icon-opt').forEach(el => el.classList.remove('on'));
  const el = document.getElementById(`icon-${ic}`);
  if (el) el.classList.add('on');
}

/** Adds or updates the contact in the list (saved with Save). */
function saveContact() {
  const name   = document.getElementById('modal-name').value.trim();
  const number = document.getElementById('modal-number').value.trim();
  if (!name || !number) { showToast('⚠ Name and number required', false); return; }
  if (name.length > 60) { showToast('⚠ Name must be at most 60 characters', false); return; }
  if (!contactNumberOk(number)) { showToast('⚠ ' + CONTACT_NUMBER_MSG, false); return; }
  const type = selectedType === 'building' ? 'building' : 'national';
  const icon = safeIcon(selectedIcon);

  if (editingId !== null) {
    const idx = contacts.findIndex(c => String(c.id) === String(editingId));
    if (idx !== -1) contacts[idx] = { ...contacts[idx], id: contacts[idx].id, name, number, type, icon };
  } else {
    const newId = contacts.reduce((m, c) => Math.max(m, Number.isInteger(c.id) ? c.id : 0), 0) + 1;
    contacts.push({ id: newId, name, number, type, icon });
  }

  renderContacts();
  closeModal();
  showToast('Contact updated — click Save to confirm');
}

/**
 * @param {HTMLElement} btn
 * @returns {Promise<boolean>}
 */
async function saveContacts(btn) { return withBusy(btn, saveContactsNow); }
/** Saves the contact list (POST /api/manage/contacts). @returns {Promise<boolean>} */
async function saveContactsNow() {
  const res = await fetch(`${API}/manage/contacts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(contacts),
  }).then(r => r.json()).catch(() => null);
  if (res?.success) { showToast('✓ Contacts saved'); return true; }
  showToast(`✗ Could not save contacts${res?.error ? ': ' + res.error : ''}`, false); return false;
}
