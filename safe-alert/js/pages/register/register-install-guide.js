/**
 * @file safe-alert/js/pages/register/register-install-guide.js
 * @description Install and browser guidance card on the sign-in step (in-app browsers, iPhone, Android install prompt).
 * register.html loads these files in order: register-fields → register-validation → register-screens → register-qr →
 * register-qr-file → register-erase → register-sso → register-submit, then register-install-guide. Shared state (FLOW, CODE_STEP, ACCOUNT, googleCredential,
 * selectedFloorValue, $) is declared in register-fields.js as top-level let/const, which classic scripts share.
 */
/* ── Install & browser guidance (sign-in step) ───────────────────────────────
   A: in-app browser (Messenger / Facebook / Instagram / LINE / Viber) → open in Chrome or Safari
   B: iPhone / iPad → Add to Home Screen steps (push alerts on iOS need the Home Screen app)
   C: other mobile browsers → recommend Chrome or the browser's own Install menu
   D: browser offers the install prompt → one-tap "Install SAFE Alert App" button
   Hidden when already installed (standalone) or dismissed for this session. */
(function installGuide() {
  const box = document.getElementById('install-guide');
  if (!box) return;
  const KEY = 'safe_install_guide_dismissed';
  const ua = navigator.userAgent || '';
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  let dismissed = false;
  try { dismissed = sessionStorage.getItem(KEY) === '1'; } catch (e) {}
  if (isStandalone || dismissed) return;

  const isInApp  = /FBAN|FBAV|FB_IAB|FBIOS|MessengerForiOS|Instagram|\bLine\/|Viber/i.test(ua);
  const isIOS    = (/iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) && !window.MSStream;  // iPadOS reports "Mac"
  const isSafari = isIOS && /WebKit/i.test(ua) && !/CriOS|FxiOS|OPiOS|EdgiOS/i.test(ua);
  const isAndroid = /Android/i.test(ua);
  const isMobile  = isAndroid || isIOS || /Mobi/i.test(ua);
  // window.chrome also exists in Samsung Internet, Edge and Opera: those get the generic tip (case C).
  const isChrome  = Boolean(window.chrome) && !isInApp && !/SamsungBrowser|EdgA?\/|OPR\/|Opera|YaBrowser|UCBrowser|MiuiBrowser|HeyTapBrowser|Vivaldi/i.test(ua);

  const P = {   // Lucide icon paths
    alert:  '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    phone:  '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
    info:   '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    dl:     '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
    share:  '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" x2="12" y1="2" y2="15"/>',
    add:    '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M8 12h8"/><path d="M12 8v8"/>',
    x:      '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  };
  const svg = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${P[k]}</svg>`;
  const inl = (k, label) => `<span class="ig-i" role="img" aria-label="${label}">${svg(k)}</span>`;
  let shown = null;

  /**
   * Renders the guidance card.
   * @param {string} kind    Which guidance is shown.
   * @param {string} variant Card style ("warn" or "").
   * @param {string} icon    Key of P.
   * @param {string} title
   * @param {string} body    HTML.
   */
  function render(kind, variant, icon, title, body) {
    shown = kind;
    box.className = 'ig-card' + (variant ? ' ig-' + variant : '');
    box.innerHTML = `<div class="ig-ico">${svg(icon)}</div>
      <div class="ig-body"><div class="ig-title">${title}</div>${body}</div>
      <button type="button" class="ig-x" aria-label="Dismiss">${svg('x')}</button>`;
    box.hidden = false;
    box.querySelector('.ig-x').onclick = () => {
      try { sessionStorage.setItem(KEY, '1'); } catch (e) {}
      hide();
    };
  }
  /** Hides the card. */
  function hide() { box.hidden = true; box.innerHTML = ''; shown = 'none'; }

  /** Case A: in-app browser → open in Chrome or Safari. */
  function showInApp() {
    render('inapp', 'warn', 'alert', 'You are using an in-app browser',
      `Emergency push alerts and offline maps cannot be installed here. Please tap the menu (&#8942; or &middot;&middot;&middot;) and select <b>Open in Chrome</b> or <b>Open in Safari</b>.`);
  }
  /** Case B: iPhone / iPad → Add to Home Screen steps. */
  function showIOS() {
    render('ios', '', 'phone', 'Using an iPhone? To receive emergency earthquake alerts:',
      `<ol>
        <li>Tap the Share button ${inl('share', 'Share')} ${isSafari ? 'at the bottom of Safari' : 'in your browser'}.</li>
        <li>Scroll and tap <b>Add to Home Screen</b> ${inl('add', 'Add')}.</li>
        <li>Open SAFE Alert from your Home Screen to enable notifications.</li>
      </ol>` + (isSafari ? '' : `<div class="ig-note">Don't see Add to Home Screen? Open this page in Safari.</div>`));
  }
  /**
   * Case C: manual install tip.
   * @param {boolean} chromeAndroid true = Chrome on Android wording.
   */
  function showTip(chromeAndroid) {
    if (chromeAndroid) {
      render('tip', '', 'info', 'Install SAFE Alert',
        `For emergency alerts even when the app is closed, tap Chrome's menu (&#8942;) and select <b>Install app</b> or <b>Add to Home screen</b>.`);
    } else {
      render('tip', '', 'info', 'Browser tip',
        `For 1-tap installation and optimal push alert reliability, we recommend Google Chrome. You can also tap your browser's menu (&#8942;) and select <b>Install</b> or <b>Add to Home screen</b>.`);
    }
  }
  /** Case D: one-tap install button using the captured install prompt. */
  function showInstall() {
    render('install', '', 'dl', 'Install SAFE Alert',
      `Receive earthquake alerts even when the app is closed, and open the exit map offline.
       <button type="button" class="btn btn-navy ig-btn" id="ig-install">${svg('dl')}<span>Install SAFE Alert App</span></button>`);
    document.getElementById('ig-install').onclick = async () => {
      const ev = window.__safeBIP;
      if (!ev) { showTip(isAndroid && isChrome); return; }
      ev.prompt();
      try { const r = await ev.userChoice; if (r && r.outcome === 'accepted') hide(); } catch (e) {}
      window.__safeBIP = null;   // a prompt event can only be used once
    };
  }

  if (isInApp) { showInApp(); return; }   // A
  if (isIOS)   { showIOS();   return; }   // B
  if (window.__safeBIP) showInstall();    // D (already captured)
  document.addEventListener('safe:bip', () => { if (shown !== 'none') showInstall(); });
  setTimeout(() => {                       // no install prompt yet → manual guidance on phones
    if (shown) return;
    if (isAndroid && isChrome) showTip(true);
    else if (isMobile) showTip(false);     // C
  }, 2500);
  window.addEventListener('appinstalled', hide);
})();
