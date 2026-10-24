/**
 * @file safe-alert/js/pages/allclear.js
 * @description All Clear screen: clock, calm vibration and the time the building was declared safe.
 * Loaded by allclear.html after the shared runtime (js/core/*.js). Classic script: functions used by
 * inline onclick handlers in the page stay global.
 */
Nav.requireProfile();

// Clock
setInterval(() => {
  const el = document.getElementById('time');
  if (el) el.textContent = new Date().toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' });
}, 1000);

// Vibrate — calm pattern for all clear
vibrate([100, 50, 100, 50, 100]);

// Load last event data
/** Shows when the last event was cleared (GET /api/overview). @returns {Promise<void>} */
async function loadData() {
  const data = await API.get('/overview');
  if (!data) return;

  const lastEv = data.alert?.last_event;
  if (lastEv) {
    // Occupants see when it was cleared, not sensor readings (those stay on the admin dashboard)
    document.getElementById('clear-time').textContent     = formatTs(lastEv.timestamp);
  }
}

loadData();

/** Marks the All Clear as seen and returns Home. Used by an onclick handler. @returns {void} */
function dismiss() {
  // Mark all clear as seen in localStorage
  localStorage.setItem('safe_allclear_seen', Date.now());
  Nav.go('home');
}

lucide.createIcons();
