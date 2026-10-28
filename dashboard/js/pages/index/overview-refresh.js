/**
 * @file dashboard/js/pages/index/overview-refresh.js
 * @description Overview refresh loop (every 2 s): status hero, KPIs, waveform, node health and recent events.
 * Overview page (index.html). Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: overview-core → overview-refresh → overview-actions (shell scripts are deferred and run after these).
 */
      /* ── Node-health render ── */
      /**
       * Wi-Fi signal bars for an RSSI value.
       * @param {number} rssi dBm (negative).
       * @returns {string} HTML.
       */
      function rssiBars(rssi){
        // rssi in dBm (negative). >-60 strong, >-70 ok, >-80 weak
        let lvl = 0, cls='';
        if(rssi>=-60){ lvl=4; } else if(rssi>=-67){ lvl=3; } else if(rssi>=-75){ lvl=3; cls='w'; }
        else if(rssi>=-85){ lvl=2; cls='w'; } else { lvl=1; cls='c'; }
        let s='<span class="bars">';
        for(let i=1;i<=4;i++) s += `<span class="${i<=lvl?'on '+cls:''}" style="height:${5+i*2.5}px"></span>`;
        s+='</span>';
        return s;
      }
      /**
       * Renders the node-health rows (Super Admin) from GET /api/diagnostics.
       * @param {object} d
       */
      function renderDiag(d){
        const body = document.getElementById('diag-body');
        nodeId = d.node_id || null;
        document.getElementById('h-node').textContent = nodeId || '—';
        const rssi = d.rssi;
        const heap = d.free_heap!=null ? (d.free_heap/1024).toFixed(0)+' KB' : '—';
        const broker = d.broker_ip ? `${(d.broker_ip+'').includes('hivemq')?'HiveMQ':esc(d.broker_ip)} · TLS ${esc(String(d.mqtt_port||8883))}` : '—';
        body.innerHTML = `
          <div class="hr-row"><span class="hk"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.55a11 11 0 0 1 14 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>Wi-Fi signal</span>
            <span class="hv" style="display:flex;align-items:center;gap:9px;">${rssi!=null?rssiBars(rssi):''}<span>${rssi!=null?rssi+' dBm':'—'}</span></span></div>
          <div class="hr-row"><span class="hk">Free heap</span><span class="hv">${heap}</span></div>
          <div class="hr-row"><span class="hk">MQTT broker</span><span class="hv">${broker}</span></div>
          <div class="hr-row"><span class="hk">Firmware</span><span class="hv">${esc(d.fw_version||'—')}</span></div>
          <div class="hr-row"><span class="hk">ESP IP</span><span class="hv">${esc(d.esp_ip||'—')}</span></div>`;
      }

      /* ── Hero ── */
      /**
       * Sets the hero strip for the sensor state (alarm, drill, calibrating, monitoring, offline).
       * @param {{online: boolean, mode: string}} sensor
       */
      function setHero(sensor){
        const b = document.body; b.classList.remove('alert','drill');
        const eyebrow = document.getElementById('hero-eyebrow');
        const title = document.getElementById('hero-title');
        const sub = document.getElementById('hero-sub');
        const online = sensor.online, mode = sensor.mode;
        if(online && mode==='EARTHQUAKE'){
          b.classList.add('alert');
          eyebrow.textContent='⚠ Alarm active'; title.textContent='EARTHQUAKE ALARM ACTIVE';
          sub.textContent='Sustained shaking detected by the building sensor · Siren & beacon on · DUCK · COVER · HOLD';
        } else if(online && mode==='DRILL'){
          b.classList.add('drill');
          eyebrow.textContent='Drill mode'; title.textContent='Drill in progress — not a real earthquake';
          sub.textContent='Occupants with SAFE Alert can respond Safe / Need Help';
        } else if(online && mode==='CALIBRATING'){
          eyebrow.textContent='System status'; title.textContent='Calibrating sensor';
          sub.textContent='Establishing baseline — hold still';
        } else if(online){
          eyebrow.textContent='System status'; title.textContent='All clear — Monitoring';
          sub.textContent='Saint Benedict Hall · Sensor online';
        } else {
          eyebrow.textContent='System status'; title.textContent='Sensor unit offline';
          sub.textContent='No data from the sensor unit for 15 s+ · the local siren still works on its own while the unit has power';
        }
      }

      /* ── Main refresh ── */
      let firstLoad = true;
      /**
       * Loads /api/overview and the panel data in parallel and renders every panel inside its own error boundary.
       * A network failure shows "Server unreachable" instead of the last live state.
       * @returns {Promise<void>}
       */
      async function refresh(){
        try{
          // tag network/server failures so a front-end error (e.g. Chart.js CDN blocked) is never reported as "server unreachable"
          const ov = await fetch(`${API}/overview`).then(r=>{ if(!r.ok) throw new Error('HTTP '+r.status); return r.json(); })
            .catch(err=>{ err._net = true; throw err; });
          const s = ov.sensor, online = s.online;

          // LIVE pill
          const lp = document.getElementById('live-pill'), lt = document.getElementById('live-txt');
          const PILL = { EARTHQUAKE:'Earthquake alarm active', DRILL:'Drill in progress', CALIBRATING:'Calibrating sensor' };
          if(online){ lp.className='live-pill'; lt.textContent = PILL[s.mode] || 'System normal · Monitoring'; }
          else { lp.className='live-pill off'; lt.textContent='Sensor offline'; }
          document.getElementById('wf-meta').textContent = online
            ? (IS_SA ? 'Last 60 samples · deviation from baseline · ±threshold band' : 'Last 12 seconds · dashed lines mark the alarm level')
            : 'Paused · last readings before the sensor went offline';
          // Sensor status badge (plain Online / Offline for every role; node ID stays in the Super Admin header chip)
          const dbg = document.getElementById('diag-badge');
          dbg.className = 'badge ' + (online ? 'green' : 'grey');
          dbg.innerHTML = `<span class="dot"></span>${online ? 'Online' : 'Offline'}`;

          setHero(s);

          // Hero meta
          document.getElementById('hm-mode').innerHTML = s.mode
            ? `<span class="badge ${s.mode==='EARTHQUAKE'?'red':s.mode==='DRILL'?'amber':s.mode==='CALIBRATING'?'info':'green'}"><span class="dot"></span>${s.mode.charAt(0)+s.mode.slice(1).toLowerCase()}</span>`
            : '—';
          document.getElementById('hm-ping').textContent = s.last_ping || '—';
          document.getElementById('hm-i2c').innerHTML = online
            ? '<span style="color:var(--good)">Streaming</span>' : '<span style="color:var(--text-low)">—</span>';

          // KPI: sensor
          const kv = document.getElementById('k-sensor-val');
          kv.textContent = online ? 'ONLINE' : 'OFFLINE';
          kv.style.color = online ? 'var(--good)' : 'var(--text-low)';
          kv.style.fontSize = '22px';
          document.getElementById('k-sensor-foot').textContent = s.last_ping ? `Last heartbeat: ${s.last_ping}` : 'Last heartbeat: —';

          // KPI: total events
          const totEl = document.getElementById('k-total-val');
          if(firstLoad) countUp(totEl, ov.stats.total_events||0); else totEl.textContent = ov.stats.total_events||0;
          document.getElementById('k-total-foot').textContent = ov.stats.last_event_date ? `Incl. tests · last ${fmtDate(ov.stats.last_event_date)}` : 'No events yet';

          // KPI: uptime
          document.getElementById('k-uptime-val').textContent = online ? fmtUptime(ov.stats.uptime) : '—';

          // Parallel: history, events, stats, settings, diagnostics
          const [hist, evts, estats, settings, diag] = await Promise.all([
            fetch(`${API}/sensor/history?limit=60`).then(r=>r.json()).catch(()=>[]),
            fetch(`${API}/events`).then(r=>r.json()).catch(()=>[]),
            fetch(`${API}/events/stats`).then(r=>r.json()).catch(()=>({})),
            fetch(`${API}/settings`).then(r=>r.json()).catch(()=>({})),
            IS_SA ? fetch(`${API}/diagnostics`).then(r=>r.json()).catch(()=>({})) : Promise.resolve({}),   // device details: Super Admin only
          ]);

          if(settings && Number.isFinite(parseFloat(settings.threshold))){ currentThreshold = parseFloat(settings.threshold); }
          document.getElementById('hm-thr').innerHTML = currentThreshold!=null ? `±${currentThreshold.toFixed(2)} <small>m/s²</small>` : '—';
          document.getElementById('legend-thr').textContent = currentThreshold!=null ? currentThreshold.toFixed(2) : '—';

          // Each panel renders inside its own error boundary: a fault in one (for example a stale cached
          // helper script) is logged and never stops the waveform, the events table or the other panels.
          const safely = (name, fn) => { try { fn(); } catch(err){ console.warn(`[overview] ${name} panel:`, err && err.message); } };

          // Waveform first: it never depends on the shake-level helpers
          safely('waveform', () => {
            if(Array.isArray(hist) && hist.length && window.Chart){
              initHist();
              histChart.data.labels = hist.map((_,i)=>i);
              histChart.data.datasets[0].data = hist.map(r=> parseFloat(r.x_ms2));
              histChart.data.datasets[1].data = hist.map(r=> parseFloat(r.y_ms2));
              histChart.data.datasets[2].data = hist.map(r=> parseFloat(r.z_ms2));
              histChart.update();
            }
          });

          // KPI: strongest peak
          safely('highest peak', () => {
            const pkVal = document.getElementById('k-peak-val'), pkFoot = document.getElementById('k-peak-foot');
            if(estats && estats.strongest_peak){
              const sp = parseFloat(estats.strongest_peak);
              pkVal.innerHTML = `${(Number.isFinite(sp) ? sp : 0).toFixed(2)}<span class="u">m/s²</span>`;
              pkFoot.innerHTML = levelBadge(sp);
            } else { pkVal.innerHTML = `—<span class="u">m/s²</span>`; pkFoot.innerHTML = '<span class="skeleton">No events yet</span>'; }
          });

          // KPI: broker footer from diagnostics + node health (Super Admin rows)
          safely('sensor status', () => {
            document.getElementById('k-uptime-foot').textContent =
              'Broker: ' + (diag && diag.broker_ip ? ((diag.broker_ip+'').includes('hivemq')?'HiveMQ · TLS':'Connected') : '—');
            renderDiag(diag||{});
            if(diag && diag.online && !diag.diag_live){
              // current firmware does not publish safe/system/diagnostics — say so once instead of 5 dashes
              document.getElementById('diag-body').innerHTML =
                '<div class="hr-row"><span class="hk">Telemetry</span><span class="hv" style="color:var(--good)">Receiving (5 Hz)</span></div>' +
                '<div class="hr-row"><span class="hk">Device details</span><span class="hv" style="color:var(--text-low)">Not reported by current firmware</span></div>';
            }
          });

          // Recent events table (one bad row renders as a plain row instead of emptying the table)
          safely('recent events', () => {
            const ph = document.getElementById('events-placeholder'), tbl = document.getElementById('events-table');
            if(Array.isArray(evts) && evts.length){
              ph.style.display='none'; tbl.style.display='table';
              document.getElementById('events-tbody').innerHTML = evts.slice(0,6).map((e,i)=>{
                const pk = peakOf(e);
                let it = null; try { it = intensity(pk); } catch(err){}
                return `<tr${i===0?' class="is-latest"':''}>
                  <td class="evid">#${esc(e.id||e.event_num)}${i===0?'<span class="latest-tag">Latest</span>':''}</td>
                  <td class="ts">${esc(fmtDate(e.timestamp))}</td>
                  <td class="ts">${esc(fmtClock(e.timestamp))}</td>
                  <td class="mono" style="color:${(it && it.color)||'var(--text-hi)'}">${pk.toFixed(2)}</td>
                  <td>${levelBadge(pk)}</td>
                  <td class="mono dim">${e.duration_s!=null?(+e.duration_s).toFixed(1)+'s':'—'}</td>
                </tr>`;
              }).join('');
            } else { tbl.style.display='none'; ph.style.display='block'; }
          });

          firstLoad = false;
        } catch(e){
          console.warn('API:', e.message);
          if(!e || !e._net) return;
          // Server/VM unreachable — never keep showing the last "Live" state
          const lp = document.getElementById('live-pill'), lt = document.getElementById('live-txt');
          lp.className='live-pill off'; lt.textContent='Server unreachable';
          document.body.classList.remove('alert','drill');
          document.getElementById('hero-eyebrow').textContent='Dashboard status';
          document.getElementById('hero-title').textContent='Cannot reach SAFE server';
          document.getElementById('hero-sub').textContent='Check the internet / VM. The building siren does not depend on this dashboard.';
        }
      }

      // Refresh button
      document.getElementById('refresh-btn').addEventListener('click', function(){
        this.classList.remove('spin'); void this.offsetWidth; this.classList.add('spin');
        refresh();
      });

      refresh();
      setInterval(refresh, 2000);
