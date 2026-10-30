/**
 * @file dashboard/js/pages/reports/reports-drills.js
 * @description Earthquake drill history data for Reports (GET /api/drills, drill_log): loading, PHT formatting,
 * row markup, and the drill CSV / PDF exports. Table paging and the Report-type toggle live in reports-view.js.
 * Classic script (not an ES module). Loaded after js/shared/page-auth.js (API, token-attached fetch).
 * Privacy (RA 10173): the API returns aggregate headcount numbers only; nothing per person is shown or exported.
 */
window.ReportDrills = (function () {
  'use strict';
  const TZ = 'Asia/Manila';
  let drills = [];        // oldest first, each with its display number `no`
  let loaded = false, failed = false;
  let onChange = null;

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
  /** @param {object} d @returns {{key: string, text: string}} Status shown in the table and exports. */
  function status(d) {
    if (running(d)) return { key: 'open', text: 'In progress', short: 'In progress' };
    if (d.is_reconstructed) return { key: 'recon', text: 'Reconstructed from telemetry', short: 'Reconstructed', sub: 'from telemetry' };
    if (d.allclear_at) return { key: 'done', text: 'All-Clear announced', short: 'All-Clear' };
    return { key: 'none', text: 'Ended · no All-Clear', short: 'No All-Clear' };
  }
  const sourceText = d => (d.source === 'dashboard' ? 'Dashboard' : 'Node button');
  const byText = d => d.initiated_by || (d.source === 'dashboard' ? '—' : 'On-site (node)');
  const headText = d => (d.safe != null && d.registered_total != null) ? `${d.safe} / ${d.registered_total}` : (d.is_reconstructed ? 'Not recorded' : '—');

  /**
   * One table row (Drill # | Date | Start Time | Duration | Source | Initiated By | Time to All-Clear | Headcount | Status).
   * @param {object} d
   * @returns {string}
   */
  function rowHtml(d) {
    const live = running(d);
    const short = !live && d.duration_s != null && d.duration_s < 2;
    const clear = toClear(d);
    const st = status(d);
    let head = esc(headText(d));
    if (d.safe != null && d.registered_total != null) {
      head = `<span class="mono">${d.safe} / ${d.registered_total}</span>` + (d.help ? `<span class="drill-help">${d.help} needed help</span>` : '');
    } else if (d.is_reconstructed) head = '<span style="color:var(--text-low)">Not recorded</span>';
    const title = d.responded != null ? ` title="${d.responded} responded · ${d.safe} safe · ${d.help} need help · ${d.registered_total} registered occupants"` : '';
    return `<tr>
      <td class="mono">#${d.no}</td>
      <td class="mono">${fDate(d.started_at)}</td>
      <td class="mono">${fTime(d.started_at)}</td>
      <td class="num mono">${live ? '—' : fDur(d.duration_s)}${short ? '<span class="drill-tag short" title="Shorter than 2 s: likely a button test">under 2 s · likely test</span>' : ''}</td>
      <td>${sourceText(d)}</td>
      <td>${esc(byText(d))}</td>
      <td class="num mono">${clear != null ? fDur(clear) : (live ? 'Running' : '—')}</td>
      <td class="num mono"${title}>${head}</td>
      <td><span class="st st-${st.key}" title="${st.text}">${st.short}</span>${st.sub ? `<span class="drill-tag">${st.sub}</span>` : ''}</td>
    </tr>`;
  }

  /**
   * Drills whose start (PHT date) falls in [from, to], newest first.
   * @param {string} from YYYY-MM-DD
   * @param {string} to   YYYY-MM-DD
   * @returns {object[]}
   */
  function inRange(from, to) {
    return drills.filter(d => { const day = fDate(d.started_at); return (!from || day >= from) && (!to || day <= to); }).reverse();
  }

  // ── CSV ──
  const HEAD = ['Drill #', 'Date (PHT)', 'Start (PHT)', 'End (PHT)', 'Duration (s)', 'Source', 'Initiated by',
    'All-Clear (PHT)', 'Time to All-Clear (s)', 'Responded', 'Safe', 'Need help', 'Registered occupants', 'Status',
    'Reconstructed from telemetry', 'Start (UTC)', 'End (UTC)', 'All-Clear (UTC)'];
  /** @param {object} d @returns {Array} */
  function csvRow(d) {
    const clear = toClear(d), v = x => (x == null ? '' : x);
    return [d.no, fDate(d.started_at), fTime(d.started_at), running(d) ? 'in progress' : fTime(d.ended_at), v(d.duration_s),
      d.source, v(d.initiated_by), d.allclear_at ? `${fDate(d.allclear_at)} ${fTime(d.allclear_at)}` : '',
      clear != null ? Math.round(clear) : '', v(d.responded), v(d.safe), v(d.help), v(d.registered_total), status(d).text,
      d.is_reconstructed ? 'yes' : 'no', v(d.started_at), v(d.ended_at), v(d.allclear_at)];
  }
  /** @param {*} c @returns {string} CSV-safe cell; a leading = + - @ is neutralised so no spreadsheet runs it. */
  function cell(c) {
    let s = String(c == null ? '' : c);
    if (/^[=+\-@]/.test(s) && !/^-?\d/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  /**
   * Downloads drills as a UTF-8 CSV (BOM so Excel keeps the PHT labels).
   * @param {object[]} list
   * @param {string} name
   */
  function csv(list, name) {
    const text = [HEAD, ...list.map(csvRow)].map(r => r.map(cell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ── PDF (same look as the seismic report in reports-export.js) ──
  /**
   * @param {object[]} list Newest first.
   * @param {string} from
   * @param {string} to
   */
  function pdf(list, from, to) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const W = 210, purple = [38, 33, 92], lightPurple = [238, 237, 254], gray = [107, 107, 102];
    doc.setFillColor(...purple); doc.rect(0, 0, W, 28, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(16); doc.setFont('helvetica', 'bold'); doc.text('SAFE System', 14, 11);
    doc.setFontSize(9); doc.setFont('helvetica', 'normal'); doc.text('Smart Earthquake Response System', 14, 17);
    doc.setFontSize(8); doc.text('Earthquake Drill History Report', 14, 23);
    doc.text('Saint Benedict Hall', W - 14, 15, { align: 'right' });
    doc.text(`Generated: ${new Date().toLocaleString()}`, W - 14, 21, { align: 'right' });
    doc.setFillColor(...lightPurple); doc.rect(0, 28, W, 10, 'F');
    doc.setTextColor(...purple); doc.setFontSize(9); doc.setFont('helvetica', 'bold'); doc.text('Report Period:', 14, 34.5);
    doc.setFont('helvetica', 'normal'); doc.text(`${from}  to  ${to}  (times in PHT)`, 46, 34.5);

    const ended = list.filter(d => d.duration_s != null);
    const cleared = list.map(toClear).filter(x => x != null);
    const counted = list.filter(d => d.safe != null && d.registered_total);
    const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
    const stats = [
      { label: 'Drills', value: String(list.length) },
      { label: 'Avg Duration', value: fDur(avg(ended.map(d => +d.duration_s))) },
      { label: 'Avg Time to All-Clear', value: fDur(avg(cleared)) },
      { label: 'Avg Checked In Safe', value: counted.length ? Math.round(avg(counted.map(d => d.safe / d.registered_total * 100))) + '%' : '—' },
    ];
    let y = 46;
    const boxW = (W - 28 - 12) / 4;
    stats.forEach((s, i) => {
      const x = 14 + i * (boxW + 4);
      doc.setFillColor(246, 245, 241); doc.roundedRect(x, y, boxW, 18, 2, 2, 'F');
      doc.setTextColor(...gray); doc.setFontSize(7); doc.setFont('helvetica', 'normal'); doc.text(s.label, x + boxW / 2, y + 6, { align: 'center' });
      doc.setTextColor(...purple); doc.setFontSize(10); doc.setFont('helvetica', 'bold'); doc.text(s.value, x + boxW / 2, y + 13, { align: 'center' });
    });
    y += 24;
    doc.setTextColor(...gray); doc.setFontSize(7); doc.setFont('helvetica', 'italic');
    doc.text(doc.splitTextToSize(
      'Drills are recorded separately from sensor-detected alarm events. Headcount = occupants who checked in safe / registered ' +
      'occupants at the All-Clear (aggregate counts only, RA 10173). Rows marked "Reconstructed from telemetry" were rebuilt from ' +
      'sensor readings logged before drill recording started; their roll-call counts were not kept.', W - 28), 14, y);
    y += 12;
    if (!list.length) {
      doc.setFontSize(9); doc.text('No drills recorded in this period.', 14, y + 6);
    } else {
      doc.autoTable({
        startY: y, margin: { left: 14, right: 14 },
        head: [['Drill #', 'Date', 'Start', 'Duration', 'Source', 'Initiated by', 'To All-Clear', 'Headcount', 'Status']],
        body: list.map(d => [`#${d.no}`, fDate(d.started_at), fTime(d.started_at), running(d) ? '—' : fDur(d.duration_s),
          sourceText(d), byText(d), toClear(d) != null ? fDur(toClear(d)) : '—',
          headText(d) + (d.help ? ` (${d.help} help)` : ''), status(d).text]),
        headStyles: { fillColor: purple, textColor: [255, 255, 255], fontSize: 7.5, fontStyle: 'bold' },
        bodyStyles: { fontSize: 7.5, textColor: [26, 26, 26] },
        alternateRowStyles: { fillColor: [246, 245, 241] },
      });
    }
    const pages = doc.internal.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i);
      doc.setFillColor(246, 245, 241); doc.rect(0, 285, W, 12, 'F');
      doc.setTextColor(...gray); doc.setFontSize(7); doc.setFont('helvetica', 'normal');
      doc.text('SAFE System — Confidential · For internal use only', 14, 291);
      doc.text(`Page ${i} of ${pages}`, W - 14, 291, { align: 'right' });
    }
    doc.save(`SAFE_drills_${from}_to_${to}.pdf`);
  }

  /** Loads GET /api/drills (oldest first → numbered 1..n), then notifies the view. @returns {Promise<void>} */
  async function load() {
    try {
      const r = await fetch(`${API}/drills`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const rows = await r.json();
      drills = (Array.isArray(rows) ? rows : [])
        .slice().sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)) || a.id - b.id)
        .map((d, i) => ({ ...d, no: i + 1 }));
      loaded = true; failed = false;
    } catch (e) { console.warn('[reports] drills:', e.message); failed = !loaded; }
    if (onChange) onChange();
  }

  return {
    load, inRange, rowHtml, csv, pdf, fDate,
    /** @param {function(): void} fn Called after every load. */
    onChange(fn) { onChange = fn; },
    state: () => ({ loaded, failed, total: drills.length, reconstructed: drills.filter(d => d.is_reconstructed).length }),
  };
})();
