/**
 * @file dashboard/js/pages/live/live-feed.js
 * @description Live waveform feed: loads the selected window every second and marks stale data.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → live-chart → live-feed.
 */
      /**
       * @param {string} ts
       * @returns {string} HH:MM:SS (24 h).
       */
      function fmtTime(ts) {
        const d = new Date(ts.replace(" ", "T"));
        return isNaN(d)
          ? ts
          : d.toLocaleTimeString("en-US", {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
              hour12: false,
            });
      }

      /** Loads GET /api/sensor/history for the window and updates the chart and readouts. @returns {Promise<void>} */
      async function refresh() {
        try {
          // Real time window (server-side, peak-preserving downsample) — 1 h is really 1 h now
          const hist = await fetch(`${API}/sensor/history?secs=${limitSecs}&points=600`).then(
            (r) => r.json(),
          );
          const fs = document.getElementById("feed-status");
          if (!Array.isArray(hist) || hist.length === 0) {
            fs.textContent = "No readings in this window. The sensor unit is offline or not sending data.";
            fs.style.color = "var(--crit)";   // theme token, not a raw hex
          }
          if (Array.isArray(hist) && hist.length > 0) {
            const lastTs = new Date(hist[hist.length - 1].timestamp.replace(" ", "T")).getTime();
            const age = Date.now() - lastTs;
            const live = age < STALE_MS;
            fs.textContent = live
              ? `Live · ${hist.length} points · last reading ${Math.max(0, Math.round(age / 1000))}s ago`
              : `STALE — last reading ${fmtTime(hist[hist.length - 1].timestamp)} (${Math.round(age / 1000)}s ago). Sensor offline.`;
            fs.style.color = live ? "var(--good)" : "var(--crit)";
            initChart();
            // re-show the canvas if it was hidden while the sensor was offline
            document.getElementById("chart-placeholder").style.display = "none";
            document.getElementById("live-chart").style.display = "block";
            chart.data.labels = hist.map((r) => fmtTime(r.timestamp));
            chart.data.datasets[0].data = hist.map((r) => parseFloat(r.x_ms2));
            chart.data.datasets[1].data = hist.map((r) => parseFloat(r.y_ms2));
            chart.data.datasets[2].data = hist.map((r) => parseFloat(r.z_ms2));
            chart.update();
            const last = hist[hist.length - 1];
            document.getElementById("live-x").textContent = parseFloat(
              last.x_ms2,
            ).toFixed(2);   // ADXL345 ±2g resolution ≈ 0.04 m/s² — more decimals would be false precision
            document.getElementById("live-y").textContent = parseFloat(
              last.y_ms2,
            ).toFixed(2);   // ADXL345 ±2g resolution ≈ 0.04 m/s² — more decimals would be false precision
            document.getElementById("live-z").textContent = parseFloat(
              last.z_ms2,
            ).toFixed(2);   // ADXL345 ±2g resolution ≈ 0.04 m/s² — more decimals would be false precision
            ["live-x", "live-y", "live-z"].forEach(
              (id) =>
                (document.getElementById(id).className =
                  "big " + (live ? id.replace("live-", "") + "-color" : "waiting")),
            );
          } else {
            document.getElementById("chart-placeholder").style.display =
              "block";
            if (chartReady)
              document.getElementById("live-chart").style.display = "none";
            ["live-x", "live-y", "live-z"].forEach((id) => {
              document.getElementById(id).textContent = "—";
              document.getElementById(id).className = "big waiting";
            });
          }
        } catch (e) {
          console.warn("API:", e.message);
          const fs = document.getElementById("feed-status");
          fs.textContent = "Cannot reach SAFE server — graph is not updating.";
          fs.style.color = "var(--crit)";   // theme token, not a raw hex
        }
      }
      loadThreshold();
      refresh();
      setInterval(refresh, 1000);
      setInterval(loadThreshold, 10000);
