/**
 * @file dashboard/js/pages/reports/reports-export.js
 * @description Report export: CSV of the selected period or a PDF (jsPDF) with stats, events table and settings snapshot.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → reports-charts → reports-export → reports-drills → reports-view → reports-init.
 */
      /** Builds the CSV or PDF for the selected period. Used by an onclick handler. @returns {Promise<void>} */
      async function generateReport() {
        const from = document.getElementById('rpt-from').value;
        const to   = document.getElementById('rpt-to').value;
        const filtered = allEvents.filter(e => e.timestamp >= from && e.timestamp <= to + ' 99');

        // ── CSV ───────────────────────────────────────────────────────────
        if (fmt === 'csv') {
          if (!filtered.length) { window.safeToast('No events in the selected date range.', false); return; }

          // Sort by timestamp ascending
          const sorted = [...filtered].sort((a, b) => a.timestamp.localeCompare(b.timestamp));

          const rows = [[
            'No.',
            'Timestamp',
            'Peak X (m/s²)',
            'Peak Y (m/s²)',
            'Peak Z (m/s²)',
            'Peak Combined (m/s²)',
            'Alarm on (s)',
            'Shake level (sensor-relative; not PHIVOLCS PEIS)',
          ]];

          sorted.forEach((e, i) => {
            const px = parseFloat(e.peak_x) || 0;
            const py = parseFloat(e.peak_y) || 0;
            const pz = parseFloat(e.peak_z) || 0;
            const combined = Math.max(Math.abs(px), Math.abs(py), Math.abs(pz));
            rows.push([
              i + 1,
              e.timestamp,
              px.toFixed(3),
              py.toFixed(3),
              pz.toFixed(3),
              combined.toFixed(3),
              e.duration_s != null ? parseFloat(e.duration_s).toFixed(1) : '',
              levelText(combined),
            ]);
          });

          const a = document.createElement('a');
          a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(rows.map(r => r.join(',')).join('\n'));
          a.download = `SAFE_report_${from}_to_${to}.csv`;
          a.click();
          return;
        }

        // ── PDF ───────────────────────────────────────────────────────────
        if (fmt === 'pdf') {
          const { jsPDF } = window.jspdf;
          const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
          const W = 210;
          const purple      = [38, 33, 92];
          const lightPurple = [238, 237, 254];
          const gray        = [107, 107, 102];

          const peak = filtered.length
            ? Math.max(...filtered.map(e => Math.max(Math.abs(e.peak_x || 0), Math.abs(e.peak_y || 0), Math.abs(e.peak_z || 0))))
            : 0;
          const timed  = filtered.filter(e => e.duration_s != null);   // events with a measured duration
          const avgDur = timed.length
            ? (timed.reduce((s, e) => s + (+e.duration_s), 0) / timed.length).toFixed(1)
            : '—';
          const cfgNow    = await fetch(`${API}/settings`).then(r => r.json()).catch(() => ({}));
          // Safety Officer reports name the building, not the device (node ID is Super Admin detail)
          const nodeLabel = (window.SAFE_IS_SA !== false) ? (cfgNow.node_id || '—') : 'Saint Benedict Hall';

          // Header bar
          doc.setFillColor(...purple);
          doc.rect(0, 0, W, 28, 'F');
          doc.setTextColor(255, 255, 255);
          doc.setFontSize(16); doc.setFont('helvetica', 'bold');
          doc.text('SAFE System', 14, 11);
          doc.setFontSize(9); doc.setFont('helvetica', 'normal');
          doc.text('Smart Earthquake Response System', 14, 17);
          doc.setFontSize(8);
          doc.text('Alarm Activity Report (single-sensor prototype)', 14, 23);
          doc.text(nodeLabel, W - 14, 15, { align: 'right' });
          doc.text(`Generated: ${new Date().toLocaleString()}`, W - 14, 21, { align: 'right' });

          // Period bar
          doc.setFillColor(...lightPurple);
          doc.rect(0, 28, W, 10, 'F');
          doc.setTextColor(...purple);
          doc.setFontSize(9); doc.setFont('helvetica', 'bold');
          doc.text('Report Period:', 14, 34.5);
          doc.setFont('helvetica', 'normal');
          doc.text(`${from}  to  ${to}`, 46, 34.5);

          // Stat boxes
          let y = 46;
          const stats = [
            { label: 'Alarm Events',        value: String(filtered.length) },
            { label: 'Highest Peak (sensor)', value: peak ? peak.toFixed(2) + ' m/s^2' : '—' },
            { label: 'Shake Level (sensor)', value: filtered.length ? levelText(peak) : '—' },
            { label: 'Avg Alarm-On Time',   value: filtered.length ? avgDur + ' s' : '—' },
          ];
          const boxW = (W - 28 - 12) / 4;
          stats.forEach((s, i) => {
            const x = 14 + i * (boxW + 4);
            doc.setFillColor(246, 245, 241);
            doc.roundedRect(x, y, boxW, 18, 2, 2, 'F');
            doc.setTextColor(...gray);
            doc.setFontSize(7); doc.setFont('helvetica', 'normal');
            doc.text(s.label, x + boxW / 2, y + 6, { align: 'center' });
            doc.setTextColor(...purple);
            doc.setFontSize(10); doc.setFont('helvetica', 'bold');
            doc.text(s.value, x + boxW / 2, y + 13, { align: 'center' });
          });
          y += 24;
          // Scope disclaimer — what these numbers are (and are not)
          doc.setTextColor(...gray);
          doc.setFontSize(7); doc.setFont('helvetica', 'italic');
          doc.text(doc.splitTextToSize(
            'Values are peak per-axis acceleration deviations (m/s^2) from one ADXL345 MEMS sensor at Saint Benedict Hall, ' +
            'relative to its calibrated baseline. Shake levels (' + window.SAFE_LEVEL_RANGE_TEXT.replace(/ · /g, ', ').replace(/–/g, '-').replace('≥', '>=').replace('m/s²', 'm/s^2') + ') are sensor-relative only and are ' +
            'NOT PHIVOLCS Earthquake Intensity (PEIS) or magnitude. "Alarm on" is how long the siren ran, not the earthquake duration. ' +
            'Log includes test triggers made during development.', W - 28), 14, y);
          y += 14;
          // Events table
          if (document.getElementById('chk-events').checked) {
            doc.setTextColor(...purple);
            doc.setFontSize(10); doc.setFont('helvetica', 'bold');
            doc.text('Alarm Events', 14, y);
            y += 4;
            if (!filtered.length) {
              doc.setFont('helvetica', 'italic');
              doc.setFontSize(9); doc.setTextColor(...gray);
              doc.text('No events recorded in this period.', 14, y + 6);
              y += 14;
            } else {
              doc.autoTable({
                startY: y,
                margin: { left: 14, right: 14 },
                head: [['Event #','Timestamp','Peak X (m/s^2)','Peak Y (m/s^2)','Peak Z (m/s^2)','Alarm on (s)','Level']],
                body: filtered.map(e => [
                  `#${e.id || e.event_num}`,
                  e.timestamp,
                  Math.abs(e.peak_x || 0).toFixed(2),
                  Math.abs(e.peak_y || 0).toFixed(2),
                  Math.abs(e.peak_z || 0).toFixed(2),
                  e.duration_s != null ? (+e.duration_s).toFixed(1) : '—',
                  levelText(Math.max(Math.abs(e.peak_x || 0), Math.abs(e.peak_y || 0), Math.abs(e.peak_z || 0))),
                ]),
                headStyles: { fillColor: purple, textColor: [255,255,255], fontSize: 8, fontStyle: 'bold' },
                bodyStyles: { fontSize: 8, textColor: [26,26,26] },
                alternateRowStyles: { fillColor: [246,245,241] },
                columnStyles: { 0: { cellWidth: 18 }, 1: { cellWidth: 44 } },
              });
              y = doc.lastAutoTable.finalY + 8;
            }
          }

          // Settings snapshot
          if (document.getElementById('chk-snap').checked) {
            try {
              const settings = await fetch(`${API}/settings`).then(r => r.json());
              doc.setTextColor(...purple);
              doc.setFontSize(10); doc.setFont('helvetica', 'bold');
              doc.text('System Settings Snapshot', 14, y);
              y += 4;
              doc.autoTable({
                startY: y,
                margin: { left: 14, right: 14 },
                head: [['Parameter', 'Value']],
                body: [
                  ['Alarm trigger threshold', settings.threshold ? settings.threshold + ' m/s^2 (per-axis deviation)' : '—'],
                  ['Sustained shaking required', settings.sustained_shake ? settings.sustained_shake + ' s' : '—'],
                  ['Siren hold after shaking', settings.alert_duration ? settings.alert_duration + ' s' : '5 s (firmware default)'],
                  ['Node ID',             settings.node_id || '—'],
                  ['Sensor',              'ADXL345, ±2 g, 100 Hz, 3.9 mg/LSB'],
                  ['MQTT Broker',         'HiveMQ Cloud · 8883 (MQTTS/TLS)'],
                ],
                headStyles: { fillColor: purple, textColor: [255,255,255], fontSize: 8, fontStyle: 'bold' },
                bodyStyles: { fontSize: 8, textColor: [26,26,26] },
                alternateRowStyles: { fillColor: [246,245,241] },
                columnStyles: { 0: { cellWidth: 60, fontStyle: 'bold' } },
              });
            } catch(e) { /* skip if unavailable */ }
          }

          // Footer
          const pageCount = doc.internal.getNumberOfPages();
          for (let i = 1; i <= pageCount; i++) {
            doc.setPage(i);
            doc.setFillColor(246, 245, 241);
            doc.rect(0, 285, W, 12, 'F');
            doc.setTextColor(...gray);
            doc.setFontSize(7); doc.setFont('helvetica', 'normal');
            doc.text('SAFE System — Confidential · For internal use only', 14, 291);
            doc.text(`Page ${i} of ${pageCount}`, W - 14, 291, { align: 'right' });
          }

          doc.save(`SAFE_report_${from}_to_${to}.pdf`);

          // Update preview (kept hidden: the toolbar status line in reports-view.js shows the result)
          document.getElementById('preview-sub').textContent =
            `${from} – ${to} · ${nodeLabel} · ${filtered.length} events · Peak ${peak.toFixed(2)} m/s²`;
          document.getElementById('preview-note').textContent = filtered.length
            ? `Highest sensor-relative level: ${levelText(peak)} (not PHIVOLCS PEIS).`
            : 'No events in this period.';

          // Add to previous reports table (only on layouts that still have it)
          const tbody = document.getElementById('prev-tbody');
          if (!tbody) return;
          const noRow = tbody.querySelector('td[colspan]');
          if (noRow) noRow.parentElement.remove();
          const tr = document.createElement('tr');
          tr.innerHTML = `<td>${new Date().toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})}</td>
            <td class="mono">${from.slice(5)} – ${to.slice(5)}</td><td class="mono">${filtered.length}</td>`;
          tbody.prepend(tr);
          return;
        }
      }
