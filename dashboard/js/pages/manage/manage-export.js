/**
 * @file dashboard/js/pages/manage/manage-export.js
 * @description Manage: CSV export of the occupant registry (filtered view) and the responses list.
 * Classic script (not an ES module): top-level functions stay global because inline onclick handlers call them.
 * Load order: js/shared/page-auth.js → manage-common → manage-building → manage-floorplans → manage-occupants →
 * manage-passcodes → manage-unaccounted → manage-headcount → manage-export → manage-add-occupant → manage-tabs → manage-init.
 */
// ── CSV export (client-side, for reports/defense) ──
/**
 * One CSV cell; values starting with = + - @ are prefixed so spreadsheets never run them as formulas.
 * @param {*} v
 * @returns {string}
 */
function csvCell(v){ v=(v==null?'':String(v));
  if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;            // a name like "=HYPERLINK(...)" must not run in Excel
  return /[",\n\r]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v; }
/** @returns {string} YYYY-MM-DD_HHMM for file names. */
function csvStamp(){ const d=new Date(),p=n=>String(n).padStart(2,'0'); return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`; }
/**
 * Downloads rows as a UTF-8 CSV file.
 * @param {string} filename
 * @param {Array<Array<*>>} rows
 */
function downloadCSV(filename, rows){
  const csv = rows.map(r=>r.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob(['\uFEFF'+csv], {type:'text/csv;charset=utf-8;'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href=url; a.download=filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url), 1000);
}
// Exports what the table shows: the filtered rows when a search / filter is on, otherwise everyone
/** Exports the occupants shown (filtered view when filters are on). */
function exportOccupantsCSV(){
  const all = allOccupants||[];
  const list = occFiltered ? occView : all;
  if(!all.length){ showToast('No occupants to export', false); return; }
  if(!list.length){ showToast('No occupants match the current filters', false); return; }
  const rows = [['#','ID','Full Name','Role','Department','Floor','Contact Number','Building']];
  list.forEach((o,i)=> rows.push([i+1, o.student_id||o.id||'', o.name||'', o.role||'', o.department||'', o.floor||'', o.contact_number||o.contact||'', o.building||'']));
  downloadCSV(`occupants_${occFiltered ? 'filtered_' : ''}${csvStamp()}.csv`, rows);
  showToast(occFiltered ? `✓ Exported ${list.length} of ${all.length} occupants (filtered view)` : `✓ Exported ${list.length} occupants`);
}
/** Exports the responses list. */
function exportHeadcountCSV(){
  const list = respondedList||[];
  if(!list.length){ showToast('No headcount to export', false); return; }
  const rows = [['ID','Full Name','Status','Role','Department','Floor','Contact Number','Timestamp']];
  list.forEach(p=> rows.push([p.student_id||'', p.name||'', p.status==='help'?'NEEDS HELP':'SAFE', p.role||'', p.department||'', p.floor||'', p.contact_number||'', p.timestamp||'']));
  downloadCSV(`headcount_${csvStamp()}.csv`, rows);
  showToast(`✓ Exported ${list.length} records`);
}
