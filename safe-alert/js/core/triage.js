/**
 * @file safe-alert/js/core/triage.js
 * @description Direct check-in on the emergency screens (alert.html, drill.html): "I Am Safe" and "I Need Help"
 * are sent from the alarm screen itself, without navigating to iamsafe.html.
 * Reuses the shared runtime, so nothing about submission changes:
 *   - submitIAmSafe() / submitNeedHelp() → POST /api/pwa/safe, /api/pwa/help, with the offline store-and-forward queue
 *   - CheckIn (safe_current_submission bound to the incident) → a reload keeps "Confirmed Safe" / "Help Requested"
 * Load order: … → responses → install-banner → siren → status → triage → page script.
 * Also listens for { type: 'safe-checkin' } from firebase-messaging-sw.js (I Am Safe tapped on the notification).
 * Classic script: Triage is a shared global.
 */
const Triage = {
  drill: false,
  ov: null,            // last GET /api/overview (null = unknown / unreachable)
  st: null,            // last GET /api/pwa/status (null = unknown / unreachable)
  phase: null,
  sending: false,      // a POST is in flight: never re-render over it
  onRespond: null,     // page hook: silence the page's own siren / vibration
  safeBtn: null,
  helpBtn: null,

  /**
   * Wires the two buttons and starts the 5 s status refresh.
   * @param {{drill?: boolean, onRespond?: function(): void}} [opts]
   */
  init(opts = {}) {
    this.drill = !!opts.drill;
    this.onRespond = typeof opts.onRespond === 'function' ? opts.onRespond : null;
    this.safeBtn = document.getElementById('btn-alert-safe');
    this.helpBtn = document.getElementById('btn-alert-help');
    if (!this.safeBtn || !this.helpBtn) return;
    this.safeBtn.addEventListener('click', () => this.onSafe());
    this.helpBtn.addEventListener('click', () => this.onHelp());
    // First paint from the persisted submission (no network wait): a reload keeps the confirmed state.
    const sub = CheckIn.submission(), win = localStorage.getItem(CheckIn.WINDOW_KEY);
    this.render(sub && win && sub.incident === win ? sub.status : 'offline', true);   // unknown → enabled (fail open)
    this.refresh();
    setInterval(() => this.refresh(), 5000);
    window.addEventListener('safe-conn', e => { if (e.detail && !e.detail.ok) { this.ov = null; this.st = null; this.evaluate(); } });
    // "I Am Safe" tapped on the push notification: firebase-messaging-sw.js already sent POST /api/pwa/safe and
    // posts { type: 'safe-checkin' } to every open SAFE window. Reflect it here without a reload or second tap.
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', e => {
        const m = e.data || {};
        if (m.type === 'safe-checkin' && m.status === 'safe') this.onNotificationSafe();
      });
      try { navigator.serviceWorker.startMessages(); } catch (e) {}   // deliver messages queued before this listener
    }
  },

  /** Same end state as a successful onSafe(), for a check-in the service worker already delivered. */
  onNotificationSafe() {
    if (this.sending) return;
    this._respond();                                                       // silences this page's alarm
    try { if (typeof Siren !== 'undefined') Siren.stop(); } catch (e) {}
    try { clearPending('safe'); CheckIn.record('safe'); } catch (e) {}     // a reload keeps "Confirmed Safe"
    this.render('safe', true);
    try { showToast('✓ Safety confirmed from the notification'); } catch (e) {}
    this.refresh();                                                        // server state wins on the next read
  },

  /** @param {object|null} ov Latest GET /api/overview reply (from StatusPoller). */
  setOverview(ov) { this.ov = ov || null; this.evaluate(); },

  /** Re-reads this phone's check-in state (GET /api/pwa/status, PII-free). @returns {Promise<void>} */
  async refresh() {
    let st = null;
    try { st = await API.get('/pwa/status?token=' + encodeURIComponent(DeviceToken.get())); } catch (e) {}
    this.st = st || null;
    this.evaluate();
  },

  /**
   * Derives the phase from the shared CheckIn state machine.
   * @param {boolean} [force]
   */
  evaluate(force) {
    if (this.sending) return;
    this.render(CheckIn.resolve(this.ov, this.st).phase, force);
  },

  /**
   * Sets one button's label, look and lock.
   * @param {HTMLButtonElement} b
   * @param {{html: string, disabled?: boolean, locked?: boolean, cls?: string[]}} o
   */
  setBtn(b, o) {
    b.innerHTML = o.html;
    b.classList.remove('is-locked', 'is-confirmed', 'is-sent', 'is-pending');
    (o.cls || []).forEach(c => b.classList.add(c));
    if (o.locked) b.classList.add('is-locked');
    const off = !!(o.locked || o.disabled);
    b.disabled = off;
    b.setAttribute('aria-disabled', off ? 'true' : 'false');
  },

  /**
   * Renders a check-in phase (same rules as iamsafe.html).
   * idle: no open incident → locked · active / offline: both enabled (offline still queues)
   * queued: saved on the phone, retrying · safe: "Confirmed Safe", Need Help stays available
   * help: "Help Requested", I Am Safe locked (a stray tap would overwrite the HELP record).
   * @param {"idle"|"active"|"safe"|"help"|"queued"|"offline"} phase
   * @param {boolean} [force]
   */
  render(phase, force) {
    if (!this.safeBtn || (phase === this.phase && !force)) return;
    this.phase = phase;
    const SAFE = '<i data-lucide="check"></i>I Am Safe';
    const HELP = '<i data-lucide="alert-triangle"></i>I Need Help';
    const s = this.safeBtn, h = this.helpBtn;
    if (phase === 'idle') {
      this.setBtn(s, { html: SAFE, locked: true });
      this.setBtn(h, { html: HELP, locked: true });
    } else if (phase === 'safe') {
      this.setBtn(s, { html: '<i data-lucide="check-circle-2"></i>Confirmed Safe', disabled: true, cls: ['is-confirmed'] });
      this.setBtn(h, { html: HELP });
    } else if (phase === 'help') {
      this.setBtn(s, { html: SAFE, locked: true });
      this.setBtn(h, { html: '<i data-lucide="check-circle-2"></i>Help Requested', disabled: true, cls: ['is-sent'] });
    } else if (phase === 'queued') {
      let kind = 'safe';
      try { kind = (JSON.parse(localStorage.getItem('safe_pending_status') || 'null') || {}).kind || 'safe'; } catch (e) {}
      if (kind === 'help') {
        this.setBtn(s, { html: SAFE });
        this.setBtn(h, { html: '<i data-lucide="alert-triangle"></i>HELP NOT SENT · Retry', cls: ['is-pending'] });
      } else {
        this.setBtn(s, { html: '<i data-lucide="clock"></i>Saved · Will Send', cls: ['is-pending'] });
        this.setBtn(h, { html: HELP });
      }
    } else {                                   // active / offline
      this.setBtn(s, { html: SAFE });
      this.setBtn(h, { html: HELP });
    }
    if (window.lucide) lucide.createIcons();
  },

  /** Silences this page's alarm right away (set synchronously, before the document click listeners run). */
  _respond() {
    window._safeConfirmed = true;
    try { if (this.onRespond) this.onRespond(); } catch (e) {}
    try { stopContinuousVibrate(); } catch (e) {}
  },

  /** "I Am Safe": immediate "Sending…" feedback, then Confirmed Safe (or Saved · Will Send when offline). @returns {Promise<void>} */
  async onSafe() {
    if (this.sending || !['active', 'offline', 'queued'].includes(this.phase)) return;
    this._respond();
    this.sending = true;
    this.setBtn(this.safeBtn, { html: '<i data-lucide="loader"></i>Sending…', disabled: true });
    this.setBtn(this.helpBtn, { html: '<i data-lucide="alert-triangle"></i>I Need Help', disabled: true });
    if (window.lucide) lucide.createIcons();
    let res = null;
    try { res = await submitIAmSafe(this.drill); } catch (e) { res = null; }
    this.sending = false;
    if (res && !res.success && !res.queued) {
      this.render('active', true);
      showToast('Could not reach the server. Please try again.', 5000);
    } else {
      this.evaluate(true);
    }
    this.refresh();
  },

  /** "I Need Help": never shows "sent" unless the server accepted it (a queued HELP says NOT SENT). @returns {Promise<void>} */
  async onHelp() {
    if (this.sending || !['active', 'offline', 'queued', 'safe'].includes(this.phase)) return;
    // Deliberately NOT this._respond(): that silences the page's siren. A help request keeps it sounding as an
    // acoustic distress signal (stopped only by All Clear or the Mute button on the emergency strip).
    this.sending = true;
    this.setBtn(this.helpBtn, { html: '<i data-lucide="loader"></i>Sending…', disabled: true });
    this.setBtn(this.safeBtn, { html: '<i data-lucide="check"></i>I Am Safe', disabled: true });
    if (window.lucide) lucide.createIcons();
    try { await submitNeedHelp(); } catch (e) {}
    this.sending = false;
    this.evaluate(true);
    this.refresh();
  },
};
