/* SAFE — one shared, sensor-relative shake-level scale for every dashboard page.
   Audit 3 (panel prep): replaces the old Roman-numeral "Intensity I–VII+ / PEIS / PHIVOLCS" labels.
   A single MEMS accelerometer in one building cannot measure PHIVOLCS Earthquake Intensity (PEIS)
   or magnitude, so the UI only reports how hard THIS sensor was shaken (peak per-axis deviation
   from its calibrated baseline, m/s²). Bands are fixed so screen, CSV and PDF always agree. */
(function () {
  var BUCKETS = [
    { key: 'low',      rn: 'L1', nm: 'Low',      cls: 'sev-minor',  color: '#3b9dff', max: 1.5 },
    { key: 'elevated', rn: 'L2', nm: 'Elevated', cls: 'sev-light',  color: '#f4c430', max: 4.0 },
    { key: 'high',     rn: 'L3', nm: 'High',     cls: 'sev-strong', color: '#ff5252', max: Infinity },
  ];
  window.SAFE_LEVEL_BUCKETS = BUCKETS;
  window.SAFE_LEVEL_NOTE = 'Sensor-relative shake level (one ADXL345 at Saint Benedict Hall): ' +
    'L1 < 1.5 · L2 1.5–4.0 · L3 ≥ 4.0 m/s² peak deviation. Not a PHIVOLCS Intensity (PEIS) or magnitude.';
  window.safeLevel = function (p) {
    if (p === null || p === undefined || p === '' || isNaN(p)) return null;
    p = Math.abs(+p);
    for (var i = 0; i < BUCKETS.length; i++) if (p < BUCKETS[i].max) return BUCKETS[i];
    return BUCKETS[BUCKETS.length - 1];
  };
  window.safeLevelText = function (p) {
    var l = window.safeLevel(p);
    return l ? (l.rn + ' ' + l.nm) : '—';
  };
})();
