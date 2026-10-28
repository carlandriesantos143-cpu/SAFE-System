/**
 * @file dashboard/js/pages/index/overview-core.js
 * @description Overview: session guard, token-attached fetch, formatting helpers, live clock, count-up and the waveform chart.
 * Overview page (index.html). Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: overview-core → overview-refresh → overview-actions (shell scripts are deferred and run after these).
 */
      /* ── Auth guard + token-attached fetch (unchanged contract) ── */
      (function(){ var t = sessionStorage.getItem('safe_token'); if(!t) window.location.href = 'login.html'; })();
      (function(){
        var _f = window.fetch.bind(window);
        window.fetch = function(url, opts){
          opts = opts || {}; opts.headers = opts.headers || {};
          opts.headers['x-safe-token'] = sessionStorage.getItem('safe_token') || '';
          return _f(url, opts);
        };
      })();
      /** Clears the session and opens the sign-in page. @returns {void} */
      function doLogout(){
        sessionStorage.removeItem('safe_token'); sessionStorage.removeItem('safe_role'); sessionStorage.removeItem('safe_user');
        window.location.replace('login.html');
      }
      const API = window.location.hostname === 'localhost'
        ? 'http://localhost:8080/api'
        : `https://${window.location.hostname}/api`;

      /* ── Helpers ── */
      let currentThreshold = null;   // from /api/settings only
      let nodeId = null;              // from /api/diagnostics only
      const AX = { x:'#6c7bff', y:'#2fd08a', z:'#f4c430' };
      const IS_SA = window.SAFE_IS_SA !== false;   // safe-guard.js: false only for the Building Safety Officer

      // Audit 3: sensor-relative shake level (safe-levels.js) — NOT PHIVOLCS Intensity / PEIS.
      const intensity = p => window.safeLevel(p);
      // Badge with a last-resort fallback: always a real label ("Minor Shake" if the helper is unavailable)
      const levelBadge = p => { try { return window.safeLevelBadge(p); } catch(e){ return '<span class="intensity shk-minor">Minor Shake</span>'; } };
      const BUCKETS = window.SAFE_LEVEL_BUCKETS;
      const peakOf = e => Math.max(Math.abs(+e.peak_x||0), Math.abs(+e.peak_y||0), Math.abs(+e.peak_z||0));
      document.getElementById('level-note').textContent = window.SAFE_LEVEL_NOTE;
      document.getElementById('evt-levels-sub').textContent = 'Sensor-relative shake level · ' +
        (window.SAFE_LEVEL_RANGE_TEXT || 'Minor < 0.90 · Moderate 0.90–2.50 · Strong 2.51–4.50 · Severe ≥ 4.51 m/s²');
      const fmtUptime = s => { s=+s||0; const h=Math.floor(s/3600), m=Math.floor((s%3600)/60); return h>0?`${h}h ${m}m`:`${m}m`; };
      const fmtDate = ts => ts ? (ts+'').split('T')[0].split(' ')[0] : '—';
      const fmtTime = ts => { if(!ts) return '—'; const p=(ts+'').replace('T',' ').split(' '); return p[1]?p[1].slice(0,5):p[0]; };
      // 24-h HH:MM:SS for the event table's Time column (fmtTime stays HH:MM for compact labels)
      const fmtClock = ts => { const m = /[T ](\d{2}:\d{2})(:\d{2})?/.exec(ts ? ts+'' : ''); return m ? m[1] + (m[2] || ':00') : '—'; };
      /**
       * Escapes &, < and > for HTML.
       * @param {*} s
       * @returns {string}
       */
      function esc(s){ return (s+'').replace(/[&<>]/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])); }

      /* ── Live clock ── */
      /** Updates the header clock every second. */
      function tick(){
        const now = new Date();
        document.getElementById('clock').textContent =
          now.toLocaleTimeString('en-US', { hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:true });
      }
      tick(); setInterval(tick, 1000);

      /* ── Count-up (once) ── */
      /**
       * Animates a number from 0 to target once per value.
       * @param {HTMLElement} el
       * @param {number} target
       * @param {{dec?: number, unit?: string}} [opts]
       */
      function countUp(el, target, opts){
        opts = opts||{}; const dec = opts.dec||0, unit = opts.unit||'';
        if(el.dataset.done === String(target)){ return; }
        el.dataset.done = String(target);
        const start = performance.now(), dur = 650, from = 0;
        function step(t){
          const k = Math.min((t-start)/dur, 1), e = 1-Math.pow(1-k,3), v = from + (target-from)*e;
          el.firstChild ? (el.childNodes[0].nodeValue = v.toFixed(dec)) : (el.textContent = v.toFixed(dec));
          if(k<1) requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      }

      /* ── Waveform chart ── */
      let histChart=null, histReady=false;
      /**
       * Vertical gradient fill for one axis line.
       * @param {string} color Hex color.
       * @returns {function(object): (CanvasGradient|string)}
       */
      function axisFill(color){
        return (ctx)=>{
          const {chart} = ctx; const {ctx:c, chartArea} = chart;
          if(!chartArea) return 'transparent';
          const g = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
          g.addColorStop(0, color+'40'); g.addColorStop(1, color+'00');
          return g;
        };
      }
      /**
       * Chart.js dataset for one axis.
       * @param {string} label X, Y or Z.
       * @param {string} color
       * @returns {object}
       */
      function ds(label, color){
        return { label, data:[], borderColor:color, borderWidth:1.7, tension:.32,
          pointRadius:(c)=> c.dataIndex===c.dataset.data.length-1 ? 3.5 : 0,
          pointBackgroundColor:color, pointBorderColor:'#0d1220', pointBorderWidth:1.5,
          fill:true, backgroundColor:axisFill(color) };
      }
      const thrBand = {
        id:'thrBand',
        beforeDatasetsDraw(c){
          const {ctx, chartArea:a, scales} = c; if(!a || currentThreshold == null) return;
          const yTop = scales.y.getPixelForValue(currentThreshold);
          const yBot = scales.y.getPixelForValue(-currentThreshold);
          ctx.save();
          ctx.fillStyle = 'rgba(255,82,82,0.06)';
          ctx.fillRect(a.left, yTop, a.right-a.left, yBot-yTop);
          ctx.strokeStyle = 'rgba(255,82,82,0.45)'; ctx.lineWidth = 1; ctx.setLineDash([4,3]);
          [currentThreshold,-currentThreshold].forEach(v=>{
            const y = scales.y.getPixelForValue(v);
            ctx.beginPath(); ctx.moveTo(a.left,y); ctx.lineTo(a.right,y); ctx.stroke();
          });
          ctx.restore();
        }
      };
      /** Creates the waveform chart once (with the ±threshold band). */
      function initHist(){
        if(histReady) return; histReady = true;
        document.getElementById('chart-placeholder').style.display='none';
        const cv = document.getElementById('history-chart'); cv.style.display='block';
        histChart = new Chart(cv.getContext('2d'), {
          type:'line',
          data:{ labels:[], datasets:[ ds('X',AX.x), ds('Y',AX.y), ds('Z',AX.z) ] },
          options:{
            responsive:true, maintainAspectRatio:false, animation:{duration:220},
            interaction:{ mode:'index', intersect:false },
            plugins:{
              legend:{display:false},
              tooltip:{ backgroundColor:'#1e2739', borderColor:'rgba(255,255,255,.12)', borderWidth:1,
                titleColor:'#97a3b8', bodyColor:'#e9eef7', padding:10, cornerRadius:8, displayColors:true,
                callbacks:{ title:()=> '', label:(i)=> ` ${i.dataset.label}  ${(+i.parsed.y).toFixed(3)} m/s²` } }
            },
            scales:{
              x:{ display:false, grid:{display:false} },
              y:{ suggestedMin:-Math.max(2,currentThreshold*1.3), suggestedMax:Math.max(2,currentThreshold*1.3),
                grid:{ color:'rgba(255,255,255,0.05)', drawTicks:false },
                border:{display:false},
                ticks:{ color:'#5d6b82', font:{family:"'JetBrains Mono'", size:10}, maxTicksLimit:5,
                  callback:v=> (+v).toFixed(1) } }
            }
          },
          plugins:[thrBand]
        });
      }
