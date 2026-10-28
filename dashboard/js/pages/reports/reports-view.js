/**
 * @file dashboard/js/pages/reports/reports-view.js
 * @description Reports page view: Report type toggle (Seismic telemetry | Evacuation drills), date-range filter,
 * alarm summary KPIs + shake-level donut, and the two client-side paginated tables (10 rows per page each).
 * Exports route to the existing pipelines: seismic → generateReport() (reports-export.js, unchanged CSV / PDF);
 * drills → ReportDrills.csv / ReportDrills.pdf.
 * Classic script (not an ES module). Load order: page-auth → reports-charts → reports-export → reports-drills →
 * reports-view → reports-init. Uses globals allEvents, fmt, generateReport, renderLevelDonut, levelText.
 */
window.ReportsView = (function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const rowsPerPage = 10;                                  // capped at 10 rows per page (both tables)
  const currentPage = { seismic: 1, drills: 1 };           // independent pagination per table
  let type = location.hash === '#drills' ? 'drills' : 'seismic';
  let events = [];                                         // every alarm event (GET /api/events)

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const peakOf = e => Math.max(Math.abs(+e.peak_x || 0), Math.abs(+e.peak_y || 0), Math.abs(+e.peak_z || 0));
  /** @param {*} ts Stored local timestamp. @returns {[string, string]} [YYYY-MM-DD, HH:MM:SS] (same split as events.html). */
  function splitTs(ts) {
    const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/.exec(String(ts || ''));
    if (!m) return [String(ts || '—'), '—'];
    return [m[1], m[2].length === 5 ? m[2] + ':00' : m[2]];
  }
  const badge = p => { try { return window.safeLevelBadge(p); } catch (e) { return esc(levelText(p)); } };

  /** @returns {{from: string, to: string}} Selected range (swapped if entered backwards). */
  function range() {
    let from = $('rpt-from').value, to = $('rpt-to').value;
    if (from && to && from > to) { [from, to] = [to, from]; }
    return { from, to };
  }
  /** @returns {object[]} Alarm events in range, newest first (same date rule as generateReport). */
  function seismicRows() {
    const { from, to } = range();
    return events
      .filter(e => (!from || (e.timestamp || '') >= from) && (!to || (e.timestamp || '') <= to + ' 99'))
      .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)) || (b.id || 0) - (a.id || 0));
  }

  /**
   * Standard pager bar: "Showing 1–10 of 85 records | Page 1 of 9" + ← Prev / Next →.
   * @param {HTMLElement} el
   * @param {"seismic"|"drills"} key
   * @param {number} total
   */
  function renderPager(el, key, total) {
    if (!total) { el.hidden = true; el.innerHTML = ''; return; }
    const pages = Math.max(1, Math.ceil(total / rowsPerPage));
    if (currentPage[key] > pages) currentPage[key] = pages;
    const p = currentPage[key], a = (p - 1) * rowsPerPage + 1, b = Math.min(p * rowsPerPage, total);
    el.hidden = false;
    el.innerHTML = `<span class="pager-info">Showing ${a}–${b} of ${total} record${total === 1 ? '' : 's'} | Page ${p} of ${pages}</span>
      <div class="pager-btns">
        <button type="button" class="btn btn-secondary hc-btn" data-go="-1" ${p <= 1 ? 'disabled' : ''} aria-label="Previous page">← Prev</button>
        <button type="button" class="btn btn-secondary hc-btn" data-go="1" ${p >= pages ? 'disabled' : ''} aria-label="Next page">Next →</button>
      </div>`;
  }
  /**
   * @param {"seismic"|"drills"} key
   * @param {number} dir -1 or 1
   */
  function go(key, dir) { currentPage[key] += dir; key === 'seismic' ? renderSeismic() : renderDrills(); }
  $('seis-pager').addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b && !b.disabled) go('seismic', +b.dataset.go); });
  $('drills-pager').addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b && !b.disabled) go('drills', +b.dataset.go); });

  /** Seismic table: one page of alarm events. */
  function renderSeismic() {
    const filteredData = seismicRows();
    const pages = Math.max(1, Math.ceil(filteredData.length / rowsPerPage));
    if (currentPage.seismic > pages) currentPage.seismic = pages;
    const pageData = filteredData.slice((currentPage.seismic - 1) * rowsPerPage, currentPage.seismic * rowsPerPage);
    $('seis-tbody').innerHTML = pageData.length ? pageData.map(e => {
      const [d, t] = splitTs(e.timestamp), pk = peakOf(e);
      return `<tr>
        <td class="mono">#${esc(e.id || e.event_num)}</td>
        <td class="mono">${esc(d)}</td>
        <td class="mono">${esc(t)}</td>
        <td class="num mono">${pk.toFixed(2)}</td>
        <td class="num mono sa-col">${Math.abs(+e.peak_x || 0).toFixed(2)}</td>
        <td class="num mono sa-col">${Math.abs(+e.peak_y || 0).toFixed(2)}</td>
        <td class="num mono sa-col">${Math.abs(+e.peak_z || 0).toFixed(2)}</td>
        <td class="num mono">${e.duration_s != null ? (+e.duration_s).toFixed(1) + ' s' : '—'}</td>
        <td>${badge(pk)}</td>
      </tr>`;
    }).join('') : `<tr><td colspan="9" class="rp-empty">${events.length ? 'No alarm events in this period.' : 'No alarm events recorded yet.'}</td></tr>`;
    renderPager($('seis-pager'), 'seismic', filteredData.length);
  }

  /** Drill table: one page of drills in range. */
  function renderDrills() {
    const st = ReportDrills.state(), { from, to } = range();
    const filteredData = ReportDrills.inRange(from, to);
    const pages = Math.max(1, Math.ceil(filteredData.length / rowsPerPage));
    if (currentPage.drills > pages) currentPage.drills = pages;
    const pageData = filteredData.slice((currentPage.drills - 1) * rowsPerPage, currentPage.drills * rowsPerPage);
    $('drills-tbody').innerHTML = pageData.length ? pageData.map(ReportDrills.rowHtml).join('')
      : `<tr><td colspan="9" class="rp-empty">${!st.loaded ? (st.failed ? 'Drill history is unavailable right now. Check the connection or sign in again.' : 'Loading drill history…')
          : st.total ? 'No drills in this period.' : 'No drills recorded yet. Drills started from the dashboard or the node\'s green button appear here.'}</td></tr>`;
    renderPager($('drills-pager'), 'drills', filteredData.length);
    const foot = $('drills-foot');
    foot.hidden = !st.reconstructed;
    foot.textContent = st.reconstructed ? `${st.reconstructed} of ${st.total} drills were reconstructed from sensor telemetry (recorded before drill logging started; roll-call counts were not kept then). Headcount = checked in safe / registered occupants at the All-Clear.` : '';
  }

  /** Alarm summary: KPIs and the shake-level donut for the selected period. */
  function renderSummary() {
    const rows = seismicRows(), { from, to } = range();
    let lbl = '—';
    try {
      const f = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      const dt = s => new Date(s + 'T00:00:00');
      lbl = from && to ? `${f.format(dt(from))} – ${f.format(dt(to))}` : 'All time';
    } catch (e) { lbl = `${from} – ${to}`; }
    $('rp-range-label').textContent = lbl;
    $('kpi-total').textContent = rows.length;
    const timed = rows.filter(e => e.duration_s != null);
    $('kpi-avg').innerHTML = timed.length ? `${(timed.reduce((s, e) => s + (+e.duration_s), 0) / timed.length).toFixed(1)}<small>s</small>` : '—';
    if (rows.length) {
      const top = rows.reduce((m, e) => (peakOf(e) > peakOf(m) ? e : m), rows[0]);
      $('kpi-peak').innerHTML = `${peakOf(top).toFixed(2)}<small>m/s²</small>`;
      $('kpi-peak-s').textContent = `${levelText(peakOf(top))} · event #${top.id || top.event_num}`;
    } else { $('kpi-peak').textContent = '—'; $('kpi-peak-s').textContent = 'Highest single-axis deviation'; }
    try { renderLevelDonut(rows); } catch (e) { console.warn('[reports] level chart:', e.message); }
  }

  /** Applies the Report type to the toggle, panels, headings and PDF options. */
  function applyType() {
    ['seismic', 'drills'].forEach(t => {
      $('tab-' + t).setAttribute('aria-selected', t === type ? 'true' : 'false');
      $('tab-' + t).tabIndex = t === type ? 0 : -1;
      $('panel-' + t).hidden = t !== type;
    });
    $('rp-data-title').textContent = type === 'seismic' ? 'Seismic telemetry · alarm events' : 'Evacuation drills · drill history';
    $('rp-data-sub').textContent = type === 'seismic'
      ? 'Sustained shaking above the trigger threshold, newest first. Includes sensor shake tests.'
      : 'Every recorded drill (dashboard or the node\'s green button), newest first. Times in PHT.';
    // PDF section options apply to the seismic report only
    document.querySelectorAll('#rp-opts .rp-lbl, #rp-opts .check-row').forEach(el => { el.style.display = type === 'seismic' ? '' : 'none'; });
  }
  /** @param {"seismic"|"drills"} t */
  function setType(t) {
    if (t === type) return;
    type = t; applyType(); status('');
    try { history.replaceState(null, '', t === 'drills' ? '#drills' : location.pathname + location.search); } catch (e) {}
  }
  document.querySelectorAll('.seg [data-type]').forEach(b => {
    b.addEventListener('click', () => setType(b.dataset.type));
    b.addEventListener('keydown', e => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); const n = type === 'seismic' ? 'drills' : 'seismic'; setType(n); $('tab-' + n).focus(); }
    });
  });

  /** Date range changed: back to page 1 on both tables. */
  function onRange() { currentPage.seismic = 1; currentPage.drills = 1; renderSeismic(); renderDrills(); renderSummary(); status(''); }
  $('rpt-from').addEventListener('change', onRange);
  $('rpt-to').addEventListener('change', onRange);

  /** @param {string} html Status line next to the PDF options. */
  function status(html) { $('rp-status').innerHTML = html; }

  /** @param {"csv"|"pdf"} kind Runs the export for the active Report type. @returns {Promise<void>} */
  async function exportAs(kind) {
    const { from, to } = range();
    const btn = $(kind === 'csv' ? 'btn-csv' : 'btn-pdf');
    btn.disabled = true;
    try {
      if (type === 'seismic') {
        const n = seismicRows().length;
        fmt = kind;                                // existing pipeline (reports-export.js), unchanged
        await generateReport();
        if (n) status(`<b>${kind.toUpperCase()}</b> · seismic telemetry · ${n} event${n === 1 ? '' : 's'} · ${from} to ${to}`);
      } else {
        const list = ReportDrills.inRange(from, to);
        if (!list.length) { status('No drills in this period to export.'); return; }
        if (kind === 'csv') ReportDrills.csv(list, `SAFE_drill_history_${from}_to_${to}.csv`);
        else ReportDrills.pdf(list, from, to);
        status(`<b>${kind.toUpperCase()}</b> · evacuation drills · ${list.length} drill${list.length === 1 ? '' : 's'} · ${from} to ${to}`);
      }
    } catch (e) { status('Export failed: ' + esc(e.message)); }
    finally { btn.disabled = false; }
  }
  $('btn-csv').addEventListener('click', () => exportAs('csv'));
  $('btn-pdf').addEventListener('click', () => exportAs('pdf'));

  ReportDrills.onChange(renderDrills);
  applyType();
  renderDrills();

  return {
    /** @param {object[]} list Every alarm event (GET /api/events). */
    setEvents(list) { events = Array.isArray(list) ? list : []; renderSeismic(); renderSummary(); },
    /** Scrolls to the data card when opened as reports.html#drills. */
    focusDeepLink() { if (location.hash === '#drills') $('drills').scrollIntoView({ block: 'start' }); },
  };
})();
