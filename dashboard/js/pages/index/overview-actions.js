/**
 * @file dashboard/js/pages/index/overview-actions.js
 * @description Overview add-ons: quick actions with confirmation (drill, All-Clear, recalibrate, restart), button states and the aggregate headcount card.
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
        const ACTIONS = {
          drill: {
            title:'Start a drill now?',
            text:'The building siren and beacon turn on, and every registered phone receives a DRILL notification. Continue only for an announced drill.',
            go:'Start drill', ok:'Drill started · SAFE Alert roll call open',
            run: ()=> post('/cmd/drill', { active:true })
          },
          allclear: {
            title:'Announce the All-Clear?',
            text:'Every registered phone receives the All-Clear notification and the current roll-call responses are cleared. An active drill is stopped first.',
            go:'Announce All-Clear', ok:'All-Clear announced to Saint Benedict Hall',
            // same sequence as Manage → Incident (js/shell/shell-status.js): stop an active drill first, then notify
            run: async ()=> {
              if(typeof window.safeAllClear === 'function') return window.safeAllClear(S.mode);
              if(S.mode === 'DRILL'){ const d = await post('/cmd/drill', { active:false }); if(!d.success) return d; }
              return post('/pwa/allclear', {});
            }
          },
          calibrate: {
            title:'Recalibrate the sensor baseline?',
            text:'Keep the sensor enclosure still while the ADXL345 baseline is re-measured.',
            go:'Recalibrate', ok:'Calibration command sent',
            run: ()=> post('/cmd/calibrate', {})
          },
          restart: {
            title:'Restart SAFE node?',
            text:'Monitoring pauses briefly (about 10 s) while the ESP32 reboots and reconnects to the MQTT broker.',
            go:'Restart node', ok:'Restart command sent · node rebooting',
            run: ()=> post('/cmd/restart', {})
          }
        };
        let pending = null, lastTrigger = null;
        const confirmBox = $('qa-confirm');
        /**
         * Opens the confirmation box for a quick action.
         * @param {string} kind Key of ACTIONS.
         * @param {HTMLElement} [trigger] Button to refocus on close.
         */
        function openConfirm(kind, trigger){
          const a = ACTIONS[kind]; if(!a) return;
          pending = kind; lastTrigger = trigger || null;
          $('qa-confirm-title').textContent = a.title;
          $('qa-confirm-text').textContent = a.text;
          $('qa-go').textContent = a.go;
          confirmBox.classList.add('open');
          $('qa-cancel').focus();
        }
        /** Closes the confirmation box. */
        function closeConfirm(){
          confirmBox.classList.remove('open'); pending = null;
          if(lastTrigger && !lastTrigger.disabled) lastTrigger.focus();
        }
        document.querySelectorAll('.qa-bar [data-action]').forEach(b =>
          b.addEventListener('click', ()=> openConfirm(b.dataset.action, b)));
        $('qa-cancel').addEventListener('click', closeConfirm);
        $('qa-go').addEventListener('click', async ()=> {
          const kind = pending, a = ACTIONS[kind]; if(!a) return;
          closeConfirm(); S.busy = true; applyButtons();
          try {
            const d = await a.run();
            if(d && d.success) toast(a.ok); else toast('Failed: ' + ((d && d.message) || 'no response'), false);
          } catch(e){ toast('Could not send command: ' + e.message, false); }
          finally {
            S.busy = false; applyButtons(); refresh(); refreshHeadcount();
            if(kind === 'allclear' && typeof window.safeIncidentRefresh === 'function') window.safeIncidentRefresh();
          }
        });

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
