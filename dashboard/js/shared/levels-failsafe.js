/**
 * @file dashboard/js/shared/levels-failsafe.js
 * @description Shake-level failsafe: installs the current 4-tier scale when an older cached safe-levels.js is loaded.
 * Loaded synchronously in <head> right after safe-levels.js on index.html, events.html and reports.html
 * (formerly an identical inline block in each of the three pages).
 */
      /* Shake-level failsafe (cache-mismatch guard). If a browser or CDN still holds an older
         safe-levels.js, replace it with the current scale so a label never reads "undefined" or an
         old name, and no table, legend or chart loop can stop on a TypeError. A current
         safe-levels.js (SAFE_LEVELS_VERSION 2) is left untouched. */
      (function () {
        var W = window;
        if (W.SAFE_LEVELS_VERSION >= 2) return;
        // Older copy detected: install the current 4-tier scale (same values as safe-levels.js; keep in sync).
        var CUTS = { moderate: 0.90, strong: 2.50, severe: 4.50 };
        var B = [
          { key: 'minor',    nm: 'Minor Shake',    short: 'Minor',    cls: 'shk-minor',    color: '#475569' },
          { key: 'moderate', nm: 'Moderate Shake', short: 'Moderate', cls: 'shk-moderate', color: '#B45309' },
          { key: 'strong',   nm: 'Strong Shake',   short: 'Strong',   cls: 'shk-strong',   color: '#C2410C' },
          { key: 'severe',   nm: 'Severe Shake',   short: 'Severe',   cls: 'shk-severe',   color: '#B91C1C' }
        ];
        B.forEach(function (b) { b.name = b.label = b.nm; b.rn = b.code = ''; });
        W.SAFE_LEVEL_CUTS = CUTS; W.SAFE_LEVEL_BUCKETS = B;
        W.safeLevel = function (p) {
          p = Math.abs(+p); if (!isFinite(p)) p = 0;
          return p < CUTS.moderate ? B[0] : p <= CUTS.strong ? B[1] : p <= CUTS.severe ? B[2] : B[3];
        };
        W.safeLevelText = function (p) { return W.safeLevel(p).nm; };
        W.safeLevelShort = function (p) { return W.safeLevel(p).short; };
        W.safeLevelBadge = function (p) { var l = W.safeLevel(p); return '<span class="intensity ' + l.cls + '">' + l.nm + '</span>'; };
        W.SAFE_LEVEL_RANGE_TEXT = 'Minor < 0.90 · Moderate 0.90–2.50 · Strong 2.51–4.50 · Severe ≥ 4.51 m/s²';
        W.SAFE_LEVEL_NOTE = 'Shake level is sensor-relative (peak deviation of one ADXL345 at Saint Benedict Hall from its calibrated baseline): ' +
          W.SAFE_LEVEL_RANGE_TEXT + '. Not a PHIVOLCS Intensity (PEIS) or magnitude.';
        W.SAFE_LEVELS_VERSION = 2;
      })();
