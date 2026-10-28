/**
 * @file dashboard/js/pages/reports/reports-drills.js
 * @description Reports → Earthquake Drill History: table of every recorded drill (GET /api/drills) with
 * per-row and full CSV export. Drills live in drill_log, separate from sensor-detected alarm events.
 * Classic script (not an ES module). Loaded after js/shared/page-auth.js (API, token-attached fetch).
 * Privacy (RA 10173): the API returns aggregate headcount numbers only; nothing per person is shown.
 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const TZ = 'Asia/Manila';
  let drills = [];   // oldest first, each with its display number `no`

  let dFmt, tFmt;
  try {
    dFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
    tFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  } catch (e) { dFmt = tFmt = null; }
  /** @param {string|null} iso @returns {string} YYYY-MM-DD in PHT, or "—". */
  const fDate = iso => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? (dFmt ? dFmt.format(d) : iso.slice(0, 10)) : '—'; };
  /** @param {string|null} iso @returns {string} HH:MM:SS (24 h) in PHT, or "—". */
  const fTime = iso => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? (tFmt ? tFmt.format(d) : iso.slice(11, 19)) : '—'; };
  /** @param {*} s @returns {string} HTML-escaped text. */
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /**
   * @param {number|null} s Seconds.
   * @returns {string} "13.0 s", "4 min 05 s", "1 h 02 min"; "—" when unknown.
   */
  function fDur(s) {
    if (s == null || !isFinite(s)) return '—';
    if (s < 60) return (Math.round(s * 10) / 10).toFixed(1) + ' s';
    const m = Math.floor(s / 60), sec = Math.round(s % 60);
    if (m < 60) return `${m} min ${String(sec).padStart(2, '0')} s`;
    return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
  }
  /** @param {object} d @returns {number|null} Seconds from drill start to All-Clear. */
  const toClear = d => (d.allclear_at && d.started_at) ? Math.max(0, (Date.parse(d.allclear_at) - Date.parse(d.started_at)) / 1000) : null;
  /** @param {object} d @returns {boolean} Still running (live row with no end). */
  const running = d => !d.ended_at && !d.is_reconstructed;

  /** Renders the table from `drills` (newest first on screen). */
  function render() {
    const tbody = $('drills-tbody'), table = $('drills-table'), empty = $('drills-empty'), foot = $('drills-foot');
    $('drills-export').disabled = !drills.length;
    if (!drills.length) {
      table.hidden = true; foot.hidden = true; empty.hidden = false;
      empty.textContent = 'No drills recorded yet. Drills started from the dashboard or the node\'s green button appear here.';
      return;
    }
    empty.hidden = true; table.hidden = false;
    tbody.innerHTML = drills.slice().reverse().map(d => {
      const live = running(d);
      const short = !live && d.duration_s != null && d.duration_s < 2;
      const src = d.source === 'dashboard' ? 'Dashboard' : 'Node button';
      const by = d.initiated_by ? esc(d.initiated_by) : (d.source === 'dashboard' ? '—' : 'On-site (node)');
      const clear = toClear(d);
      const clearTxt = clear != null ? fDur(clear) : (live ? 'Drill running' : (d.is_reconstructed ? '—' : 'Not announced'));
      let head = '—';
      if (d.safe != null && d.registered_total != null) {
        head = `<span class="tnum">${d.safe} / ${d.registered_total}</span>` +
          (d.help ? `<span class="drill-help" title="Asked for help">${d.help} needed help</span>` : '');
      } else if (d.is_reconstructed) head = '<span style="color:var(--text-low)">Not recorded</span>';
      const title = d.responded != null ? ` title="${d.responded} responded · ${d.safe} safe · ${d.help} need help · ${d.registered_total} registered"` : '';
      return `<tr>
        <td class="tnum">#${d.no}</td>
        <td class="tnum">${fDate(d.started_at)}</td>
        <td class="tnum">${fTime(d.started_at)}</td>
        <td class="tnum">${live ? 'In progress' : fTime(d.ended_at)}</td>
        <td class="num">${live ? '—' : fDur(d.duration_s)}${short ? '<span class="drill-tag short" title="Shorter than 2 s: likely a button test">Under 2 s · likely test</span>' : ''}</td>
        <td>${src}${d.is_reconstructed ? '<span class="drill-tag recon">(Reconstructed from telemetry)</span>' : ''}</td>
        <td>${by}</td>
        <td class="num">${clearTxt}</td>
        <td class="num"${title}>${head}</td>
        <td><button type="button" class="drill-csv" data-no="${d.no}" aria-label="Download drill #${d.no} as CSV">CSV</button></td>
      </tr>`;
    }).join('');
    const rec = drills.filter(d => d.is_reconstructed).length;
    foot.hidden = false;
    foot.textContent = `${drills.length} drill${drills.length === 1 ? '' : 's'} recorded` +
      (rec ? ` · ${rec} reconstructed from sensor telemetry (before drill logging started; roll-call counts were not kept then)` : '') +
      ' · Safe / Total = occupants who checked in safe / registered occupants at the All-Clear.';
  }

  const HEAD = ['Drill #', 'Date (PHT)', 'Start (PHT)', 'End (PHT)', 'Duration (s)', 'Trigger source', 'Initiated by',
    'All-Clear (PHT)', 'Time to All-Clear (s)', 'Responded', 'Safe', 'Need help', 'Registered occupants',
    'Reconstructed from telemetry', 'Start (UTC)', 'End (UTC)', 'All-Clear (UTC)'];
  /** @param {object} d @returns {Array} One CSV row. */
  function csvRow(d) {
    const clear = toClear(d);
    const v = x => (x == null ? '' : x);
    return [d.no, fDate(d.started_at), fTime(d.started_at), running(d) ? 'in progress' : fTime(d.ended_at), v(d.duration_s),
      d.source, v(d.initiated_by), d.allclear_at ? `${fDate(d.allclear_at)} ${fTime(d.allclear_at)}` : '',
      clear != null ? Math.round(clear) : '', v(d.responded), v(d.safe), v(d.help), v(d.registered_total),
      d.is_reconstructed ? 'yes' : 'no', v(d.started_at), v(d.ended_at), v(d.allclear_at)];
  }
  /** @param {*} c @returns {string} CSV-safe cell (quotes, commas, newlines; leading = + - @ neutralised). */
  function cell(c) {
    let s = String(c == null ? '' : c);
    if (/^[=+\-@]/.test(s) && !/^-?\d/.test(s)) s = "'" + s;   // never let a spreadsheet run a formula
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  /**
   * Downloads rows as a UTF-8 CSV (with BOM so Excel keeps the PHT labels).
   * @param {object[]} list
   * @param {string} name File name.
   */
  function download(list, name) {
    const text = [HEAD, ...list.map(csvRow)].map(r => r.map(cell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const stamp = () => (dFmt ? dFmt.format(new Date()) : new Date().toISOString().slice(0, 10));

  $('drills-export').addEventListener('click', () => {
    if (drills.length) download(drills.slice().reverse(), `SAFE_drill_history_${stamp()}.csv`);
  });
  $('drills-tbody').addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('.drill-csv'); if (!b) return;
    const d = drills.find(x => String(x.no) === b.dataset.no);
    if (d) download([d], `SAFE_drill_${d.no}_${fDate(d.started_at)}.csv`);
  });

  let scrolled = false;
  /** Loads GET /api/drills (oldest first → numbered 1..n) and renders. @returns {Promise<void>} */
  async function load() {
    try {
      const r = await fetch(`${API}/drills`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const rows = await r.json();
      drills = (Array.isArray(rows) ? rows : [])
        .slice().sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)) || a.id - b.id)
        .map((d, i) => ({ ...d, no: i + 1 }));
      render();
    } catch (e) {
      console.warn('[reports] drills:', e.message);
      if (!drills.length) { $('drills-empty').hidden = false; $('drills-empty').textContent = 'Drill history is unavailable right now. Check the connection or sign in again.'; }
    }
    // Deep link from Events (reports.html#drills): scroll once the table has its final height.
    if (!scrolled && location.hash === '#drills') { scrolled = true; $('drills').scrollIntoView({ block: 'start' }); }
  }
  load();
  setInterval(load, 30000);
})();
