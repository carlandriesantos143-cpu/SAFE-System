/**
 * @file dashboard/js/pages/reports/reports-charts.js
 * @description Reports: date range defaults, format toggle, monthly bar chart and shake-level donut.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → reports-charts → reports-export → reports-init.
 */
      let fmt = 'pdf';
      let allEvents = [];
      let barChart;

      const today = new Date().toISOString().split('T')[0];
      const firstDay = today.slice(0, 8) + '01';
      document.getElementById('rpt-from').value = firstDay;
      document.getElementById('rpt-to').value = today;

      /**
       * Selects the export format. Used by onclick handlers.
       * @param {"pdf"|"csv"} f
       */
      function setFmt(f) {
        fmt = f;
        document.getElementById('fmt-pdf').className = 'radio-btn' + (f === 'pdf' ? ' active' : '');
        document.getElementById('fmt-csv').className = 'radio-btn' + (f === 'csv' ? ' active' : '');
        document.getElementById('fmt-pdf').textContent = (f === 'pdf' ? '●' : '○') + ' PDF report';
        document.getElementById('fmt-csv').textContent = (f === 'csv' ? '●' : '○') + ' CSV data';
      }

      /**
       * Creates or updates the events-per-month bar chart.
       * @param {number[]} counts 12 monthly counts.
       */
      function initBarChart(counts) {
        const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        document.getElementById('bar-placeholder').style.display = 'none';
        document.getElementById('bar-chart').style.display = 'block';
        if (barChart) { barChart.data.datasets[0].data = counts; barChart.update(); return; }
        barChart = new Chart(document.getElementById('bar-chart').getContext('2d'), {
          type: 'bar',
          data: {
            labels: months,
            datasets: [{ data: counts, backgroundColor: "#0284C7", borderRadius: 4, borderSkipped: false }],
          },
          options: {
            responsive: true, maintainAspectRatio: true,
            plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => `${ctx.parsed.y} events` } } },
            scales: {
              x: { grid: { display: false }, ticks: { color: '#64748B', font: { size: 11 } } },
              y: { grid: { color: '#E2E8F0' }, ticks: { color: '#64748B', font: { size: 11 }, stepSize: 1 }, min: 0 },
            },
          },
        });
      }

      /* Shake-level distribution (sensor-relative Minor / Moderate / Strong / Severe from safe-levels.js; moved from the Overview). */
      let levelDonut = null;
      // Legend / chart label for a level: never "undefined", even with an older cached safe-levels.js
      const shortOf = b => (b && (b.short || String(b.nm || b.label || b.name || 'Minor Shake').replace(/\s*Shake$/i, ''))) || 'Minor';
      /**
       * Shake-level distribution donut and legend.
       * @param {object[]} events
       */
      function renderLevelDonut(events) {
        const B = window.SAFE_LEVEL_BUCKETS || [];
        const peakOf = e => Math.max(Math.abs(+e.peak_x||0), Math.abs(+e.peak_y||0), Math.abs(+e.peak_z||0));
        const counts = {}; B.forEach(b => counts[b.key] = 0);
        events.forEach(e => { const it = window.safeLevel(peakOf(e)); if (it) counts[it.key] = (counts[it.key]||0) + 1; });
        const active = B.filter(b => counts[b.key] > 0), total = events.length;
        const empty = document.getElementById('donut-empty'), block = document.getElementById('donut-block');
        document.getElementById('level-note').textContent = window.SAFE_LEVEL_NOTE || '';
        if (!total || !active.length || !window.Chart) { empty.style.display = 'block'; block.style.display = 'none'; return; }
        empty.style.display = 'none'; block.style.display = 'block';
        document.getElementById('donut-total').textContent = total;
        const data = active.map(b => counts[b.key]), colors = active.map(b => b.color);
        if (!levelDonut) {
          levelDonut = new Chart(document.getElementById('donut-chart').getContext('2d'), {
            type: 'doughnut',
            data: { labels: active.map(shortOf), datasets: [{ data, backgroundColor: colors, borderColor: '#FFFFFF', borderWidth: 2, hoverOffset: 4 }] },
            options: { cutout: '70%', animation: { duration: 400 }, plugins: { legend: { display: false },
              tooltip: { backgroundColor: '#0F172A', cornerRadius: 8, padding: 8,
                callbacks: { label: i => ` ${i.label}: ${i.parsed} (${((i.parsed / total) * 100).toFixed(0)}%)` } } } }
          });
        } else {
          levelDonut.data.labels = active.map(shortOf);
          levelDonut.data.datasets[0].data = data; levelDonut.data.datasets[0].backgroundColor = colors; levelDonut.update();
        }
        document.getElementById('donut-legend').innerHTML = active.map(b => `
          <div class="row">
            <span class="legend-swatch" style="background:${b.color}"></span>
            <span class="nm">${shortOf(b)}</span>
            <span class="ct">${counts[b.key]}</span>
            <span class="pc">${((counts[b.key] / total) * 100).toFixed(0)}%</span>
          </div>`).join('');
      }

      // Audit 3: same sensor-relative scale as Overview/Events (safe-levels.js). Never "PHIVOLCS".
      const levelText = p => { try { return window.safeLevelText(p) || 'Minor Shake'; } catch (e) { return 'Minor Shake'; } };
