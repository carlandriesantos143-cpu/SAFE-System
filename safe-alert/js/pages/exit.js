/**
 * @file safe-alert/js/pages/exit.js
 * @description Evacuation exit map: per-floor plans (admin upload or the bundled official SVG, available offline) with full-screen view.
 * Loaded by exit.html after the shared runtime (js/core/*.js). Classic script: functions used by
 * inline onclick handlers in the page stay global.
 * FLOORPLAN_VER must match FLOORPLAN_VER in firebase-messaging-sw.js.
 */
Nav.requireProfile();

const FLOOR_LABELS = {
  ground: 'Ground Floor',
  '2nd':  '2nd Floor',
  '3rd':  '3rd Floor',
  '4th':  '4th Floor',
  '5th':  '5th Floor',
};

// Official evacuation plans (blueprint-traced white SVGs, bundled + precached by the service worker).
// FLOORPLAN_VER is a cache-buster: bump it with every redesign of the SVGs so Cloudflare and the
// browser (which may keep a .svg for 24 h) fetch the new file instead of the old dark layout.
const FLOORPLAN_VER = 25;
const FLOOR_FILES = { ground: 'floor-ground', '2nd': 'floor-2', '3rd': 'floor-3', '4th': 'floor-4', '5th': 'floor-5' };
const officialPlan = floor => FLOOR_FILES[floor]
  ? `/safe-alert/assets/floorplans/${FLOOR_FILES[floor]}.svg?v=${FLOORPLAN_VER}` : null;

// Admin uploads saved before the official plans were released (or with no version stamp) are legacy
// copies of the old layout, so they are ignored. A plan uploaded in Manage after this date still wins.
const OFFICIAL_PLAN_RELEASED = Date.parse('2026-10-23T00:00:00+08:00');

/**
 * Returns an admin-uploaded plan only if it is an image reference saved after the official plans were released.
 * @param {{image?: string, updated_at?: string}} data Reply of GET /api/manage/floorplan/:floor.
 * @returns {string|null}
 */
function validUpload(data) {
  const img = typeof data?.image === 'string' ? data.image.trim() : '';
  if (!img || !/^(data:image\/|https?:\/\/|\/)/i.test(img)) return null;   // empty or not an image reference
  const savedAt = Date.parse(data.updated_at || '');
  if (!savedAt || savedAt < OFFICIAL_PLAN_RELEASED) return null;          // legacy upload
  return img;
}

let floorCache = {};   // floor -> { src, custom }
let currentFloor = 'ground';

// Load building info
/** Loads the building name and assembly area (GET /api/manage/building). @returns {Promise<void>} */
async function loadBuilding() {
  // Building name and assembly area are bound nodes (data-bind="building-name" / "assembly") updated by
  // js/core/building.js: saved value first, then the server value. The official assembly point
  // (SAFE_CONFIG.ASSEMBLY_AREA) is shown until an admin sets one in Manage.
  await Building.refresh();
}

// Load floor plan image
/**
 * Shows the plan for a floor (cached per page view): admin upload when valid, else the bundled official SVG.
 * @param {string} floor Floor key (ground, 2nd, 3rd, 4th, 5th).
 * @returns {Promise<void>}
 */
async function loadFloorPlan(floor) {
  if (floorCache[floor] !== undefined) {
    renderFloor(floor, floorCache[floor]);
    return;
  }

  document.getElementById('floor-map-wrap').innerHTML = `
    <div class="floor-placeholder">
      <i data-lucide="loader" style="width:36px;height:36px;stroke:var(--text-low);"></i>
      <p>Loading floor plan...</p>
    </div>`;
  lucide.createIcons();

  // Custom upload (admin override) wins; otherwise fall back to the bundled default SVG.
  // ?t= busts any HTTP/CDN cache so a fresh admin upload shows immediately; the SW keeps an offline copy.
  // 404, network error, empty record or legacy upload → the official bundled SVG.
  const data = await API.get(`/manage/floorplan/${floor}?t=${Date.now()}`);
  const custom = validUpload(data);
  floorCache[floor] = { src: custom || officialPlan(floor), custom: !!custom };
  renderFloor(floor, floorCache[floor]);
}

/**
 * Renders a plan image; a broken upload falls back to the official SVG, then to a placeholder.
 * @param {string} floor
 * @param {{src: string, custom: boolean}} plan
 */
function renderFloor(floor, plan) {
  const wrap = document.getElementById('floor-map-wrap');
  const image = plan?.src;
  if (image) {
    wrap.innerHTML = `
      <div style="position:relative;">
        <img class="floor-image" id="floor-img" alt="${FLOOR_LABELS[floor]} floor plan"/>
        <div style="position:absolute;bottom:8px;right:8px;background:rgba(26,29,59,0.75);color:#fff;border-radius:8px;padding:5px 10px;font-size:11px;font-weight:600;display:flex;align-items:center;gap:5px;">
          <i data-lucide="maximize-2" style="width:12px;height:12px;stroke:#fff;"></i>View full
        </div>
      </div>
      <div class="map-meta">
        ${plan.custom ? 'Floor plan uploaded by building admin' : 'Official evacuation plan · works offline'}
      </div>`;
    // src set via property (not template) so an uploaded data-URL can't break out of the attribute.
    const img = document.getElementById('floor-img');
    img.onerror = () => {   // broken / empty upload → official SVG; if that fails too → placeholder
      const fallback = officialPlan(floor);
      if (fallback && img.getAttribute('src') !== fallback) {
        floorCache[floor] = { src: fallback, custom: false };
        renderFloor(floor, floorCache[floor]);
      } else {
        delete floorCache[floor];   // retry on the next tap instead of caching the failure
        wrap.innerHTML = `
          <div class="floor-placeholder">
            <i data-lucide="map" style="width:36px;height:36px;stroke:var(--text-low);"></i>
            <p>Floor plan unavailable right now.<br>Follow the green exit signs to the nearest stairs.</p>
          </div>`;
        lucide.createIcons();
      }
    };
    img.src = image;
    lucide.createIcons();
  } else {
    wrap.innerHTML = `
      <div class="floor-placeholder">
        <i data-lucide="map" style="width:36px;height:36px;stroke:var(--text-low);"></i>
        <p>No floor plan uploaded yet.<br>Contact building admin.</p>
      </div>`;
    lucide.createIcons();
  }
}

/**
 * Selects a floor tab. Used by onclick handlers.
 * @param {string} floor
 * @param {HTMLElement} btn The tab button.
 */
function showFloor(floor, btn) {
  currentFloor = floor;
  document.querySelectorAll('.floor-btn').forEach(b => b.classList.remove('on'));
  btn.classList.add('on');
  document.getElementById('map-title').textContent =
    `${FLOOR_LABELS[floor]} Plan`;
  document.getElementById('floor-label-floor').textContent = FLOOR_LABELS[floor];
  loadFloorPlan(floor);
}

// Auto-select floor based on profile
/** Opens the floor saved in the occupant's profile. */
function autoSelectFloor() {
  const profile = Profile.get();
  if (!profile?.floor) return;
  const floorMap = {
    'Ground Floor': 'ground',
    '2nd Floor':    '2nd',
    '3rd Floor':    '3rd',
    '4th Floor':    '4th',
    '5th Floor':    '5th',
  };
  const key = floorMap[profile.floor];
  if (key) {
    const btn = document.querySelector(`.floor-btn[onclick*="'${key}'"]`);
    if (btn) showFloor(key, btn);
  }
}

// Poll mode changes
// Mode CHANGES still open the alarm screen (StatusPoller); no forced redirect every second,
// so people can actually read the exit map during an alarm.
StatusPoller.start(() => {});

/**
 * Opens the plan full screen (pinch to zoom). Used by an onclick handler.
 * @param {string} floor
 */
function openFullscreen(floor) {
  const image = floorCache[floor]?.src;
  if (!image) return;

  const overlay = document.createElement('div');
  overlay.id = 'fs-overlay';
  overlay.style.cssText = `
    position:fixed;inset:0;background:rgba(0,0,0,0.95);
    z-index:9999;display:flex;flex-direction:column;
    align-items:center;justify-content:center;padding:16px;
  `;
  overlay.innerHTML = `
    <div style="width:100%;display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
      <div style="color:#fff;font-size:13px;font-weight:600;">${FLOOR_LABELS[floor]} — Floor Plan</div>
      <button onclick="closeFullscreen()" style="background:rgba(255,255,255,0.15);border:none;color:#fff;width:36px;height:36px;border-radius:50%;font-size:18px;cursor:pointer;display:flex;align-items:center;justify-content:center;">✕</button>
    </div>
    <img id="fs-img" style="width:100%;max-width:100%;max-height:80vh;border-radius:12px;object-fit:contain;" alt="${FLOOR_LABELS[floor]}"/>
    <div style="color:rgba(255,255,255,0.5);font-size:11px;margin-top:12px;">Pinch to zoom · Tap ✕ to close</div>
  `;
  overlay.addEventListener('click', function(e) {
    if (e.target === overlay) closeFullscreen();
  });
  document.body.appendChild(overlay);
  const fsImg = document.getElementById('fs-img');
  fsImg.onerror = () => {
    const fallback = officialPlan(floor);
    if (fallback && fsImg.getAttribute('src') !== fallback) fsImg.src = fallback;
  };
  fsImg.src = image;
}

/** Closes the full-screen plan. */
function closeFullscreen() {
  const overlay = document.getElementById('fs-overlay');
  if (overlay) overlay.remove();
}

// The whole map card opens the full-screen view (tap, Enter or Space). Nothing opens while a plan is still loading.
(function bindMapCard() {
  const card = document.getElementById('map-card');
  if (!card) return;
  card.addEventListener('click', () => openFullscreen(currentFloor));
  card.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openFullscreen(currentFloor); }
  });
})();

// Init
loadBuilding();
autoSelectFloor();
if (!Profile.get()?.floor) loadFloorPlan('ground');

lucide.createIcons();
