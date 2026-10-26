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

/**
 * Icon name if it is one of the known contact icons (IC_COLOR keys), else 'phone'.
 * A stored value is never written into the page as-is, so it cannot break out of the data-lucide attribute.
 * @param {*} ic
 * @returns {string}
 */
function safeIcon(ic) { return typeof ic === 'string' && Object.prototype.hasOwnProperty.call(IC_COLOR, ic) ? ic : 'phone'; }

/**
 * Dial string for a stored number: digits, * and # only, with a leading + kept.
 * Same rule as telOf() in dashboard/js/pages/manage/manage-common.js.
 * @param {*} v
 * @returns {string} '' when the value holds no digits.
 */
function telOf(v) {
  const s = String(v == null ? '' : v).trim();
  const dial = s.replace(/[^0-9*#]/g, '');
  return /\d/.test(dial) ? (s.startsWith('+') ? '+' : '') + dial : '';
}
/**
 * tel: link for a stored number. '#' is percent-encoded, otherwise the browser reads it as a URL fragment
 * and drops it (network short codes such as *143#).
 * @param {*} v
 * @returns {string} '' when there is nothing to dial.
 */
function telHref(v) { const t = telOf(v); return t ? 'tel:' + t.replace(/#/g, '%23') : ''; }

const FALLBACK_911 = '<div class="card"><a href="tel:911" class="contact-card" aria-label="Call 911, National Emergency Hotline"><div class="ic ic-md ic-red"><i data-lucide="alert-triangle"></i></div>' +
  '<div style="flex:1;min-width:0;"><div class="contact-name">National Emergency Hotline</div><div class="contact-num" style="font-size:20px;">911</div><div class="fs-10 text-slate">Works without the SAFE server</div></div>' +
  '<div class="contact-call"><i data-lucide="phone"></i></div></a></div>';
/**
 * HTML for one tap-to-call contact card. Every stored value is escaped or whitelisted; a missing or
 * non-string field never throws (one bad record must not blank the whole list).
 * @param {{name?: *, number?: *, icon?: *, description?: *}} c
 * @returns {string}
 */
function contactCard(c) {
  const ic     = safeIcon(c.icon);
  const cls    = IC_COLOR[ic] || 'ic-slate';
  const text   = v => (typeof v === 'string' || typeof v === 'number') ? String(v).trim() : '';
  const name   = text(c.name) || 'Emergency contact';
  const number = text(c.number);
  const href   = telHref(number);
  const desc   = text(c.description);
  const inner = `
        <div class="ic ic-md ${cls}">
          <i data-lucide="${ic}" style="width:22px;height:22px;"></i>
        </div>
        <div style="flex:1;min-width:0;">
          <div class="contact-name">${escC(name)}</div>
          <div class="contact-num" style="font-size:${number.length > 6 ? 16 : 20}px;">${escC(number || 'Number not available')}</div>
          ${desc ? `<div class="fs-10 text-slate">${escC(desc)}</div>` : ''}
        </div>`;
  if (!href) return `<div class="card"><div class="contact-card" aria-disabled="true">${inner}</div></div>`;
  return `
    <div class="card">
      <a href="${escC(href)}" class="contact-card" aria-label="Call ${escC(name)}, ${escC(number)}">${inner}
        <div class="contact-call"><i data-lucide="phone"></i></div>
      </a>
    </div>`;
}

/**
 * Shows the 911 card with a note (used when the list cannot be loaded or rendered).
 * @param {string} note Plain-text note under the card.
 */
function showFallback(note) {
  document.getElementById('national-list').innerHTML = FALLBACK_911 +
    `<div class="fs-12 text-slate" style="margin-top:6px;">${escC(note)}</div>`;
  document.getElementById('building-list').innerHTML = '';
  lucide.createIcons();
}

/** Loads and renders the contact lists; shows the 911 card and an offline note when the server is unreachable. @returns {Promise<void>} */
async function loadContacts() {
  const got = await API.get('/manage/contacts');

  // null = could not reach the server (offline); [] or a non-list = nothing usable on record yet
  if (got === null || got === undefined) {
    return showFallback('Can\'t load the building\'s contact list. No connection. Dial 911 or reach your Safety Officer in person.');
  }
  const contacts = Array.isArray(got) ? got.filter(c => c && typeof c === 'object' && !Array.isArray(c)) : [];
  if (!contacts.length) return showFallback('The building has not added its contact list yet.');

  try {
    const national = contacts.filter(c => c.type === 'national');
    const building = contacts.filter(c => c.type === 'building');

    document.getElementById('national-list').innerHTML =
      national.length ? national.map(contactCard).join('') : FALLBACK_911;

    document.getElementById('building-list').innerHTML =
      building.length ? building.map(contactCard).join('') :
      '<div class="fs-12 text-slate" style="padding:8px 0;">No building contacts.</div>';

    lucide.createIcons();
  } catch (e) {
    console.warn('[emergency] render failed', e);
    showFallback('Some contacts could not be shown. Dial 911 or reach your Safety Officer in person.');
  }
}

loadContacts();

// Only jump to the alarm screen when the mode CHANGES (StatusPoller handles that).
// Forcing a redirect on every poll yanked people off this page while they were trying to get help.
StatusPoller.start(() => {});

lucide.createIcons();
