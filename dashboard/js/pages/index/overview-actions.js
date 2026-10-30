/**
 * @file dashboard/js/pages/index/overview-actions.js
 * @description Overview add-ons: quick actions confirmed through window.showCustomConfirm (drill, All-Clear, recalibrate, restart), button states and the aggregate headcount card.
 * Overview page (index.html). Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: overview-core → overview-refresh → overview-actions (shell scripts are deferred and run after these).
 * Reuses API and refresh() from the earlier Overview scripts. Only counts are shown here (RA 10173); names stay in Manage.
 */
      /* ── Enterprise Light add-ons ─────────────────────────────────────────────
         Additive only. Reuses API, fetch (token-attached) and refresh() from the script
         above; does not redefine or wrap any of them. Server RBAC (requiredRole) remains
         the real control; data-role attributes only gate the UI via safe-guard.js. */
      (function(){
        const $ = id => document.getElementById(id);
        const S = { online:false, reachable:true, mode:'', responses:0, busy:false };
        // All-Clear gate: incident window from js/shell/shell-status.js (GET /api/pwa/status → incident).
        // Shared with Manage → Incident so both buttons always agree.
        const allClearOk = () => typeof window.safeAllClearAllowed === 'function' && window.safeAllClearAllowed();
        document.addEventListener('safe:incident', () => applyButtons());

        /* ── Toast ── */
        let toastT = null;
        /**
         * @param {string} msg
         * @param {boolean} [ok] false = error styling.
         */
        function toast(msg, ok){
          const t = $('qa-toast'); if(!t) return;
          t.textContent = msg; t.classList.toggle('err', ok === false); t.classList.add('show');
          clearTimeout(toastT); toastT = setTimeout(()=> t.classList.remove('show'), 3600);
        }

        /* Profile card, logout popover and mobile drawer: handled by js/shell/*.js */

        /* ── Quick actions (existing endpoints; server enforces role per route) ── */
        /**
         * POSTs JSON to the API.
         * @param {string} path
         * @param {object} [body]
         * @returns {Promise<object>} Reply; non-2xx replies without "success" become { success: false, message }.
         */
        async function post(path, body){
          const r = await fetch(`${API}${path}`, {
            method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(body || {})
          });
          let d = {}; try { d = await r.json(); } catch(e){}
          if(!r.ok && d.success === undefined) d = { success:false, message: d.error || ('HTTP ' + r.status) };
          return d;
        }
        /** @returns {string} Node id shown in the header (from /api/diagnostics), or a generic label before it loads. */
        function nodeLabel(){ const n = ($('h-node').textContent || '').trim(); return n && n !== '—' ? n : 'the sensor node'; }
        /* Confirmation copy matches Manage → Incident (All-Clear) and Settings → Commands; dialogs come from
           window.showCustomConfirm (js/shell/shell-core.js): Esc, Cancel and the backdrop abort with no request sent. */
        const ACTIONS = {
          drill: {
            confirm: ()=> ({ type:'warning', title:'Start Earthquake Drill?', confirmText:'Start Drill',
              message:'• Sound the building siren and strobe beacon\n• Broadcast drill push alerts to all registered occupants\n• Open the digital safety headcount\n\nEnsure building marshals are notified before starting.' }),
            ok:'Drill started · SAFE Alert roll call open',
            run: ()=> post('/cmd/drill', { active:true })
          },
          allclear: {
            confirm: ()=> ({ type:'standard', title:'Announce the All-Clear?', confirmText:'Announce All-Clear',
              message:'• An active drill is stopped first\n• Every registered phone gets an "All Clear" notification\n• The current Safe / Needs help list is cleared\n\nOnly do this after the Safety Officer has confirmed the building is safe and every Needs help request is resolved.' }),
            ok:'All-Clear announced to Saint Benedict Hall',
            // same sequence as Manage → Incident (js/shell/shell-status.js): stop an active drill first, then notify
            run: async ()=> {
              if(typeof window.safeAllClear === 'function') return window.safeAllClear(S.mode);
              if(S.mode === 'DRILL'){ const d = await post('/cmd/drill', { active:false }); if(!d.success) return d; }
              return post('/pwa/allclear', {});
            }
          },
          calibrate: {
            confirm: ()=> ({ type:'standard', title:'Recalibrate Sensor Baseline?', confirmText:'Recalibrate',
              message:`The ADXL345 resting baseline on ${nodeLabel()} is re-measured (100 samples averaged). Keep the sensor enclosure completely still on a stable, flat surface until calibration finishes.` }),
            ok:'Calibration command sent',
            run: ()=> post('/cmd/calibrate', {})
          },
          restart: {
            confirm: ()=> ({ type:'danger', title:'Restart Sensor Node?', confirmText:'Restart Node',
              message:`A reboot command is sent to ${nodeLabel()}. Seismic monitoring pauses for about 10 seconds while the ESP32 restarts and reconnects to the MQTT broker.` }),
            ok:'Restart command sent · node rebooting',
            run: ()=> post('/cmd/restart', {})
          }
        };
        let asking = false;   // a confirmation dialog is open: ignore further quick-action clicks
        /**
         * Confirms, then runs a quick action with busy feedback on its button.
         * @param {string} kind Key of ACTIONS.
         * @param {HTMLButtonElement} btn The quick-action button.
         * @returns {Promise<void>}
         */
        async function runAction(kind, btn){
          const a = ACTIONS[kind]; if(!a || asking || S.busy || btn.disabled) return;
          asking = true;
          let confirmed = false;
          try { confirmed = await showCustomConfirm(a.confirm()); } finally { asking = false; }
          if(!confirmed) return;
          applyButtons();
          if(btn.disabled){ toast('Not sent: the system state changed while the dialog was open', false); return; }
          S.busy = true; applyButtons();
          btn.classList.add('is-busy'); btn.setAttribute('aria-busy', 'true');
          try {
            const d = await a.run();
            if(d && d.success) toast(a.ok); else toast('Failed: ' + ((d && d.message) || 'no response'), false);
          } catch(e){ toast('Could not send command: ' + e.message, false); }
          finally {
            btn.classList.remove('is-busy'); btn.removeAttribute('aria-busy');
            S.busy = false; applyButtons(); refresh(); refreshHeadcount();
            if(kind === 'allclear' && typeof window.safeIncidentRefresh === 'function') window.safeIncidentRefresh();
          }
        }
        document.querySelectorAll('.qa-bar [data-action]').forEach(b =>
          b.addEventListener('click', ()=> runAction(b.dataset.action, b)));

        /**
         * Enables / disables a quick action (never re-enables a control removed for the viewer's role).
         * @param {string} id
         * @param {boolean} dis
         */
        function setDis(id, dis){
          const el = $(id); if(!el) return;
          // never re-enable a control that safe-guard.js stripped for a non-superadmin viewer
          const stripped = document.documentElement.hasAttribute('data-viewer-role') && el.closest('[data-role="superadmin"]');
          el.disabled = !!(dis || stripped || S.busy);
        }
        /** Enables only the actions that make sense in the current state. */
        function applyButtons(){
          const on = S.online, m = S.mode;
          setDis('qa-drill',     !on || m==='DRILL' || m==='EARTHQUAKE' || m==='CALIBRATING');
          // Enabled ONLY while an EARTHQUAKE / DRILL incident is open (live, or after the shaking until All Clear).
          // Normal MONITORING with leftover responses, or an unreachable server, keeps it disabled.
          const ac = $('qa-allclear');
          setDis('qa-allclear',  !S.reachable || !allClearOk());
          if(ac) ac.title = ac.disabled && !S.busy ? 'Available only during an active earthquake or drill incident' : '';
          setDis('qa-calibrate', !on || m==='DRILL' || m==='EARTHQUAKE' || m==='CALIBRATING');
          setDis('qa-restart',   !on || m==='EARTHQUAKE');
        }

        /* ── State sync: read what refresh() already rendered (no extra /api/overview calls) ── */
        let syncQueued = false;
        /** Reads the state refresh() already rendered (no extra /api/overview call). */
        function syncState(){
          syncQueued = false;
          const lp = $('live-pill'), lt = ($('live-txt').textContent || '');
          S.online = !lp.classList.contains('off');
          S.reachable = !/unreachable/i.test(lt);
          const b = document.body.classList;
          const hm = ($('hm-mode').textContent || '').trim().toUpperCase();
          S.mode = b.contains('alert') ? 'EARTHQUAKE' : b.contains('drill') ? 'DRILL' : (hm === '—' ? '' : hm);
          $('ah-dot').className = 'ah-dot ' + (!S.online ? '' : S.mode==='EARTHQUAKE' ? 'crit' : S.mode==='DRILL' ? 'warn' : 'ok');
          $('qa-node').textContent = $('h-node').textContent || '—';
          const ping = ($('hm-ping').textContent || '—');
          $('wf-stream').textContent = S.online ? `Receiving data · last heartbeat ${ping}` : (S.reachable ? 'Paused · sensor offline' : 'Paused · server unreachable');
          applyButtons();
        }
        /** Batches DOM-change notifications into one syncState() per frame. */
        function queueSync(){ if(!syncQueued){ syncQueued = true; requestAnimationFrame(syncState); } }
        const mo = new MutationObserver(queueSync);
        mo.observe(document.body, { attributes:true, attributeFilter:['class'] });
        mo.observe($('live-pill'), { attributes:true, attributeFilter:['class'] });
        ['live-txt','hm-mode','hm-ping','h-node'].forEach(id =>
          mo.observe($(id), { childList:true, characterData:true, subtree:true }));
        syncState();

        /* ── Safety headcount (GET /api/pwa/headcount + registered count) ──
           RA 10173 data minimisation: only aggregate counts are rendered; no names or
           contact numbers from these responses ever reach the DOM. Names live in Manage → Incident.
           One vocabulary on every page: Safe · Needs help · No response yet · Registered. */
        let registered = null;
        /** Number of enrolled occupants (GET /api/pwa/occupants; only the count is used). @returns {Promise<void>} */
        async function loadRegistered(){
          try {
            const r = await fetch(`${API}/pwa/occupants`);
            if(!r.ok) throw new Error('HTTP ' + r.status);
            const a = await r.json();
            registered = Array.isArray(a) ? a.length : null;
          } catch(e){ registered = null; }
          $('k-reg-val').textContent = registered != null ? registered : '—';
          $('k-reg-foot').textContent = registered != null ? 'Enrolled in SAFE Alert' : 'Occupant list unavailable';
        }
        // "Needs help" row opens the triage list (Manage → Incident, filtered to help requests)
        /** Opens Manage → Incident filtered to help requests. */
        function openTriage(){ if(typeof window.safeGoToTriage === 'function') window.safeGoToTriage(); else location.href = 'manage.html#incident'; }
        $('hc-help-row').addEventListener('click', openTriage);
        $('hc-help-row').addEventListener('keydown', e => { if(e.key === 'Enter' || e.key === ' '){ e.preventDefault(); openTriage(); } });
        const pct = (n, d) => d > 0 ? (n / d * 100).toFixed(1) + '%' : '—';
        /**
         * Renders the aggregate roll call (safe / needs help / no response yet).
         * @param {{safe: number, help: number, total: number}|null} hc
         */
        function renderHeadcount(hc){
          const ok = hc && Number.isFinite(+hc.safe) && Number.isFinite(+hc.help) && registered != null;
          S.responses = hc ? (+hc.total || 0) : 0;
          if(!ok){
            ['hc-accounted','hc-registered','hc-pct','hc-safe','hc-help','hc-unacc','hc-safe-pc','hc-help-pc','hc-unacc-pc']
              .forEach(id => $(id).textContent = '—');
            ['hc-bar-safe','hc-bar-help','hc-bar-unacc'].forEach(id => $(id).style.width = '0');
            $('hc-sub').textContent = 'Roll call data unavailable';
            $('hc-alert').hidden = true;
            applyButtons(); return;
          }
          const safe = +hc.safe, help = +hc.help, acc = safe + help;
          const den = Math.max(registered, acc), unacc = Math.max(0, den - acc);
          $('hc-accounted').textContent = acc;
          $('hc-registered').textContent = den;
          $('hc-pct').textContent = pct(acc, den);
          $('hc-safe').textContent = safe;   $('hc-safe-pc').textContent = pct(safe, den);
          $('hc-help').textContent = help;   $('hc-help-pc').textContent = pct(help, den);
          $('hc-unacc').textContent = unacc; $('hc-unacc-pc').textContent = pct(unacc, den);
          $('hc-bar-safe').style.width  = den ? (safe  / den * 100) + '%' : '0';
          $('hc-bar-help').style.width  = den ? (help  / den * 100) + '%' : '0';
          $('hc-bar-unacc').style.width = den ? (unacc / den * 100) + '%' : '0';
          $('hc-bar').setAttribute('aria-label', `Needs help ${help}, safe ${safe}, no response yet ${unacc}, of ${den} registered`);
          const live = S.responses > 0;
          $('hc-sub').textContent = live
            ? `${S.mode==='DRILL' ? 'Drill roll call' : 'Roll call'} · responses live · ${den} registered`
            : `No active roll call · ${den} registered`;
          // Needs help first: a red call-to-action whenever anyone has asked for help
          $('hc-alert').hidden = help <= 0;
          $('hc-alert-txt').textContent = `${help} ${help === 1 ? 'person needs' : 'people need'} help`;
          $('hc-help-row').classList.toggle('is-link', true);
          applyButtons();
        }
        /** Reloads the roll call (GET /api/pwa/headcount). Also exposed as window.refreshHeadcount. @returns {Promise<void>} */
        async function refreshHeadcount(){
          let hc = null;
          try { const r = await fetch(`${API}/pwa/headcount`); if(r.ok) hc = await r.json(); } catch(e){}
          renderHeadcount(hc);
        }
        window.refreshHeadcount = refreshHeadcount;
        loadRegistered().then(refreshHeadcount);
        setInterval(refreshHeadcount, 5000);
        setInterval(loadRegistered, 60000);
      })();
