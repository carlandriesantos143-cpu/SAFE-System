/**
 * @file dashboard/js/pages/events.js
 * @description Event history: searchable, paginated alarm-event table, summary stats and CSV export (refreshes every 10 s).
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Loaded after js/shared/page-auth.js (API, token-attached fetch).
 */
      let allEvents = [];
      let evtPage = 1;
      const EVT_PER_PAGE = 10;

      // Audit 3: ONE sensor-relative scale (safe-levels.js) for table AND CSV.
      // (Before, the table said "V Moderate" while the CSV said "Intensity VI" for the same event.)
      // Shake-level helpers with a last-resort fallback, so one row can never stop the table or the CSV
      const levelText = p => { try { return window.safeLevelText(p) || 'Minor Shake'; } catch (e) { return 'Minor Shake'; } };
      const levelBadge = p => { try { return window.safeLevelBadge(p); } catch (e) { return '<span class="intensity shk-minor">Minor Shake</span>'; } };
      const intv = p => window.safeLevel(p);
      const absPeak = e => Math.max(Math.abs(+e.peak_x || 0), Math.abs(+e.peak_y || 0), Math.abs(+e.peak_z || 0));
      /**
       * Splits the stored local timestamp ("YYYY-MM-DD HH:MM:SS" or ISO "YYYY-MM-DDTHH:MM:SS…") into its two columns.
       * @param {*} ts
       * @returns {[string, string]} [date "YYYY-MM-DD", time 24-h "HH:MM:SS"]; "—" for a missing part.
       */
      const splitTs = ts => {
        const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/.exec(String(ts || ""));
        if (!m) return [String(ts || "—"), "—"];
        return [m[1], m[2].length === 5 ? m[2] + ":00" : m[2]];
      };
      const escH = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
      /** Event number shown in the table (#id, falling back to the node's event_num). @param {object} e @returns {number} */
      const evNo = e => parseInt(e.id || e.event_num, 10);

      // Event # filter: digits only (type="number" still lets e, E, +, - and . through on most browsers)
      const searchEl = document.getElementById("search-input");
      searchEl.addEventListener("keydown", ev => { if (["e", "E", "+", "-", ".", ","].includes(ev.key)) ev.preventDefault(); });
      searchEl.addEventListener("paste", ev => {
        const t = (ev.clipboardData || window.clipboardData)?.getData("text") || "";
        if (/\D/.test(t.trim())) { ev.preventDefault(); searchEl.value = t.replace(/\D/g, ""); applyFilter(); }
      });
      document.getElementById("level-note").textContent = window.SAFE_LEVEL_NOTE ||
        "Shake level is sensor-relative: Minor < 0.90 · Moderate 0.90–2.50 · Strong 2.51–4.50 · Severe ≥ 4.51 m/s². Not a PHIVOLCS Intensity (PEIS) or magnitude.";

      /**
       * Renders one page of events with its pager.
       * @param {object[]} events Filtered events.
       */
      function renderTable(events) {
        const placeholder = document.getElementById("events-placeholder");
        const table = document.getElementById("events-table");
        const footer = document.getElementById("footer-count");

        if (!events.length) {
          table.style.display = "none";
          footer.style.display = "none";
          placeholder.style.display = "block";
          return;
        }

        const totalPages = Math.max(1, Math.ceil(events.length / EVT_PER_PAGE));
        if (evtPage > totalPages) evtPage = totalPages;
        const start = (evtPage - 1) * EVT_PER_PAGE;
        const slice = events.slice(start, start + EVT_PER_PAGE);

        placeholder.style.display = "none";
        table.style.display = "table";
        footer.style.display = "flex";

        document.getElementById("events-tbody").innerHTML = slice
          .map((e) => {
            const peak = absPeak(e);
            const [d, t] = splitTs(e.timestamp);
            return `<tr>
            <td class="mono">#${escH(e.id || e.event_num)}</td>
            <td class="ev-date mono">${escH(d)}</td>
            <td class="ev-time mono">${escH(t)}</td>
            <td class="mono">${(+peak || 0).toFixed(2)}</td>
            <td class="px sa-col mono">${Math.abs(e.peak_x || 0).toFixed(2)}</td>
            <td class="py sa-col mono">${Math.abs(e.peak_y || 0).toFixed(2)}</td>
            <td class="pz sa-col mono">${Math.abs(e.peak_z || 0).toFixed(2)}</td>
            <td class="mono">${e.duration_s != null ? (+e.duration_s).toFixed(1) + 's' : '—'}</td>
            <td>${levelBadge(peak)}</td>
          </tr>`;
          })
          .join("");

        document.getElementById("footer-count").innerHTML =
          `Showing ${start + 1}–${Math.min(start + EVT_PER_PAGE, events.length)} of ${events.length} &nbsp;|&nbsp;
          Page ${evtPage}/${totalPages} &nbsp;
          <button onclick="evtChangePage(-1, currentFiltered)" style="margin-left:8px;border:0.5px solid #E2E8F0;border-radius:4px;padding:3px 10px;font-size:11px;white-space:nowrap;cursor:pointer;background:#FFFFFF;" ${evtPage <= 1 ? "disabled" : ""}>← Prev</button>
          <button onclick="evtChangePage(1, currentFiltered)"  style="margin-left:4px;border:0.5px solid #E2E8F0;border-radius:4px;padding:3px 10px;font-size:11px;white-space:nowrap;cursor:pointer;background:#FFFFFF;" ${evtPage >= totalPages ? "disabled" : ""}>Next →</button>`;
      }

      let currentFiltered = [];
      /**
       * Moves to the previous / next page. Used by onclick handlers.
       * @param {number} dir -1 or 1.
       * @param {object[]} list
       */
      function evtChangePage(dir, list) {
        evtPage += dir;
        renderTable(list);
      }

      let lastFilterKey = "";
      /** Applies the search and date filters (page 1 only when the filter changed). */
      function applyFilter() {
        // Event # only: a whole positive number matched exactly against the number shown in the table.
        const raw = String(document.getElementById("search-input").value || "").trim();
        const q = /^\d+$/.test(raw) ? parseInt(raw, 10) : null;
        const from = document.getElementById("date-from").value;
        const to = document.getElementById("date-to").value;
        const filtered = allEvents.filter((e) => {
          const ts = e.timestamp || "";
          if (q !== null && evNo(e) !== q) return false;
          if (from && ts < from) return false;
          if (to && ts > to + " 99") return false;
          return true;
        });
        // only jump back to page 1 when the filter itself changed (not on the 10 s auto-refresh)
        const key = q + "|" + from + "|" + to;
        if (key !== lastFilterKey) { evtPage = 1; lastFilterKey = key; }
        currentFiltered = filtered;
        renderTable(filtered);
      }

      /** Downloads every event as CSV with the sensor-relative shake level. */
      function exportCSV() {
        if (!allEvents.length) {
          window.safeToast("No events to export.", false);
          return;
        }
        const rows = [
          [
            "Event #",
            "Timestamp",
            "Peak X",
            "Peak Y",
            "Peak Z",
            "Alarm on (s)",
            "Shake level (sensor-relative; not PHIVOLCS PEIS)",
          ],
        ];
        allEvents.forEach((e) => {
          const peak = absPeak(e);
          rows.push([
            e.id || e.event_num,
            e.timestamp,
            e.peak_x,
            e.peak_y,
            e.peak_z,
            e.duration_s,
            levelText(peak),
          ]);
        });
        const csv = rows.map((r) => r.join(",")).join("\n");
        const a = document.createElement("a");
        a.href = "data:text/csv;charset=utf-8," + encodeURIComponent(csv);
        a.download = `SAFE_events_${new Date().toISOString().split("T")[0]}.csv`;
        a.click();
      }

      /** Loads events and stats. @returns {Promise<void>} */
      async function load() {
        try {
          const [evts, stats] = await Promise.all([
            fetch(`${API}/events`).then((r) => r.json()),
            fetch(`${API}/events/stats`).then((r) => r.json()),
          ]);
          allEvents = evts;
          document.getElementById("stat-total").textContent =
            stats.total || "0";
          document.getElementById("stat-peak").textContent =
            stats.strongest_peak ? stats.strongest_peak + " m/s²" : "—";
          document.getElementById("stat-avg").textContent = stats.avg_duration
            ? stats.avg_duration + "s"
            : "—";
          applyFilter();
        } catch (e) {
          console.warn("API:", e.message);
        }
      }
      load();
      setInterval(load, 10000);
