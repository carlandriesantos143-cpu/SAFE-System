/**
 * @file safe-alert/js/pages/emergency.js
 * @description Emergency contacts: national and building hotlines from GET /api/manage/contacts, with a 911 fallback offline.
 * Loaded by emergency.html after the shared runtime (js/core/*.js). Classic script: functions used by
 * inline onclick handlers in the page stay global.
 */
Nav.requireProfile();

const IC_COLOR = {
  'alert-triangle': 'ic-red',
  'heart':          'ic-navy',
  'flame':          'ic-amber',
  'building-2':     'ic-green',
  'shield':         'ic-slate',
  'phone':          'ic-green',
  'user':           'ic-slate',
  'map-pin':        'ic-navy',
  'activity':       'ic-amber',
  'bell':           'ic-red',
};

/**
 * Escapes text for HTML.
 * @param {*} v
 * @returns {string}
 */
function escC(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])); }
const FALLBACK_911 = '<div class="card"><a href="tel:911" class="contact-card" aria-label="Call 911, National Emergency Hotline"><div class="ic ic-md ic-red"><i data-lucide="alert-triangle"></i></div>' +
  '<div style="flex:1;min-width:0;"><div class="contact-name">National Emergency Hotline</div><div class="contact-num" style="font-size:20px;">911</div><div class="fs-10 text-slate">Works without the SAFE server</div></div>' +
  '<div class="contact-call"><i data-lucide="phone"></i></div></a></div>';
/**
 * HTML for one tap-to-call contact card.
 * @param {{name: string, number: string, icon?: string, description?: string}} c
 * @returns {string}
 */
function contactCard(c) {
  const ic  = c.icon || 'phone';
  const cls = IC_COLOR[ic] || 'ic-slate';
  const tel = String(c.number || '').replace(/[^0-9+]/g, '');
  return `
    <div class="card">
      <a href="tel:${tel}" class="contact-card" aria-label="Call ${escC(c.name)}">
        <div class="ic ic-md ${cls}">
          <i data-lucide="${ic}" style="width:22px;height:22px;"></i>
        </div>
        <div style="flex:1;min-width:0;">
          <div class="contact-name">${escC(c.name)}</div>
          <div class="contact-num" style="font-size:${c.number.length > 6 ? 16 : 20}px;">${escC(c.number)}</div>
          ${c.description ? `<div class="fs-10 text-slate">${escC(c.description)}</div>` : ''}
        </div>
        <div class="contact-call"><i data-lucide="phone"></i></div>
      </a>
    </div>`;
}

/** Loads and renders the contact lists; shows the 911 card and an offline note when the server is unreachable. @returns {Promise<void>} */
async function loadContacts() {
  const contacts = await API.get('/manage/contacts');

  if (!contacts || !contacts.length) {
    // null = could not reach the server (offline); [] = admin has not added any yet
    document.getElementById('national-list').innerHTML = FALLBACK_911 +
      (contacts === null
        ? '<div class="fs-12 text-slate" style="margin-top:6px;">Can\'t load the building\'s contact list — no connection. Dial 911 or reach your Safety Officer in person.</div>'
        : '<div class="fs-12 text-slate" style="margin-top:6px;">The building has not added its contact list yet.</div>');
    lucide.createIcons();
    return;
  }

  const national = contacts.filter(c => c.type === 'national');
  const building = contacts.filter(c => c.type === 'building');

  document.getElementById('national-list').innerHTML =
    national.length ? national.map(contactCard).join('') :
    '<div class="fs-12 text-slate" style="padding:8px 0;">No national contacts.</div>';

  document.getElementById('building-list').innerHTML =
    building.length ? building.map(contactCard).join('') :
    '<div class="fs-12 text-slate" style="padding:8px 0;">No building contacts.</div>';

  lucide.createIcons();
}

loadContacts();

// Only jump to the alarm screen when the mode CHANGES (StatusPoller handles that).
// Forcing a redirect on every poll yanked people off this page while they were trying to get help.
StatusPoller.start(() => {});

lucide.createIcons();
