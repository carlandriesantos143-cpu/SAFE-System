/**
 * @file dashboard/js/pages/reports/reports-init.js
 * @description Reports start-up: loads events and draws both charts.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → reports-charts → reports-export → reports-init.
 */
      /** Loads GET /api/events and renders the current-year bar chart and the level donut. @returns {Promise<void>} */
      async function load() {
        try {
          allEvents = await fetch(`${API}/events`).then(r => r.json());
          if (allEvents.length) {
            // current year only — otherwise Jan 2026 and Jan 2027 would stack in one bar
            const yr = new Date().getFullYear();
            document.getElementById('bar-year').textContent = yr;
            const counts = new Array(12).fill(0);
            allEvents.forEach(e => {
              const d = new Date((e.timestamp || '').replace(' ', 'T'));
              if (!isNaN(d) && d.getFullYear() === yr) counts[d.getMonth()]++;
            });
            initBarChart(counts);
          }
          try { renderLevelDonut(Array.isArray(allEvents) ? allEvents : []); } catch (e) { console.warn('[reports] level chart:', e.message); }
        } catch(e) { console.warn('API:', e.message); }
      }
      load();
