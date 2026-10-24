/**
 * @file safe-alert/js/core/install-banner.js
 * @description "Install SAFE Alert" banner (Android install prompt, iPhone instructions).
 * Part of the shared PWA runtime (formerly safe-alert.js). Load order is fixed in every page:
 * config → theme → storage → api → ui → account → push → responses → install-banner → status.
 * Classic scripts (not ES modules): top-level names are shared globals, as inline onclick handlers expect.
 * Runs at load. Not shown on the splash, on register.html (it has its own install guide), when installed or after dismissal.
 */
// ── PWA Install Prompt ──────────────────────────────────────────
(function () {
  const p = location.pathname;
  if (p.endsWith('/index.html') || p.endsWith('/safe-alert/')) return;   // splash — nagre-redirect
  if (p.endsWith('/register.html')) return;   // register.html has its own contextual install guide card
  if (window.matchMedia('(display-mode: standalone)').matches
      || window.navigator.standalone === true) return;                   // naka-install na
  if (localStorage.getItem('safeInstallDismissed')) return;

  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  let deferred = null;

  const st = document.createElement('style');
  st.textContent = `
#safe-install-banner{position:fixed;left:12px;right:12px;bottom:12px;z-index:9999;
 display:flex;align-items:center;gap:12px;padding:12px 14px;background:var(--white,#fff);
 border:1px solid var(--border,#E5E7EB);border-radius:var(--radius,16px);
 box-shadow:0 8px 28px rgba(0,0,0,.18);font-family:var(--font-body,sans-serif);
 animation:sibUp .3s ease}
@keyframes sibUp{from{transform:translateY(140%)}to{transform:translateY(0)}}
#safe-install-banner img{width:40px;height:40px;border-radius:10px;flex:none}
#safe-install-banner .sib-t{flex:1;min-width:0;display:flex;flex-direction:column}
#safe-install-banner .sib-t strong{font-size:14px;color:var(--navy,#1A1D3B)}
#safe-install-banner .sib-t span{font-size:12px;color:var(--slate,#6B7280);line-height:1.3}
#safe-install-banner .sib-b{flex:none;padding:9px 16px;border:0;border-radius:var(--radius-sm,10px);
 background:var(--accent,#ff8a3d);color:var(--accent-ink,#17120a);font-size:13px;font-weight:700;cursor:pointer}
#safe-install-banner .sib-x{flex:none;border:0;background:none;color:var(--slate,#6B7280);
 font-size:22px;line-height:1;cursor:pointer;padding:0 4px}`;
  document.head.appendChild(st);

  /**
   * Shows the install banner once.
   * @param {boolean} ios true = show Add to Home Screen instructions instead of an Install button.
   */
  function showBanner(ios) {
    if (document.getElementById('safe-install-banner')) return;
    const el = document.createElement('div');
    el.id = 'safe-install-banner';
    el.innerHTML = `<img src="/safe-alert/icon-192.png" alt="">
      <div class="sib-t"><strong>Install SAFE Alert</strong>
      <span>${ios ? 'Tap Share, then Add to Home Screen'
                  : 'Receive alerts even when the app is closed'}</span></div>
      ${ios ? '' : '<button class="sib-b">Install</button>'}
      <button class="sib-x" aria-label="Dismiss">&times;</button>`;
    document.body.appendChild(el);

    el.querySelector('.sib-x').onclick = () => {
      localStorage.setItem('safeInstallDismissed', '1');
      el.remove();
    };
    const b = el.querySelector('.sib-b');
    if (b) b.onclick = async () => {
      if (!deferred) return;
      deferred.prompt();
      await deferred.userChoice;
      deferred = null;
      el.remove();
    };
  }

  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferred = e;
    showBanner(false);
  });

  window.addEventListener('appinstalled', () => {
    const el = document.getElementById('safe-install-banner');
    if (el) el.remove();
  });

  if (isIOS) setTimeout(() => showBanner(true), 600);
})();
