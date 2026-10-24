/* SAFE — one shared, sensor-relative shake-level scale for every dashboard page.
   Plain-language labels for Safety Officers (2026-10-21): "Minor / Moderate / Strong / Severe Shake".
   No L1–L4 codes or Roman numerals. The UI only names PHIVOLCS/PEIS to say this is NOT that scale.
   A single MEMS accelerometer in one building cannot measure PHIVOLCS Earthquake Intensity (PEIS)
   or magnitude, so the scale only reports how hard THIS sensor was shaken: the peak per-axis
   deviation from its calibrated baseline, in m/s². Screen, CSV and PDF all read from this file.

   Bands (peak p, m/s²) — edit CUTS only, every page follows:
     Minor     p <  0.90          sub-threshold building motion
     Moderate  0.90 ≤ p ≤ 2.50    starts at the official alarm trigger threshold
     Strong    2.50 < p ≤ 4.50
     Severe    p >  4.50
   0.90 m/s² (sustained 5 s) is the calibrated trigger threshold from the team's three controlled trials on
   the DOST-PHIVOLCS earthquake simulator (13 Oct 2026); thesis Section 1.2.2 and Table 4. It is also the server
   default (server/api.js THRESHOLD_DEFAULT). Keep the PWA copy in safe-alert/js/core/ui.js identical.
   Raw peaks and durations are never changed; this is presentation only. */
(function () {
  var CUTS = { moderate: 0.90, strong: 2.50, severe: 4.50 };

  // key · label (badge, CSV, PDF) · short (chart legends) · cls (badge style in css/components.css) · color (charts / numbers)
  var BUCKETS = [
    { key: 'minor',    nm: 'Minor Shake',    short: 'Minor',    cls: 'shk-minor',    color: '#475569' },
    { key: 'moderate', nm: 'Moderate Shake', short: 'Moderate', cls: 'shk-moderate', color: '#B45309' },
    { key: 'strong',   nm: 'Strong Shake',   short: 'Strong',   cls: 'shk-strong',   color: '#C2410C' },
    { key: 'severe',   nm: 'Severe Shake',   short: 'Severe',   cls: 'shk-severe',   color: '#B91C1C' },
  ];
  // Compatibility aliases: any template or chart reading .nm, .name, .label, .short or .code gets a real
  // string, never undefined. .rn / .code stay empty on purpose (no L1–L4 codes in the UI).
  BUCKETS.forEach(function (b) { b.name = b.nm; b.label = b.nm; b.rn = ''; b.code = ''; });
  window.SAFE_LEVELS_VERSION = 2;   // pages check this to detect a stale cached copy of this file

  function fmt(n) { return n.toFixed(2); }
  window.SAFE_LEVEL_CUTS = CUTS;
  window.SAFE_LEVEL_BUCKETS = BUCKETS;
  // Shown at 2-decimal precision (the same precision as every peak on screen): 0.90–2.50 · 2.51–4.50 · ≥ 4.51
  window.SAFE_LEVEL_RANGE_TEXT =
    'Minor < ' + fmt(CUTS.moderate) + ' · Moderate ' + fmt(CUTS.moderate) + '–' + fmt(CUTS.strong) +
    ' · Strong ' + fmt(CUTS.strong + 0.01) + '–' + fmt(CUTS.severe) + ' · Severe ≥ ' + fmt(CUTS.severe + 0.01) + ' m/s²';
  window.SAFE_LEVEL_NOTE = 'Shake level is sensor-relative (peak deviation of one ADXL345 at Saint Benedict Hall from its calibrated baseline): ' +
    window.SAFE_LEVEL_RANGE_TEXT + '. Not a PHIVOLCS Intensity (PEIS) or magnitude.';

  // Missing or invalid peaks are treated as 0 (Minor Shake), the same way the pages compute a peak
  // (Math.abs(+axis || 0)), so a bad row can never break a table, legend or export.
  window.safeLevel = function (p) {
    p = Math.abs(+p);
    if (!isFinite(p)) p = 0;
    if (p < CUTS.moderate) return BUCKETS[0];
    if (p <= CUTS.strong)  return BUCKETS[1];
    if (p <= CUTS.severe)  return BUCKETS[2];
    return BUCKETS[3];
  };
  // Plain label for CSV / PDF / text: "Moderate Shake" (never a code)
  window.safeLevelText = function (p) {
    var l = window.safeLevel(p);
    return (l && l.nm) || 'Minor Shake';
  };
  window.safeLevelShort = function (p) {
    var l = window.safeLevel(p);
    return (l && l.short) || 'Minor';
  };
  // Badge markup for tables and KPI footers
  window.safeLevelBadge = function (p) {
    var l = window.safeLevel(p);
    return '<span class="intensity ' + ((l && l.cls) || 'shk-minor') + '">' + ((l && l.nm) || 'Minor Shake') + '</span>';
  };
})();
