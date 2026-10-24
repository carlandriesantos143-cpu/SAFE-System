/**
 * @file dashboard/js/pages/live/live-chart.js
 * @description Live waveform: threshold lines, the three-axis chart and its axis / time-window controls.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → live-chart → live-feed.
 */
      let limitSecs = 60;
      let chartReady = false;
      let chart;
      let currentThreshold = null;   // loaded from /api/settings — no hardcoded value
      const STALE_MS = 15000;         // same rule the server uses for "online"
      /** Shows the current threshold in the legend and info card. */
      function paintThreshold() {
        const t = currentThreshold != null ? currentThreshold.toFixed(2) : '—';
        document.getElementById('legend-thr').textContent = t;
        document.getElementById('info-thr').textContent = t;
      }

      /** Loads the saved threshold (GET /api/settings) and rescales the chart. @returns {Promise<void>} */
      async function loadThreshold() {   
        try {
          const s = await fetch(`${API}/settings`).then(r => r.json());
          if (s.threshold && Number.isFinite(parseFloat(s.threshold))) {
            currentThreshold = parseFloat(s.threshold);
            paintThreshold();
            if (chartReady && chart) {
              chart.options.scales.y.min = -(Math.max(currentThreshold,2)+0.5);
              chart.options.scales.y.max =  (Math.max(currentThreshold,2)+0.5);
              chart.update();
            }
          }
        } catch(e) {}
      }

      // Axis colours come from the css/base.css tokens (--x / --y / --z) so the chart and legend never drift apart
      const AXIS_COL = (function () {
        const cs = getComputedStyle(document.documentElement);
        return ['--x', '--y', '--z'].map((v, i) => (cs.getPropertyValue(v) || '').trim() || ['#0284C7', '#BE185D', '#6D28D9'][i]);
      })();
      /** Creates the chart once (axis colors from the --x/--y/--z CSS tokens). */
      function initChart() {
        if (chartReady) return;
        chartReady = true;
        document.getElementById("chart-placeholder").style.display = "none";
        document.getElementById("live-chart").style.display = "block";
        chart = new Chart(
          document.getElementById("live-chart").getContext("2d"),
          {
            type: "line",
            data: {
              labels: [],
              datasets: [
                {
                  label: "X",
                  data: [],
                  borderColor: AXIS_COL[0],
                  borderWidth: 2,
                  pointRadius: 0,
                  tension: 0.3,
                },
                {
                  label: "Y",
                  data: [],
                  borderColor: AXIS_COL[1],
                  borderWidth: 2,
                  pointRadius: 0,
                  tension: 0.3,
                },
                {
                  label: "Z",
                  data: [],
                  borderColor: AXIS_COL[2],
                  borderWidth: 2,
                  pointRadius: 0,
                  tension: 0.3,
                },
              ],
            },
            options: {
              responsive: true,
              maintainAspectRatio: true,
              plugins: {
                legend: { display: false },
                tooltip: {
                  mode: "index",
                  intersect: false,
                  callbacks: {
                    label: (ctx) =>
                      `${ctx.dataset.label}: ${ctx.parsed.y.toFixed(2)} m/s²`,
                  },
                },
              },
              scales: {
                x: {
                  display: true,
                  ticks: {
                    maxTicksLimit: 8,
                    color: "#64748B",
                    font: { size: 10 },
                  },
                  grid: { color: "#E2E8F0" },
                },
                y: {
                  min: -(Math.max(currentThreshold || 0, 2) + 0.5),
                  max: (Math.max(currentThreshold || 0, 2) + 0.5),
                  grid: { color: "#E2E8F0" },
                  ticks: {
                    color: "#64748B",
                    font: { size: 10 },
                    callback: (v) => v.toFixed(1),
                  },
                },
              },
              animation: { duration: 200 },
            },
            plugins: [
              {
                id: "thr",
                afterDraw(c) {
                  const { ctx, chartArea: a, scales } = c;
                  if (currentThreshold == null) return;
                  [currentThreshold, -currentThreshold].forEach((v) => {
                    const y = scales.y.getPixelForValue(v);
                    ctx.save();
                    ctx.strokeStyle = "rgba(220,38,38,0.55)";
                    ctx.lineWidth = 1;
                    ctx.setLineDash([4, 3]);
                    ctx.beginPath();
                    ctx.moveTo(a.left, y);
                    ctx.lineTo(a.right, y);
                    ctx.stroke();
                    ctx.restore();
                  });
                },
              },
            ],
          },
        );
      }

      /**
       * Shows or hides one axis. Used by onclick handlers.
       * @param {number} idx 0 = X, 1 = Y, 2 = Z.
       * @param {string} btnId
       * @param {string} activeClass
       */
      function toggleAxis(idx, btnId, activeClass) {
        if (!chartReady) return;
        chart.data.datasets[idx].hidden = !chart.data.datasets[idx].hidden;
        const btn = document.getElementById(btnId);
        btn.className = chart.data.datasets[idx].hidden
          ? "axis-btn"
          : `axis-btn ${activeClass}`;
        chart.update();
      }

      /**
       * Selects the time window and refreshes. Used by onclick handlers.
       * @param {number} secs
       * @param {string} btnId
       */
      function setTime(secs, btnId) {
        limitSecs = secs;
        document
          .querySelectorAll(".time-btn")
          .forEach((b) => b.classList.remove("active"));
        document.getElementById(btnId).classList.add("active");
        refresh();
      }
