/**
 * @file dashboard/js/pages/reports/reports-init.js
 * @description Reports start-up: loads alarm events (monthly bar chart, summary, paginated table) and drill history.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → reports-charts → reports-export → reports-drills → reports-view → reports-init.
 */
      /** Loads GET /api/events, draws the current-year bar chart and hands the events to the view. @returns {Promise<void>} */
      async function load() {
        // current year only — otherwise Jan 2026 and Jan 2027 would stack in one bar
        const yr = new Date().getFullYear();
        document.getElementById('bar-year').textContent = yr;
        try {
          allEvents = await fetch(`${API}/events`).then(r => r.json());
          if (!Array.isArray(allEvents)) allEvents = [];
          if (allEvents.length) {
            const counts = new Array(12).fill(0);
            allEvents.forEach(e => {
              const d = new Date((e.timestamp || '').replace(' ', 'T'));
              if (!isNaN(d) && d.getFullYear() === yr) counts[d.getMonth()]++;
            });
            initBarChart(counts);
          }
        } catch(e) { console.warn('API:', e.message); allEvents = []; }
        ReportsView.setEvents(allEvents);   // summary KPIs, shake-level donut, seismic table (page 1)
      }
      Promise.all([load(), ReportDrills.load()]).then(() => ReportsView.focusDeepLink());
      setInterval(() => ReportDrills.load(), 30000);
