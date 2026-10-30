/**
 * @file safe-alert/js/core/siren.js
 * @description One siren for the whole PWA (boosted Web Audio + vibration loop), plus the sticky emergency strip shown on Home, Exit Map,
 * Safety Check-in and Emergency Contacts while an EARTHQUAKE or DRILL is in effect.
 * Part of the shared PWA runtime. Load order is fixed in every page:
 * config → theme → storage → api → ui → account → push → responses → install-banner → siren → status.
 * Classic scripts (not ES modules): top-level names are shared globals, as inline onclick handlers expect.
 *
 * Why: a page's Web Audio dies when the browser navigates. Leaving the alarm screen for the exit map
 * silenced the phone while the building was still shaking. Every page now resumes the same siren
 * from the live mode reported by StatusPoller, so navigation inside the app does not end the alert.
 */
// ── Siren (Web Audio, shared by alert.html, drill.html and the emergency strip) ──
/** Shared siren. State that must survive navigation (start time, mute) lives in localStorage. */
const Siren = {
  RUN_KEY:  'safe_siren_run',    // { key, at }: first start for this incident, so the ceiling spans pages
  MUTE_KEY: 'safe_siren_muted',  // incident key the occupant muted the siren for
  MAX_MS:   5 * 60 * 1000,       // ceiling per incident; normally the live mode ends it much sooner
  // Each beep is HELD at full level (len) instead of fading out: the old exponential fade left most of every
  // beep near silence. Measured (OfflineAudioContext, RMS): quake -16 → -3 dBFS, drill -22.5 → -5.3 dBFS, no clipping.
  TONES: {
    quake: { type: 'square', f1: 880, f2: 660, level: 0.8, len: 0.7, every: 800 },
    drill: { type: 'sine',   f1: 660, f2: 440, level: 0.8, len: 0.8, every: 1000 },
  },
  // Boost chain: tone → BOOST gain → compressor → OUTPUT gain → speaker. The compressor sits AFTER the boost so
  // it catches the peaks; boost after the compressor clipped 3.5 % of samples (peak 1.6) in the same measurement.
  // Web Audio cannot exceed the phone's media volume: this raises loudness within it.
  BOOST: 2.4,
  OUTPUT: 1.25,                  // makes up the compressor's reduction; measured peak 0.92 (headroom kept)
  COMPRESSOR: { threshold: -16, knee: 12, ratio: 8, attack: 0.003, release: 0.25 },
  VIBRATE: [600, 200, 600, 200, 1000],   // 2.6 s, repeated back to back while the siren is on
  _ctx: null, _in: null, _timer: null, _cap: null, kind: null, _vib: false,
  blocked: false,                // the browser refused audio until the next tap on this page
  onChange: null,                // set by EmergencyStrip to refresh its button

  /** @returns {boolean} True while the siren is sounding (or waiting for a tap to be allowed to). */
  isOn() { return !!this._ctx; },

  /** @param {string} key Incident key. @returns {boolean} True when the occupant muted this incident. */
  isMuted(key) { try { return !!key && localStorage.getItem(this.MUTE_KEY) === key; } catch (e) { return false; } },

  /** @param {string} key Incident key. @param {boolean} on */
  setMuted(key, on) {
    try { on ? localStorage.setItem(this.MUTE_KEY, key) : localStorage.removeItem(this.MUTE_KEY); } catch (e) {}
    if (on) this.stop();
    this._changed();
  },

  /**
   * Starts the siren for an incident unless it is already sounding, muted, or past its ceiling.
   * @param {"quake"|"drill"} kind
   * @param {string} [key='live'] Incident key (mute and ceiling are tracked per incident).
   * @returns {boolean} True when the siren is (now) on.
   */
  start(kind, key) {
    key = key || 'live';
    if (this.isMuted(key)) return false;
    if (this._ctx && this.kind === kind) return true;
    this.stop();
    let run = null;
    try { run = JSON.parse(localStorage.getItem(this.RUN_KEY) || 'null'); } catch (e) {}
    if (!run || run.key !== key) { run = { key, at: Date.now() }; try { localStorage.setItem(this.RUN_KEY, JSON.stringify(run)); } catch (e) {} }
    // The 5-minute ceiling (battery, stale alarms) does not apply once this phone has asked for help:
    // the siren is then a distress signal and runs until All Clear or the occupant mutes it.
    const beacon = typeof CheckIn !== 'undefined' && CheckIn.helpActive();
    const left = beacon ? Infinity : this.MAX_MS - (Date.now() - run.at);
    if (left <= 0) return false;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return false;
      this._ctx = new Ctx();
      this.kind = kind;
      this._in = this._buildChain(this._ctx);
    } catch (e) { console.warn('[SIREN] Audio error:', e.message); this._ctx = null; return false; }
    const tone = this.TONES[kind] || this.TONES.quake;
    const beep = () => {
      const ctx = this._ctx; if (!ctx) return;
      if (ctx.state === 'running') {
        try {
          const t = ctx.currentTime, osc = ctx.createOscillator(), env = ctx.createGain();
          osc.connect(env); env.connect(this._in);
          osc.type = tone.type;
          osc.frequency.setValueAtTime(tone.f1, t);
          osc.frequency.setValueAtTime(tone.f2, t + tone.len / 2);
          // 10 ms fade in / 30 ms fade out (no clicks), full level in between
          env.gain.setValueAtTime(0, t);
          env.gain.linearRampToValueAtTime(tone.level, t + 0.01);
          env.gain.setValueAtTime(tone.level, t + tone.len - 0.03);
          env.gain.linearRampToValueAtTime(0, t + tone.len);
          osc.start(t); osc.stop(t + tone.len);
        } catch (e) {}
      }
      this._timer = setTimeout(beep, tone.every);
    };
    beep();
    this._startVibrate();
    if (left !== Infinity) this._cap = setTimeout(() => this.stop(), left);
    // Mobile browsers start a fresh page's audio "suspended" until the person touches that page.
    // Try now (same-origin navigation from a tapped button is often enough); otherwise resume on the first tap.
    this._unlock();
    this._changed();
    return true;
  },

  /**
   * Boost chain shared by every beep: BOOST gain → DynamicsCompressor → OUTPUT gain → speaker.
   * @param {AudioContext} ctx
   * @returns {AudioNode} Input node the beeps connect to.
   * @private
   */
  _buildChain(ctx) {
    const boost = ctx.createGain(), comp = ctx.createDynamicsCompressor(), out = ctx.createGain();
    boost.gain.value = this.BOOST;
    const c = this.COMPRESSOR;
    comp.threshold.value = c.threshold; comp.knee.value = c.knee; comp.ratio.value = c.ratio;
    comp.attack.value = c.attack;       comp.release.value = c.release;
    out.gain.value = this.OUTPUT;
    boost.connect(comp); comp.connect(out); out.connect(ctx.destination);
    return boost;
  },

  /** Repeating vibration while the siren is on (Android; iOS Safari has no Vibration API). @private */
  _startVibrate() {
    if (!('vibrate' in navigator)) return;
    this._vib = true;
    startContinuousVibrate(this.VIBRATE, 0);   // js/core/ui.js: the shared loop every stopContinuousVibrate() cancels
  },

  /** Stops the siren and its vibration (does NOT mute: it resumes on the next page or poll while the incident is live). */
  stop() {
    if (this._vib) { this._vib = false; stopContinuousVibrate(); }   // only our own loop: never cancel other feedback
    clearTimeout(this._timer); clearTimeout(this._cap);
    this._timer = this._cap = null;
    if (this._ctx) { try { this._ctx.close(); } catch (e) {} }
    const was = !!this._ctx;
    this._ctx = null; this._in = null; this.kind = null; this.blocked = false;
    if (was) this._changed();
  },

  /** Forgets mute and the ceiling clock (incident over: All Clear / back to normal). */
  clearIncident() {
    this.stop();
    try { localStorage.removeItem(this.MUTE_KEY); localStorage.removeItem(this.RUN_KEY); } catch (e) {}
  },

  /** Resumes a suspended context now, or on the first user gesture on this page. @private */
  _unlock() {
    const ctx = this._ctx; if (!ctx) return;
    const ok = () => { this.blocked = ctx.state !== 'running'; this._changed(); };
    try { const p = ctx.resume(); if (p && p.then) p.then(ok, ok); } catch (e) {}
    setTimeout(ok, 300);
    if (this._gestureBound) return;
    this._gestureBound = true;
    const onGesture = () => {
      if (this._vib && 'vibrate' in navigator) { try { navigator.vibrate(this.VIBRATE); } catch (e) {} }
      if (this._ctx && this._ctx.state !== 'running') {
        try { this._ctx.resume().then(() => { this.blocked = false; this._changed(); }, () => {}); } catch (e) {}
      }
    };
    // touchend / click (not touchstart): iOS Safari only unlocks audio on these.
    ['touchend', 'click', 'keydown'].forEach(t => document.addEventListener(t, onGesture, { passive: true }));
  },
  _gestureBound: false,
  /** @private */
  _changed() { try { if (this.onChange) this.onChange(); } catch (e) {} },
};

// ── Sticky emergency strip (Home / Exit Map / Check-in / Emergency Contacts) ──
/**
 * Shows the strip and drives the siren from the live state:
 * live EARTHQUAKE / DRILL → pulsing strip + siren (until this phone responds, the occupant mutes, or the mode ends);
 * check-in window still open after the shaking (no All Clear yet) → steady strip, no siren;
 * window closed (All Clear) → strip removed, siren stopped, mute forgotten.
 */
const EmergencyStrip = {
  enabled: typeof location !== 'undefined' && /(home|exit|iamsafe|emergency)\.html$/.test(location.pathname),
  STATUS_EVERY_MS: 4000,         // only while an incident is live or open; All Clear shows within ~3-7 s
  _ov: null, _st: null, _stAt: 0, _stTried: false, _fetching: false, _el: null, _key: 'live', _state: 'hidden',

  /** @param {object|null} ov Reply of GET /api/overview (from StatusPoller; null = unreachable). */
  update(ov) {
    if (!this.enabled || !ov) return;          // offline: keep whatever is shown (never hide an alert on a network blip)
    const wasLive = this._isLive(this._ov);
    this._ov = ov;
    const live = this._isLive(ov);
    // /pwa/status: once per page load (post-shake window, mute key), then only around an incident.
    const known = this._st && this._st.incident && this._st.incident.open;
    if (!this._stTried || ((live || known) && (live !== wasLive || Date.now() - this._stAt > this.STATUS_EVERY_MS))) this._fetchStatus();
    this.render();
  },

  /** Lets pages that already poll /pwa/status (Home, Check-in) share it. @param {object|null} st */
  setStatus(st) {
    if (!this.enabled || !st) return;
    this._st = st; this._stAt = Date.now(); this._stTried = true;
    this.render();
  },

  /** @private */
  async _fetchStatus() {
    if (this._fetching) return;
    this._fetching = true;
    try {
      const st = await API.get('/pwa/status?token=' + encodeURIComponent(DeviceToken.get()));
      if (st) { this._st = st; this._stAt = Date.now(); }
    } finally { this._fetching = false; this._stTried = true; this.render(); }
  },

  /** @private */
  _isLive(ov) { return !!ov && !!ov.sensor && CheckIn.ACTIVE_MODES.includes(ov.sensor.mode); },

  /** Decides strip state and siren from the last overview + status. */
  render() {
    const ov = this._ov, st = this._st;
    const live = this._isLive(ov);
    const open = live || !!(st && st.incident && st.incident.open);
    if (!open) {
      if (!this._stTried) return;               // not known yet (post-shake window needs /pwa/status)
      if (this._state !== 'hidden') this._hide();
      Siren.clearIncident();                    // All Clear / normal: forget mute + ceiling clock
      return;
    }
    const drill = ov && ov.sensor && ov.sensor.mode === 'DRILL';
    // Wait for the first /pwa/status of this page (one request) before sounding: it carries the incident key
    // a mute was saved under on the previous page, and this phone's own response.
    if (!this._stTried) { this._show(live ? (drill ? 'drill' : 'quake') : 'after'); return; }
    const r = CheckIn.resolve(ov, st);
    this._key = r.key;
    // Only a SAFE response silences the siren; a help request keeps it as a distress signal.
    const responded = CheckIn.silencesSiren(r.phase);
    if (live && !responded && !Siren.isMuted(r.key)) Siren.start(drill ? 'drill' : 'quake', r.key);
    else Siren.stop();
    this._show(live ? (drill ? 'drill' : 'quake') : 'after');
  },

  /** @private @param {"quake"|"drill"|"after"} state */
  _show(state) {
    const B = window.Building ? Building.name() : SAFE_CONFIG.BUILDING;
    const TEXT = {
      quake: ['ACTIVE EMERGENCY: TAKE COVER / EVACUATE', B],
      drill: ['EARTHQUAKE DRILL: TAKE COVER / EVACUATE', B],
      after: ['EMERGENCY IN EFFECT: EVACUATE · WAIT FOR ALL CLEAR', B],
    };
    if (!this._el) {
      const el = document.createElement('div');
      el.id = 'emergency-strip';
      el.className = 'em-strip';
      el.setAttribute('role', 'alert');
      el.innerHTML =
        '<span class="em-ic" aria-hidden="true"><i data-lucide="siren"></i></span>' +
        '<span class="em-txt"><b class="em-title"></b><span class="em-sub"></span></span>' +
        '<button type="button" class="em-mute" id="em-mute"></button>';
      document.body.insertBefore(el, document.body.firstChild);
      document.body.classList.add('has-em-strip');
      el.querySelector('#em-mute').addEventListener('click', () => this._toggleMute());
      Siren.onChange = () => this._syncButton();
      this._el = el;
    }
    if (state !== this._state) {
      this._el.classList.toggle('is-live', state !== 'after');
      this._el.querySelector('.em-title').textContent = TEXT[state][0];
      this._el.querySelector('.em-sub').textContent = TEXT[state][1];
      if (window.lucide) lucide.createIcons();
      this._state = state;
    }
    this._syncButton();
    // Sticky page headers dock under the strip (safe-alert.css: body.has-em-strip .page-header.navy)
    try { document.documentElement.style.setProperty('--em-strip-h', this._el.offsetHeight + 'px'); } catch (e) {}
  },

  /** @private */
  _hide() {
    if (this._el) { this._el.remove(); this._el = null; }
    document.body.classList.remove('has-em-strip');
    document.documentElement.style.removeProperty('--em-strip-h');
    this._state = 'hidden';
  },

  /** Mute / unmute / "tap to sound" button, shown only while the shaking or drill is live. @private */
  _syncButton() {
    if (!this._el) return;
    const b = this._el.querySelector('#em-mute');
    const live = this._state === 'quake' || this._state === 'drill';
    const muted = Siren.isMuted(this._key);
    // Responded SAFE: the siren has done its job; no button, the strip stays until All Clear.
    // Help requested: the siren keeps sounding and the Mute button stays available.
    const responded = this._stTried && CheckIn.silencesSiren(CheckIn.resolve(this._ov, this._st).phase);
    if (!live || !this._stTried || (responded && !Siren.isOn())) { b.hidden = true; return; }
    b.hidden = false;
    let icon, label;
    if (muted)              { icon = 'volume-2'; label = 'Unmute siren'; }
    else if (Siren.blocked) { icon = 'volume-2'; label = 'Tap to sound siren'; }
    else                    { icon = 'volume-x'; label = 'Mute siren'; }
    if (b.dataset.label !== label) {
      b.dataset.label = label;
      b.innerHTML = `<i data-lucide="${icon}"></i><span>${label}</span>`;
      b.setAttribute('aria-pressed', muted ? 'true' : 'false');
      if (window.lucide) lucide.createIcons();
    }
  },

  /** @private */
  _toggleMute() {
    if (Siren.blocked && Siren.isOn()) { this._syncButton(); return; }   // the tap itself unlocked audio
    Siren.setMuted(this._key, !Siren.isMuted(this._key));
    if (!Siren.isMuted(this._key)) this.render();                       // unmuted: resume within this tap's gesture
    this._syncButton();
  },
};
