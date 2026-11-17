/**
 * @file dashboard/js/pages/manage/manage-building.js
 * @description Manage → Building & Floor Plans: Card A (Building Identity & Safety Posts) and
 * Card B (Campus Emergency Hotlines, staged edits published in one POST).
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → manage-common → manage-building → manage-floorplans → manage-occupants →
 * manage-passcodes → manage-unaccounted → manage-headcount → manage-export → manage-add-occupant → manage-tabs → manage-init.
 * Dialogs open through window.safeModal (js/shell/shell-core.js, loaded with defer), so only handlers call it.
 */
// ═════════════ Card A · Building Identity & Safety Posts ═════════════
const BLD_FIELDS = ['name', 'address', 'drrmo', 'assembly'];
/** Values last loaded from / saved to the server (trimmed). */
const bldSaved = { name: '', address: '', drrmo: '', assembly: '' };
let bldUpdatedAt = null;

/** @param {string} k Field key. @returns {HTMLInputElement} */
function bldInput(k) { return document.getElementById('bld-' + k); }
/** @returns {{name: string, address: string, drrmo: string, assembly: string}} Current form values (trimmed). */
function bldCurrent() { const o = {}; BLD_FIELDS.forEach(k => { o[k] = bldInput(k).value.trim(); }); return o; }
/** @returns {boolean} True when an editable field differs from the saved value (name counts for Super Admin only). */
function bldIsDirty() {
  const cur = bldCurrent();
  return BLD_FIELDS.some(k => (k === 'name' && !isSuperAdmin()) ? false : cur[k] !== bldSaved[k]);
}
/**
 * @param {string} iso
 * @returns {string} e.g. "26 Oct 2026, 9:42 PM" ('' when not a date).
 */
function fmtStamp(iso) {
  const t = Date.parse(iso || '');
  return t ? new Date(t).toLocaleString('en-PH', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
}
/** Updates the Save button (enabled only with unsaved changes) and the "Last saved" line. */
function renderBldMeta() {
  const dirty = bldIsDirty(), meta = document.getElementById('bld-saved');
  document.getElementById('bld-save').disabled = !dirty;
  meta.classList.toggle('is-dirty', dirty);
  meta.textContent = dirty ? 'Unsaved changes'
    : bldUpdatedAt ? `Last saved ${fmtStamp(bldUpdatedAt)}` : 'Last saved: not recorded yet';
  setUnsaved('building', dirty);
}

/** Fills the building form (GET /api/manage/building). @returns {Promise<void>} */
async function loadBuilding() {
  const data = await getJSON(`${API}/manage/building`);
  if (!data || typeof data !== 'object') { document.getElementById('bld-saved').textContent = 'Could not load building info.'; return; }
  BLD_FIELDS.forEach(k => {
    const v = typeof data[k] === 'string' ? data[k] : '';
    bldInput(k).value = v;
    bldSaved[k] = v.trim();
  });
  document.getElementById('bld-name-text').textContent = bldSaved.name || '—';
  bldUpdatedAt = data.updated_at || null;
  renderBldMeta();
}
BLD_FIELDS.forEach(k => bldInput(k).addEventListener('input', renderBldMeta));

/**
 * @param {HTMLElement} btn
 * @returns {Promise<boolean>}
 */
async function saveBuilding(btn) {
  if (!bldIsDirty()) return false;
  const ok = await withBusy(btn, saveBuildingNow);
  renderBldMeta();                                         // withBusy re-enables the button; dirty state decides
  return ok;
}
/** Saves the building form (POST /api/manage/building). @returns {Promise<boolean>} */
async function saveBuildingNow() {
  const data = bldCurrent();
  const res = await fetch(`${API}/manage/building`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  }).then(r => r.json()).catch(() => null);
  if (res?.success) {
    BLD_FIELDS.forEach(k => { if (k !== 'name' || isSuperAdmin()) bldSaved[k] = data[k]; });
    bldUpdatedAt = res.updated_at || new Date().toISOString();
    document.getElementById('bld-name-text').textContent = bldSaved.name || '—';
    showToast('✓ Building info saved');
    return true;
  }
  showToast(`✗ Could not save building info${res?.error ? ': ' + res.error : ''}`, false);
  if (res?.field && bldInput(res.field)) bldInput(res.field).focus();
  return false;
}

// ═════════════ Card B · Campus Emergency Hotlines ═════════════
const ICON_LABELS = {
  'alert-triangle': 'Alert', heart: 'Medical', flame: 'Fire', 'building-2': 'Building', shield: 'Security',
  phone: 'Phone', user: 'Person', 'map-pin': 'Location', activity: 'Health', bell: 'Alarm',
};
/** JSON of the list as last loaded / published; the dirty bar compares against it. */
let contactsSaved = '[]';
/** @param {object[]} list @returns {string} */
const contactsKey = list => JSON.stringify(list);
/** @returns {boolean} True when staged edits differ from the published list. */
const contactsDirty = () => contactsKey(contacts) !== contactsSaved;
/** @param {object} c @returns {'national'|'building'} */
const ctType = c => (c && c.type === 'building') ? 'building' : 'national';

/** Loads the contact list (GET /api/manage/contacts). @returns {Promise<void>} */
async function loadContacts() {
  const got = await getJSON(`${API}/manage/contacts`);
  contacts = Array.isArray(got) ? got.filter(c => c && typeof c === 'object' && !Array.isArray(c)) : [];
  contactsSaved = contactsKey(contacts);
  renderContacts();
}

/**
 * @param {object} c Contact.
 * @param {number} pos Position inside its group.
 * @param {number} len Group size.
 * @returns {string} Row HTML. Stored values are escaped (text, id) or whitelisted (icon);
 *   actions are wired by the delegated click handler below (no stored value inside handler code).
 */
function contactRow(c, pos, len) {
  const id = escAttr(c.id), name = escAttr(c.name), type = ctType(c);
  return `
    <li class="ct-row" data-id="${id}">
      <span class="ct-ic" aria-hidden="true"><i data-lucide="${safeIcon(c.icon)}"></i></span>
      <div class="ct-main">
        <div class="ct-name">${name}</div>
        <div class="ct-num">${escAttr(c.number)}</div>
      </div>
      <span class="badge ${type === 'national' ? 'info' : 'grey'} ct-pill">${type === 'national' ? 'National' : 'Building'}</span>
      <div class="ct-acts">
        <button type="button" class="icon-act" data-act="up" data-id="${id}" aria-label="Move ${name} up" ${pos === 0 ? 'disabled' : ''}><i data-lucide="chevron-up"></i></button>
        <button type="button" class="icon-act" data-act="down" data-id="${id}" aria-label="Move ${name} down" ${pos === len - 1 ? 'disabled' : ''}><i data-lucide="chevron-down"></i></button>
        <button type="button" class="icon-act" data-act="edit" data-id="${id}" aria-label="Edit ${name}"><i data-lucide="edit-3"></i></button>
        <button type="button" class="icon-act is-danger" data-act="delete" data-id="${id}" aria-label="Delete ${name}"><i data-lucide="trash-2"></i></button>
      </div>
    </li>`;
}

/** Renders both groups, the count pill and the unsaved-changes bar. */
function renderContacts() {
  const groups = { national: contacts.filter(c => ctType(c) === 'national'), building: contacts.filter(c => ctType(c) === 'building') };
  const empty = {
    national: 'No national hotlines. Occupants still see 911 on the Emergency page.',
    building: 'No building or campus security contacts yet.',
  };
  ['national', 'building'].forEach(t => {
    const list = groups[t];
    document.getElementById(`${t}-contacts`).innerHTML = list.length
      ? list.map((c, i) => contactRow(c, i, list.length)).join('')
      : `<li class="ct-empty">${empty[t]}</li>`;
  });
  const n = contacts.length, count = document.getElementById('ct-count');
  count.textContent = String(n);
  count.setAttribute('aria-label', `${n} hotline${n === 1 ? '' : 's'}`);
  const dirty = contactsDirty();
  document.getElementById('ct-dirty').hidden = !dirty;
  document.getElementById('ct-dirty-msg').textContent = 'Unsaved hotline changes · occupants still see the last published list';
  setUnsaved('hotlines', dirty);
  lucide.createIcons();
}

/**
 * @param {*} id Contact id (number, or the string from a data-id attribute).
 * @returns {object|undefined}
 */
function findContact(id) { return contacts.find(x => String(x.id) === String(id)); }

/**
 * Moves a contact one place up or down inside its own group (array order = display order on the PWA).
 * @param {*} id
 * @param {-1|1} dir
 */
function moveContact(id, dir) {
  const c = findContact(id); if (!c) return;
  const same = contacts.map((x, i) => [x, i]).filter(([x]) => ctType(x) === ctType(c));
  const at = same.findIndex(([x]) => x === c), to = at + dir;
  if (to < 0 || to >= same.length) return;
  const i = same[at][1], j = same[to][1];
  [contacts[i], contacts[j]] = [contacts[j], contacts[i]];
  renderContacts();
  // keep keyboard focus on the moved row (the other arrow when this one is now disabled)
  const sel = act => document.querySelector(`#bt-hotlines .icon-act[data-act="${act}"][data-id="${CSS.escape(String(c.id))}"]`);
  const f = sel(dir < 0 ? 'up' : 'down');
  (f && !f.disabled ? f : sel(dir < 0 ? 'down' : 'up'))?.focus();
}

/**
 * Removes a contact from the staged list after confirmation.
 * @param {*} id
 * @returns {Promise<void>}
 */
async function deleteContact(id) {
  const c = findContact(id);
  if (!c) return;
  const ok = await confirmDialog({
    title: 'Delete hotline?',
    body: `"${String(c.name == null ? '' : c.name)}" will be removed. Occupants keep seeing it until you click Publish to Occupants.`,
    confirm: 'Delete hotline',
  });
  if (!ok) return;
  contacts = contacts.filter(x => x !== c);
  renderContacts();
  document.getElementById('ct-add').focus();
}

/**
 * Restores the last published list after confirmation.
 * @returns {Promise<void>}
 */
async function discardContacts() {
  if (!contactsDirty()) return;
  const ok = await confirmDialog({
    title: 'Discard hotline changes?',
    body: 'Every staged add, edit, delete and reorder since the last publish will be undone.',
    confirm: 'Discard changes',
  });
  if (!ok) return;
  contacts = JSON.parse(contactsSaved);
  renderContacts();
  document.getElementById('ct-add').focus();
}

document.getElementById('bt-hotlines').addEventListener('click', e => {
  const b = e.target.closest('.icon-act[data-act]');
  if (!b || b.disabled) return;
  const id = b.dataset.id;
  if (b.dataset.act === 'up')     moveContact(id, -1);
  if (b.dataset.act === 'down')   moveContact(id, 1);
  if (b.dataset.act === 'edit')   editContact(id);
  if (b.dataset.act === 'delete') deleteContact(id);
});

// ── Add / Edit Hotline dialog ──
/**
 * @param {string} key name | number
 * @param {string} msg '' clears the error.
 */
function setFieldError(key, msg) {
  const inp = document.getElementById('modal-' + key), err = document.getElementById(`modal-${key}-err`);
  err.textContent = msg;
  inp.classList.toggle('is-invalid', !!msg);
  inp.setAttribute('aria-invalid', msg ? 'true' : 'false');
}
/** Live phone check while typing: blocks letters on keydown/beforeinput and validates against CONTACT_NUMBER_RX. */
function checkNumberField() {
  const inp = document.getElementById('modal-number');
  const cleaned = inp.value.replace(/[^0-9+\-() ]/g, '');
  if (inp.value !== cleaned) inp.value = cleaned;
  const v = inp.value.trim();
  setFieldError('number', v && !contactNumberOk(v) ? CONTACT_NUMBER_MSG : '');
}
const modalNumberInput = document.getElementById('modal-number');
modalNumberInput.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key.length === 1 && !/[0-9+\-() ]/.test(e.key)) e.preventDefault();
});
modalNumberInput.addEventListener('beforeinput', e => {
  if (e.data && /[^0-9+\-() ]/.test(e.data)) e.preventDefault();
});
modalNumberInput.addEventListener('input', checkNumberField);
document.getElementById('modal-name').addEventListener('input', () => setFieldError('name', ''));

/**
 * Fills and opens the hotline dialog.
 * @param {object|null} c Contact to edit, or null for a new one.
 */
function openContactDialog(c) {
  editingId = c ? c.id : null;
  document.getElementById('modal-title').textContent = c ? 'Edit Hotline' : 'Add Hotline';
  document.getElementById('modal-save').textContent  = c ? 'Stage changes' : 'Stage hotline';
  document.getElementById('modal-id').value     = c ? String(c.id) : '';
  document.getElementById('modal-name').value   = c && c.name != null ? String(c.name) : '';
  document.getElementById('modal-number').value = c && c.number != null ? String(c.number) : '';
  setFieldError('name', ''); setFieldError('number', '');
  setType(c ? ctType(c) : 'national');
  renderIconSelect(c ? safeIcon(c.icon) : 'phone');
  if (c) checkNumberField();
  safeModal.open('contact-modal', 'modal-name');
}
/** Opens the dialog for a new hotline. */
function openAddContact() { openContactDialog(null); }
/**
 * Opens the dialog for an existing hotline.
 * @param {number|string} id
 */
function editContact(id) { const c = findContact(id); if (c) openContactDialog(c); }
/** Closes the hotline dialog (focus returns to the button that opened it). */
function closeModal() { safeModal.close('contact-modal'); }

/**
 * Radio-group arrow keys (roving tabindex), as in the WAI-ARIA radio pattern.
 * @param {HTMLElement} group role="radiogroup"
 * @param {function(HTMLElement): void} pick Called with the newly selected radio.
 */
function radioKeys(group, pick) {
  group.addEventListener('keydown', e => {
    const items = [...group.querySelectorAll('[role="radio"]')];
    const at = items.indexOf(document.activeElement); if (at < 0) return;
    let to = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') to = (at + 1) % items.length;
    if (e.key === 'ArrowLeft'  || e.key === 'ArrowUp')   to = (at - 1 + items.length) % items.length;
    if (to === null) return;
    e.preventDefault(); pick(items[to]); items[to].focus();
  });
}
/**
 * @param {"national"|"building"} type
 */
function setType(type) {
  selectedType = type === 'building' ? 'building' : 'national';
  ['national', 'building'].forEach(t => {
    const b = document.getElementById('type-' + t), on = t === selectedType;
    b.setAttribute('aria-checked', on ? 'true' : 'false');
    b.tabIndex = on ? 0 : -1;
  });
}
radioKeys(document.querySelector('#contact-modal [aria-labelledby="modal-type-label"]'), b => setType(b.id.replace('type-', '')));

/**
 * @param {string} current Selected icon name.
 */
function renderIconSelect(current) {
  selectedIcon = safeIcon(current);
  document.getElementById('icon-select').innerHTML = ICONS.map(ic => `
    <button type="button" class="bt-radio bt-icon-opt" role="radio" data-icon="${ic}" id="icon-${ic}"
      aria-checked="${ic === selectedIcon}" tabindex="${ic === selectedIcon ? 0 : -1}" aria-label="${ICON_LABELS[ic] || ic}" title="${ICON_LABELS[ic] || ic}">
      <i data-lucide="${ic}"></i>
    </button>`).join('');
  lucide.createIcons();
}
/**
 * @param {string} ic Icon name.
 */
function selectIcon(ic) {
  selectedIcon = safeIcon(ic);
  document.querySelectorAll('#icon-select [role="radio"]').forEach(el => {
    const on = el.dataset.icon === selectedIcon;
    el.setAttribute('aria-checked', on ? 'true' : 'false');
    el.tabIndex = on ? 0 : -1;
  });
}
document.getElementById('icon-select').addEventListener('click', e => { const b = e.target.closest('[data-icon]'); if (b) selectIcon(b.dataset.icon); });
radioKeys(document.getElementById('icon-select'), b => selectIcon(b.dataset.icon));

/** Validates the dialog and stages the hotline (published with Publish to Occupants). */
function saveContact() {
  const name   = document.getElementById('modal-name').value.trim();
  const number = document.getElementById('modal-number').value.trim();
  const nameErr = !name ? 'Enter a name.' : name.length > 60 ? 'Use at most 60 characters.' : '';
  const numErr  = !number ? 'Enter a phone number.' : !contactNumberOk(number) ? CONTACT_NUMBER_MSG : '';
  setFieldError('name', nameErr); setFieldError('number', numErr);
  if (nameErr || numErr) { document.getElementById(nameErr ? 'modal-name' : 'modal-number').focus(); return; }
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
  showToast('Hotline staged · click Publish to Occupants to update the app');
}

/**
 * @param {HTMLElement} btn
 * @returns {Promise<boolean>}
 */
async function saveContacts(btn) { return withBusy(btn, saveContactsNow); }
/** Publishes the staged list (one POST /api/manage/contacts), then reloads what the server stored. @returns {Promise<boolean>} */
async function saveContactsNow() {
  const res = await fetch(`${API}/manage/contacts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(contacts),
  }).then(r => r.json()).catch(() => null);
  if (res?.success) { await loadContacts(); showToast('✓ Hotlines published to occupants'); return true; }
  showToast(`✗ Could not publish hotlines${res?.error ? ': ' + res.error : ''}`, false); return false;
}