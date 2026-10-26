# SAFE: PWA Hardcoded-Data Audit, Manage API Validation, and "Building & Floor Plans" Redesign Blueprint

Audit date: 2026-10-26 · Repository: `C:\SAFE` (HEAD `9662c9c`, SW `safe-alert-v33`, `FLOORPLAN_VER = 25`)
Mode: read-only. No files were modified. `safe_data.db` was opened with `mode=ro`.

---

## 0. Summary of priority findings

| # | Severity | Finding |
|---|---|---|
| F1 | High | `POST /api/manage/contacts` and `POST /api/manage/building` store the request body verbatim. No schema, no length caps, no phone validation. |
| F2 | High | `contact.icon` is written unescaped into `data-lucide="..."` in both `safe-alert/js/pages/emergency.js:44` and `dashboard/js/pages/manage/manage-building.js:67`. A Building Safety Officer account (or a stolen session) can store markup that renders on every occupant phone. |
| F3 | High | `POST /api/manage/floorplan/:floor` has no MIME check, no size cap, and no floor whitelist. `lib/http.js readBody()` has no body limit. The 2 MB limit exists only in the browser. |
| F4 | Medium | The building name in the database is `"Saint Benedict Hall Building"`, while 16 hardcoded literals in the PWA pages and scripts say `"Saint Benedict Hall"`. Pages that are not bound to the API (alert, iamsafe, index, register hero, siren strip, home header) show a different name from pages that are. |
| F5 | Medium | The dashboard preview and the PWA disagree on which upload is "active". The PWA ignores uploads with no `updated_at` or older than 2026-10-23; the dashboard shows any stored image. |
| F6 | Medium | When a floor plan is removed, the dashboard shows an empty map icon, not the official SVG the occupants will actually see. |
| F7 | Low | Five orphaned legacy rows (`floorplan_Ground%20Floor` ... `floorplan_5th%20Floor`, about 1.0 MB of Base64 in total) remain in `settings`. Nothing reads them. |
| F8 | Low | Contact delete and edit are staged locally until "Save All Contacts". There is no unsaved-changes indicator and no navigation guard, so changes are lost silently. |

Verified as correct: the RBAC gating on manage routes, the PWA dual-layer floor plan fallback, Service Worker offline handling, and the Department of Psychology taxonomy (identical in all three copies).

---

## Task 1. Hardcoded data audit: Occupant PWA (`safe-alert/`)

### 1.1 Audit table

| File path | Line | Hardcoded value | Bound to API? | Recommended fix |
|---|---|---|---|---|
| `home.html` | 26 | `Saint Benedict Hall · OLFU Valenzuela` (`.hdr-sub`) | No | Add `id="hdr-sub"`; set it from `building.name` (and `address` if set) in `home.js loadBuilding()`. |
| `home.html` | 41 | `Saint Benedict Hall` (`#status-sub`) | Overwritten by banner, but banner itself is hardcoded (below) | See `home.js:82-83`. |
| `home.html` | 61 | `911 · Campus Safety Office` (quick-action subtitle) | No | Derive from the first `type:'building'` contact name, fallback `Emergency hotlines`. |
| `home.html` | 103 | `Saint Benedict Hall` (`#bld-name`) | Yes, `home.js:36` | Keep. Change the fallback to the shared `Building.name()` helper (see 1.3). |
| `home.js` | 36 | fallback `'Saint Benedict Hall'` | Fallback | Replace with `Building.name()`. |
| `home.js` | 82, 83 | `'Saint Benedict Hall'` in banner subtitles | No | Use `Building.name()`. |
| `exit.html` | 30 | `Saint Benedict Hall · Ground Floor` | Yes, `exit.js:55` | Keep as first paint; use cached name. |
| `exit.html` | 69-77 | Evacuation route text: "West Stairs or East Stairs", "Main Entrance Lobby (West Exit)", "East Ground Exit Doors", elevator warning | No (no API field exists) | Option A: keep as static content verified against the blueprint (document it as such). Option B: add `routes` (array of `{level, text}`) to `building_info`. Recommend A for the defense build; B only if the panel asks for editability. |
| `exit.html` | 88 | `Open Grounds & Parking Area of Tamaraw Building (Tamaraw Hills)` | Yes, overridden by `exit.js:54` when `assembly` is non-empty | The stored value is `"Open ground area, Parking lot of building"`, so the first paint and the API value **disagree**. Replace the static text with `Loading…` and read the cached value from `localStorage` (same pattern as `register-validation.js:114`). |
| `exit.html` | 91 | Advisory protocol paragraph | No | Static safety copy, acceptable. |
| `exit.js` | 56, 147 | fallback `'Saint Benedict Hall'` | Fallback | `Building.name()`. |
| `exit.js` | 21 | `FLOORPLAN_VER = 25` (must equal `firebase-messaging-sw.js:15`) | n/a | Move to `js/core/config.js` and `importScripts` the same constant in the SW, or add a check to the deploy script. |
| `exit.js` | 28 | `OFFICIAL_PLAN_RELEASED = '2026-10-23T00:00:00+08:00'` | n/a | Acceptable as a one-time cutoff, but it hides the rule from the admin (see F5). Drop it after the legacy rows are purged (F7). |
| `alert.html` | 57 | `Saint Benedict Hall` (`#hero-sub`) | Only in the non-alarm state (`alert.js:17`) | During an alarm the static name stays. Set it from `Building.name()` in `alert.js`. |
| `iamsafe.html` | 52 | `Tell the Building Safety Officer you are safe · Saint Benedict Hall` | No | Bind the name to a `<span>`. |
| `iamsafe.html` | 64 | `System Normal · No Active Emergency · Saint Benedict Hall` | No | Bind the name to a `<span>`. |
| `index.html` | 24 | `Saint Benedict Hall` (splash) | No | Use `localStorage.safe_building_name` if present. |
| `register.html` | 80 | `Saint Benedict Hall · OLFU Valenzuela` (hero) | No | Bind to `Building.name()`. |
| `register.html` | 289 | `Remove profile from Saint Benedict Hall?` | No | Bind the name to a `<span>`. |
| `register-validation.js` | 107 | `BUILDING_DEFAULT = 'Saint Benedict Hall'` | Fallback (with cache) | Remove the duplicate; use `SAFE_CONFIG.BUILDING`. |
| `js/core/config.js` | 18 | `BUILDING: 'Saint Benedict Hall'` | Static | Keep as the single offline default. |
| `js/core/config.js` | 19 | `NODE_ID: 'SAFE_NODE_01'` | Not referenced anywhere | Remove (dead developer artifact). |
| `js/core/responses.js` | 26, 127 | `building: SAFE_CONFIG.BUILDING` in check-in body | Server prefers `prof.building` (`pwa-response.routes.js:48, 91`) | Low impact. Send `Building.name()` or omit the field. |
| `js/core/siren.js` | 234 | `const B = SAFE_CONFIG.BUILDING` (emergency strip) | No | Use `Building.name()`. |
| `emergency.html` | 28, 36 | Section labels `National Hotlines · 911`, `Campus Safety Office / Security · Building` | Labels only; cards are dynamic | Acceptable. |
| `emergency.js` | 28-30 | `FALLBACK_911` card | Intentional offline fallback | Keep. 911 is the only number safe to hardcode. |
| `manifest.json` | 2, 4 | `SAFE Alert — Saint Benedict Hall` | Static by design | A manifest cannot be bound at runtime. Change to `SAFE Alert` if the building name must stay editable. |

### 1.2 Items checked and found clean

- **Emergency contacts.** `emergency.js` loads from `GET /api/manage/contacts`. No static phone numbers in the PWA other than the 911 fallback. The three stored contacts (911, a city hospital landline, a security mobile) were entered by an admin. Before defense, confirm the two non-911 numbers by calling them.
- **Department taxonomy.** `Department of Psychology` (`PSY`) is present and identical in `server/occupant-taxonomy.js`, `safe-alert/js/pages/register/register-fields.js`, and `dashboard/js/pages/manage/manage-add-occupant.js`, including the student `ACCOUNT_RULES`. One stale comment remains: `occupant-taxonomy.js:2-3` still says the lists live in `register.html`. They now live in `register-fields.js`.
- **Telemetry artifacts.** No mock peak values (for example "3.3 m/s²"), sensor IDs, or readings appear in any occupant page. `ui.js:36-47` holds only the shake-scale thresholds, which are documented constants.

### 1.3 Recommended fix pattern (single source for the building name)

```js
// js/core/building.js  (load after storage.js)
const Building = {
  KEY: 'safe_building_info',
  get()  { try { return JSON.parse(localStorage.getItem(this.KEY)) || {}; } catch { return {}; } },
  name() { return (this.get().name || '').trim() || SAFE_CONFIG.BUILDING; },
  async refresh() {
    const d = await API.get('/manage/building');
    if (d) { try { localStorage.setItem(this.KEY, JSON.stringify(d)); } catch {} }
    document.querySelectorAll('[data-bind="building-name"]').forEach(el => el.textContent = this.name());
    document.querySelectorAll('[data-bind="assembly"]').forEach(el => { if (d?.assembly) el.textContent = d.assembly; });
    return d;
  },
};
```

In markup: `<span data-bind="building-name">Saint Benedict Hall</span>`. This replaces 16 scattered literals with one binding, keeps first paint offline-safe, and needs `js/core/building.js` added to the SW `SHELL` list (bump to v34).

---

## Task 2. Data structures and endpoints

### 2.1 Storage model

Building info, contacts and floor plans are rows in a single key/value table:
`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)`.
No dedicated tables exist for contacts or floor plans.

### 2.2 Building information

| Item | Prompt assumption | Actual implementation |
|---|---|---|
| Read | `GET /api/manage/building` | Present. Public GET (`gate.js:42`). |
| Write | `PUT /api/manage/building` | **No PUT.** Write is `POST /api/manage/building`. |
| Fields | `name`, `assembly_area`, `safety_office`, legacy `bld-drrmo` | Stored JSON keys are `name`, `address`, `drrmo`, `assembly`. `bld-drrmo` is the **DOM id** of the input, not a field. `drrmo` is the only key, labelled "Safety Office / Security Post Location". No `assembly_area` or `safety_office` key exists. |
| Stored value | n/a | `{"name":"Saint Benedict Hall Building","address":"Tamaraw","drrmo":"Saint Benedict Hall Building , Tamaraw","assembly":"Open ground area, Parking lot of building"}`. Data-quality issue: stray space before the comma in `drrmo`. `address` is set to "Tamaraw", which is the assembly building, not this building's address. |
| RBAC | Edit limited to Super Admin / safety roles | **Satisfied.** `rbac.js:119` requires `buildingadmin+` for any non-GET `/api/manage/*`. `saveBuilding` forces `name` to the stored value unless `role === 'superadmin'` (`manage.routes.js:52-57`). Occupants have no admin session, so they have read-only access. Every write is logged to `audit_log` (`gate.js:74-75`). |
| Validation | n/a | **None.** Any keys and any length are accepted. Malformed JSON returns 500 instead of 400. |

Recommended server change (non-breaking, keeps the current keys):

```js
const { clipTxt } = require('../lib/sanitize');
const B_FIELDS = { name: 80, address: 160, drrmo: 160, assembly: 160 };
function cleanBuilding(raw) {
  const out = {};
  for (const [k, n] of Object.entries(B_FIELDS)) out[k] = clipTxt(raw?.[k] ?? '', n);
  return out;
}
// saveBuilding: const body = await readJson(req); if (!body) return json(res,{error:'Invalid JSON'},400);
//               const clean = cleanBuilding(body); ... store JSON.stringify(clean)
```

If `safety_office` and `assembly_area` names are wanted for the manuscript, alias them in the GET response (`{...info, safety_office: info.drrmo, assembly_area: info.assembly}`) instead of renaming the stored keys. Renaming would break `home.js`, `exit.js` and the dashboard together.

### 2.3 Emergency contacts

| Item | Prompt assumption | Actual implementation |
|---|---|---|
| CRUD | `GET`, `POST`, `PUT`, `DELETE` | **Only GET and POST.** POST replaces the whole array. No per-item PUT or DELETE. |
| Fields | `id`, `name`, `phone`, `category`, display order | `id`, `name`, **`number`** (not `phone`), **`type`** (only `national` or `building`; no category taxonomy), `icon` (one of 10 lucide names, client-enforced only). **No order field**: array order is the display order, and the dashboard has no reorder control. The PWA also reads an optional `description` that the dashboard cannot set. |
| Phone sanitization | 09XXXXXXXXX, 911, landlines | **Server: none.** Dashboard: only "non-empty". PWA: `tel:` href strips everything except `0-9` and `+` (`emergency.js:39`), so `*` and `#` short codes would be lost. Dashboard `telOf()` keeps `* #`. The two rules differ. |
| Robustness | n/a | `emergency.js:48` calls `c.number.length`. A contact with a missing or non-string `number` throws and blanks the entire list. That is a single point of failure on the page occupants open in an emergency. |
| XSS | n/a | F2: `icon` unescaped in `data-lucide` on both the PWA and the dashboard. `id` is inserted unquoted into `onclick="editContact(${c.id})"`. |

Recommended server validation:

```js
const ICONS = new Set(['alert-triangle','heart','flame','building-2','shield','phone','user','map-pin','activity','bell']);
const TYPES = new Set(['national','building']);
// PH mobile 09XXXXXXXXX | +639XXXXXXXXX | 3-digit hotline (911, 117, 143) | landline (02) 8XXX-XXXX / 8XXX-XXXX / provincial
const PHONE_RX = /^(?:09\d{9}|\+639\d{9}|\d{3,4}|(?:\(0\d{1,2}\)\s?)?\d{3,4}[-\s]?\d{4})$/;
function cleanContacts(arr) {
  if (!Array.isArray(arr) || arr.length > 30) return { error: 'Contacts must be a list of at most 30 items' };
  const out = [];
  for (const [i, c] of arr.entries()) {
    const name = clipTxt(c?.name, 60), number = clipTxt(c?.number, 20);
    if (!name || !PHONE_RX.test(number)) return { error: `Contact ${i + 1}: check the name and number` };
    out.push({ id: i + 1, name, number, type: TYPES.has(c.type) ? c.type : 'building',
               icon: ICONS.has(c.icon) ? c.icon : 'phone', order: i,
               description: clipTxt(c?.description ?? '', 80) });
  }
  return { contacts: out };
}
```

Client fixes: escape `icon` in both renderers (or whitelist it before rendering), quote `id`, guard `String(c.number || '')`, and use one shared `telOf()` that keeps `+ * #`.

Optional category field (if the panel wants "Campus Security / CDRRMO / Red Cross / Police" tags): add `category` with a fixed enum and keep `type` for the national/building grouping. This is additive and does not break the PWA.

### 2.4 Floor plan uploads (Ground to 5th Floor)

| Item | Finding |
|---|---|
| Endpoints | `GET / POST / DELETE /api/manage/floorplan/:floor`. GET is public (`gate.js:60`). POST and DELETE require `buildingadmin+`. |
| Floor keys | Dashboard and PWA both use `ground, 2nd, 3rd, 4th, 5th` and agree. The server does **not** whitelist the floor: any suffix creates a `floorplan_<suffix>` row (for example `/floorplan/ver_ground` would overwrite the version stamp row for `ground`). |
| Storage | Base64 data URL in `settings.value` (TEXT), plus `floorplan_ver_<floor>` = ISO timestamp. No files on disk. |
| Current DB state | No rows for `ground/2nd/3rd/4th/5th` exist, so **all five floors serve the official SVG today**. Five legacy rows with URL-encoded keys remain: Ground 55 KB, 2nd 401 KB, 3rd 54 KB, 4th 194 KB, 5th 298 KB (Base64 length). They have no version stamp and are never requested. Note: these are not the reason the DB is 42 MB; that is `sensor_readings` (55,867 rows). |
| Type restriction | Client: `accept="image/jpeg,image/png"` only. Server: none. SVG and WebP are **not** accepted by the dashboard. |
| Size cap | Client: 2 MB file (about 2.7 MB Base64). Server: none; `readBody()` buffers an unlimited body into memory. |
| Fallback (Layer 1: invalid / legacy / empty upload) | **Verified.** `exit.js validUpload()` rejects non-image references, records without `updated_at`, and uploads older than the release cutoff, then uses `officialPlan(floor)`. |
| Fallback (Layer 2: image fails to load / 404) | **Verified.** `img.onerror` swaps to the official SVG. If that also fails, a text placeholder tells the occupant to follow the green exit signs, and the failure is not cached. The fullscreen view has the same `onerror` fallback. |
| Offline | **Verified.** The SW precaches the five `floor-*.svg?v=25` URLs at install (`firebase-messaging-sw.js:16-17, 47`). `networkFirst` falls back to `ignoreSearch` matching for floorplan SVGs. The floorplan API response is cached under its query-less URL, so the last upload is also available offline. |
| Cache-busting | **Verified for uploads.** The PWA adds `?t=Date.now()`, the SW fetches with `cache:'no-store'`, and the server sends `Cache-Control: no-store`. Because the image is inline Base64, there is no second image request to go stale. Bundled SVGs use `?v=25`. The constant is duplicated in two files and must be bumped by hand in both. |
| Admin/PWA mismatch (F5) | The dashboard `loadFloorPlan()` shows any `data.image` and ignores `updated_at`. An admin can see a "custom" plan that occupants never see. |

Recommended server hardening:

```js
const FLOOR_KEYS = new Set(['ground', '2nd', '3rd', '4th', '5th']);
const MAX_IMG = 3 * 1024 * 1024;                       // Base64 chars (~2.2 MB binary)
const IMG_RX  = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
// In each handler:
const floor = decodeURIComponent(route.slice('/api/manage/floorplan/'.length));
if (!FLOOR_KEYS.has(floor)) return json(res, { error: 'Unknown floor' }, 404);
// saveFloorPlan:
if (typeof body.image !== 'string' || body.image.length > MAX_IMG || !IMG_RX.test(body.image))
  return json(res, { error: 'PNG, JPEG or WebP up to 2 MB' }, 400);
```

Plus a body cap in `readBody(req, limit)` that answers 413 above the limit. Recommend **not** accepting uploaded SVG: an SVG is script-capable markup, and the official vector plans are already bundled. If vector uploads are required, sanitize them server-side or rasterize them on upload.

One-time cleanup (only after approval):
`DELETE FROM settings WHERE key LIKE 'floorplan\_%\%20Floor' ESCAPE '\';` (back up `safe_data.db` first).

---

## Task 3. UI/UX audit and redesign blueprint: "Building & Floor Plans" tab

### 3.1 Current layout (`dashboard/manage.html:328-399`)

Two columns. The left column stacks Building Information and then Floor Plans (a 2-column grid of 5 cards, which leaves one orphan card). The right column holds Emergency Contacts.

### 3.2 Usability flaws

**Information hierarchy**
- The floor plans are the largest content block but sit below the building form in a half-width column. Five previews at 120 px high with `object-fit: cover` crop the plan, so the admin cannot judge whether the right image was uploaded.
- The odd floor count in a 2-column grid leaves the 5th Floor alone on its own row.
- Section titles are 11 px grey (`.section-title`). The tab has no visible heading hierarchy, and card titles are smaller than the field labels.

**Visual feedback and state**
- There is no status badge per floor. The admin cannot tell "Official SVG active" from "Custom upload active".
- After Remove, the card shows an empty map icon, not the official plan occupants will see (F6).
- The dashboard shows legacy or stale uploads as active, while the PWA ignores them (F5).
- There is no upload progress, no file-name or dimension feedback, and no "last updated" timestamp (the server already returns `updated_at`).
- Contacts: edits and deletes are local until "Save All Contacts". A toast says "click Save to confirm", but no persistent dirty-state indicator exists, and leaving the tab discards the changes (F8).
- Building form: no dirty state and no inline validation. The Save button is always enabled.

**Action safety**
- Destructive actions use native `confirm()` (`manage-building.js:118`, `manage-floorplans.js:101`). It is unstyled, does not say what the result is ("occupants will see the official plan"), and is blocked in some embedded browsers.
- "Remove" does not describe the outcome. The real effect is "Reset to official plan".

**Accessibility (WCAG 2.1 AA)**
- 1.3.1 / 4.1.2: The building form and contact modal `<label>` elements have no `for` attribute (lines 338-351, 409-424).
- 4.1.2: Edit and Delete contact buttons are icon-only with no `aria-label`.
- 4.1.2: `#contact-modal` has no `role="dialog"`, `aria-modal` or `aria-labelledby` (the Add Occupant modal has them). No focus trap, and focus does not return to the trigger.
- 4.1.2: The National/Building type toggle and the icon picker are `div`/`button` sets with no radio semantics or `aria-pressed`.
- 4.1.3: `#toast` has no `role="status"` / `aria-live`, so screen readers do not announce save results.
- 2.5.5 (AAA, recommended): Contact action buttons are about 23 px targets.
- 1.4.11: Floor cards use `#F8FAFC` on a white card with no border. Card boundaries fall below 3:1 non-text contrast.

**Design-system consistency**
- 61 hardcoded hex colours in `manage.html`. `base.css` defines colour tokens but **no spacing tokens**. Margins are 4, 6, 8, 10, 14, 16 and 24 px, which do not follow the 8-point grid.

### 3.3 Proposed layout

Full-width tab content, three stacked cards in task order (identity, then contacts, then plans). Desktop width is at least 1024 px. Cards A and B sit side by side at 5/12 and 7/12. Card C spans the full width below. Below 1024 px, all cards stack.

```
┌──────────────────────────────── Building & Floor Plans ────────────────────────────────┐
│ ┌─ A. Building Identity & Safety Posts ─┐ ┌─ B. Campus Emergency Hotlines ─── [+ Add] ─┐ │
│ │ Building name  [ Saint Benedict … ]🔒  │ │ ⚑ National (2)                           │ │
│ │ Address        [               ]       │ │  911  Emergency Hotline   [National] ✎ 🗑 │ │
│ │ Safety office  [               ]       │ │ ⚑ Building (1)                           │ │
│ │ Assembly area  [               ]       │ │  0993…  Security Guard   [Building] ✎ 🗑 │ │
│ │ Last saved 10:42 by bso01   [Save]     │ │ ● 1 unsaved change   [Discard] [Publish] │ │
│ └────────────────────────────────────────┘ └──────────────────────────────────────────┘ │
│ ┌─ C. Evacuation Floor Plan Management ─────────────────────────────────────────────────┐ │
│ │ [Ground] [2nd] [3rd] [4th] [5th]   ← 5-column grid ≥1280px, 3+2 at 1024, 2 cols, 1 col │ │
│ │  ┌────────────┐                                                                        │ │
│ │  │ GROUND FL. │  ● Official vector plan   |  ● Custom upload · 26 Oct 10:42            │ │
│ │  │ [preview]  │  (object-fit: contain, 4:3, click → zoom dialog)                       │ │
│ │  │ [Upload]   │  [Reset to official]  (only when custom)                               │ │
│ │  └────────────┘                                                                        │ │
│ └────────────────────────────────────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

#### Card A: Building Identity & Safety Posts

- 2-column field grid (`grid-template-columns: 1fr 1fr; gap: var(--s-3)`). Name and Address on row 1, Safety Office and Assembly Area on row 2. Collapse to 1 column below 640 px.
- Building Name: for non-superadmin, render as read-only text with a `Managed by Super Admin` badge instead of a disabled-looking input. The current `field-hint` copy stays.
- Helper text under Assembly Area: "Shown on the occupant Exit Map and Home screen."
- Footer row: `Last saved <time> by <user>` (from `audit_log`, or a `saved_at` field added to `building_info`), and a primary Save that is disabled until the form is dirty.
- Feedback: an inline status next to Save (`Saved` / `Could not save: <reason>`) plus the existing toast with `role="status"`.

#### Card B: Campus Emergency Hotlines

- Header: title, count, and a `+ Add hotline` secondary button.
- Rows grouped by `type` (National, Building). Each row has a 40 px icon tile, name, number in monospace, a type tag, and 40×40 Edit and Delete icon buttons with `aria-label="Edit <name>"`.
- Reorder: up/down buttons per row (keyboard-accessible; drag is optional). The array order becomes `order`.
- Add/Edit modal: proper `role="dialog"`, labelled fields, number field with inline validation using the same `PHONE_RX` the server uses, and a type segmented control as `role="radiogroup"`.
- Staged-edit model kept (one atomic POST), but made visible: a sticky footer bar `● N unsaved changes  [Discard] [Publish to occupants]`, a `beforeunload` guard, and a tab-switch guard.
- Delete: a styled confirm dialog. "Delete 'Security Guard'? Occupants will no longer see this number after you publish."
- Empty state: "No building contacts yet. Occupants will only see 911."

#### Card C: Evacuation Floor Plan Management

- Responsive grid: `grid-template-columns: repeat(auto-fill, minmax(208px, 1fr))`. This gives 5 across at 1280 px or wider and wraps cleanly below, with no orphan card at the common widths.
- Each floor card:
  - Title (`Ground Floor` ... `5th Floor`), 14/20 semibold.
  - Status badge. This uses the **same rule as `exit.js validUpload()`** (factor the rule into a shared helper or return `active: 'custom'|'official'` from the API):
    - `● Official vector plan`: neutral or info token. Shown when there is no valid upload.
    - `● Custom upload · <date>`: good token. Shown when the upload is valid.
    - `▲ Upload ignored (legacy)`: warn token. Shown when a stored image fails the rule, so the admin knows occupants see the official plan.
  - Preview: 4:3 frame, `object-fit: contain`, light `--sunken` background. Always shows **what occupants see**: the upload when it is valid, otherwise `/safe-alert/assets/floorplans/floor-*.svg?v=25`. Click or Enter opens a zoom dialog.
  - `Upload new map`: primary-outline button. On file pick, show a confirm step with a side-by-side current and new preview, the file name and the size, then upload with a progress state.
  - `Reset to official plan`: tertiary danger button, visible only when a custom upload is active. It opens a confirm dialog: "Occupants on the 3rd Floor will see the official evacuation plan. The uploaded image will be deleted."
- Card footer note: "PNG, JPEG or WebP, up to 2 MB. Official plans are bundled in the app and work offline."

### 3.4 Tokens to add (8-point grid)

```css
:root {
  --s-1: 4px;  --s-2: 8px;  --s-3: 16px; --s-4: 24px; --s-5: 32px; --s-6: 48px;
  --tap: 40px;                         /* minimum icon-button target in the dashboard */
  --card-pad: var(--s-4);
  --radius-card: var(--r);             /* reuse existing radius token */
}
```

Map the existing hex literals to the current tokens: `#0F172A` to `--text-hi`, `#64748B` to `--text-low`, `#F8FAFC` to `--surface-2`, `#DC2626` to `--crit`, `#FEF2F2` to `--crit-bg`. Card C status badges use `--info-bg/--info-ink`, `--good-bg/--good-ink` and `--warn-bg/--warn-ink`.

### 3.5 Implementation plan (for approval)

| Phase | Scope | Files | Risk |
|---|---|---|---|
| P1 Server hardening | Building and contacts schema validation, floor whitelist, MIME and size checks, `readBody` limit, 400 on bad JSON | `server/routes/manage.routes.js`, `server/lib/http.js` | Low. Same endpoints and keys. |
| P2 XSS and robustness | Escape or whitelist `icon`, quote `id`, guard `number`, unify `telOf` | `emergency.js`, `manage-building.js`, `manage-common.js` | Low |
| P3 PWA name binding | `js/core/building.js`, `data-bind` spans, remove `NODE_ID` and duplicate defaults, SW v34 | 9 PWA files plus the SW | Low to medium (SW bump) |
| P4 Dashboard redesign | Cards A, B and C as specified, a11y fixes, spacing tokens | `manage.html`, `manage-building.js`, `manage-floorplans.js`, `css/components.css` | Medium (UI only; same API) |
| P5 Data cleanup | Back up the DB, then delete the 5 legacy floorplan rows; correct `address` and `drrmo` values in Manage | `safe_data.db` | Irreversible. Back up first. |

Each phase is independently deployable. P1 and P2 are recommended before any further field testing because they close the only stored-XSS path to occupant devices.

---

## Implementation status (updated 2026-10-26)

| Phase | Status |
|---|---|
| P1 Server hardening | **Complete.** Committed `52aed08` on `main` (2026-10-26). |
| P2 XSS and robustness | **Complete.** Committed `52aed08` on `main` (2026-10-26). |
| P3 PWA name binding | **Complete.** Committed `b801e3c` on `main` (2026-10-26). |
| P4 Dashboard redesign | **Complete.** Committed `9889bfc` on `main` (2026-10-26), together with this document at `docs/reference_materials/SAFE-building-floorplans-audit.md`. |
| P5 Data cleanup | **COMPLETE.** Ran `tools/clean_p5_data.js --yes` on the local `C:\SAFE\safe_data.db` (2026-10-26). The Azure VM database is cleaned separately with the same script. |

Commit: `52aed08 security(manage): harden api endpoints against unbounded payloads and fix stored xss in emergency contacts` (7 files, +435 / -104). P1 and P2 were pushed and deployed by the team on 2026-10-26. Push and deploy of P3 and P4 are done by the team. Database contents were not modified.

| File | Change |
|---|---|
| `server/lib/http.js` | `readBody(req, limit = 1 MB)` stops buffering and rejects with `httpError(413)` when Content-Length or the received bytes exceed the limit. `readJson` takes the same limit. Body decoded with `Buffer.concat` (UTF-8 safe). |
| `server/middleware/error-handler.js` | `serverError` keeps a 4xx `status` from `httpError` (413 adds `Connection: close`); everything else is still 500. |
| `server/lib/sanitize.js` | Added `textField(v, n)` (rejects over-length, not silent cut), `normContactNumber()`, `CONTACT_NUMBER_RX`, `CONTACT_NUMBER_MSG`. |
| `server/routes/manage.routes.js` | Building: object schema, caps 80/160/160/160, 400 on bad JSON, name lock kept, unknown keys dropped, 16 KB body cap. Contacts: list of at most 30, name 1 to 60, PH number rule, `type` national or building, icon whitelist, optional description 80, duplicate or missing ids reassigned, 64 KB body cap. Floor plans: floor whitelist (404 otherwise), PNG/JPEG/WebP data URL only, Base64 well-formedness, at most 2 MB decoded (413), file signature must match the declared type, about 2.8 MB body cap. Same paths, keys and stored field names. |
| `safe-alert/js/pages/emergency.js` | Icon whitelist (`safeIcon`), all text escaped, non-string fields tolerated, render wrapped in try/catch with the 911 fallback, `telOf()` / `telHref()` keep `+ * #` (`#` encoded as `%23`). An empty national list now shows the 911 card. |
| `dashboard/js/pages/manage/manage-common.js` | Shared `telOf()` / `telHref()`, `safeIcon()`, and `contactNumberOk()` mirroring the server rule. |
| `dashboard/js/pages/manage/manage-building.js` | `contactRow` escapes id and name, whitelists icon, passes id through `data-id`, adds `aria-label` to Edit/Delete. Modal validates the number before staging. Save errors show the server's reason. |

Accepted contact numbers: PH mobile (09XXXXXXXXX, +639XXXXXXXXX), landline with area code ((02) 8XXX-XXXX, +63 2 ...), 7 to 8 digit local landline, 3 to 5 digit hotline (911, 117), 1-800 toll-free, and short codes (*XXX#). The three currently stored contacts pass.

Verification: `node --check` on all 7 files; full route table loads (52 routes); 59 server negative and boundary cases and 18 client cases (XSS payloads, malformed contact records, server/dashboard regex parity) pass against an in-memory DB stub.

Open follow-ups: `manage-floorplans.js` still accepts only JPEG/PNG in the file picker and shows a generic "Upload failed" (P4). Other routes that `JSON.parse` the body directly still answer malformed JSON with 500 (outside this scope).


### P3 and P4 implementation notes (2026-10-26)

**P3 (PWA).** New `safe-alert/js/core/building.js` (`Building.name()`, `assembly()`, `safetyOffice()`, `refresh()`, `apply()`), loaded after `storage.js` on all 9 pages. Saved under `safe_building_info`; reads the older `safe_building_name` key as a fallback. Building name bound with `data-bind="building-name"` on home, exit, alert, iamsafe, index, register (including the two consent texts in `register-validation.js`); assembly area bound on home and exit. `SAFE_CONFIG.ASSEMBLY_AREA` added as the offline default; `NODE_ID` removed. SW `safe-alert-v34` precaches `building.js`. Only remaining literal: `SAFE_CONFIG.BUILDING` (offline default) and `manifest.json` (static by design).

**P4 (dashboard).** New `dashboard/css/building-tab.css`; spacing tokens `--s-1`…`--s-6` and `--tap` in `base.css`. Card A: 2-column grid (container query), read-only name with "Managed by Super Admin" badge for non-superadmin, dirty-state Save, "Last saved" line. Card B: grouped rows, count pill, 40×40 reorder/edit/delete buttons with aria-labels, live phone validation, sticky "Unsaved hotline changes [Discard] [Publish to Occupants]" bar, styled delete/discard confirmation, `beforeunload` guard. Card C: status badges using the same rule as `exit.js`, 4:3 previews of what occupants see, zoom dialog, side-by-side upload confirmation (PNG/JPEG/WebP, 2 MB), Reset to Default SVG with confirmation. All dialogs use `window.safeModal` (focus trap, Esc, focus return) with `role="dialog"`/`aria-modal`/`aria-labelledby`.

**Backend change (additive).** `POST /api/manage/building` now stores a server-set `updated_at` inside `building_info` and returns it, so Card A can show a real "Last saved" time. Same endpoint, table and key.

**Floor grid note.** The base rule is `repeat(auto-fill, minmax(208px, 1fr))`; container steps override it to 5, 3 or 1 columns so the fifth floor never sits alone on a row (auto-fill alone gives 4 + 1 at common widths).

**Verification.** `node --check` on every changed file; 59 server cases; 36 dashboard browser checks (Playwright, mock API using the real `manage.routes.js`); 16 PWA browser checks including offline first paint; XSS payloads inert in the redesigned rows.


### P5 data cleanup (2026-10-26)

**Tool.** `tools/clean_p5_data.js` (dry run by default; `--dry-run`, `--yes`, `--force`). Uses `node:sqlite` (Node 22.13+) or the `sqlite3` package, and the server's `textField()` rules for the new building fields.

**Safeguards.** Copies `safe_data.db` plus `-wal` and `-shm` to `backups/safe_data-pre-p5-<timestamp>.db*`, opens the copy read-only and requires `integrity_check = ok` before any write; refuses to run if the WAL was written in the last 2 minutes (unless `--force`); delete, update and read-back checks run in one `BEGIN IMMEDIATE` transaction that rolls back on any mismatch. The match is `key LIKE 'floorplan\_%\%20Floor' ESCAPE '\'` (excluding `floorplan\_ver\_%`), because an unescaped `'floorplan_%20Floor'` treats `_` and `%` as wildcards.

**Local run (`C:\SAFE`).**

| Check | Result |
|---|---|
| Backup | `backups/safe_data-pre-p5-2026-10-26T14-36-29-645Z.db` (+ `-wal`, `-shm`), integrity_check ok |
| Legacy rows deleted | 5 (`floorplan_{Ground,2nd,3rd,4th,5th}%20Floor`, about 978 KB of Base64) |
| Remaining `%20Floor` keys | 0 |
| Normalized floor-plan rows | 0 → 0 (unchanged) |
| `settings` rows | 236 → 231 |
| `quick_check` / independent `integrity_check` | ok / ok |
| `building_info` | `{"name":"Saint Benedict Hall","address":"120 McArthur Highway, Valenzuela City, Metro Manila","drrmo":"Ground Floor Security Post / Campus Safety Office","assembly":"Open Grounds & Parking Area of Tamaraw Building (Tamaraw Hills)","updated_at":"2026-10-26T14:36:29.608Z"}` |

Tested first on a scratch copy: dry run, busy-guard refusal (exit 1), forced run with seeded normalized rows (2 → 2 kept), idempotent re-run (0 rows), and a failed backup (exit 1, database unchanged).

**Not reclaimed.** The file stays about 42 MB because SQLite reuses freed pages; most of the size is `sensor_readings`. `VACUUM` is outside this phase.

**Open item.** The address was entered as given ("McArthur"); the highway is commonly spelled "MacArthur". It can be corrected in Manage → Building Identity without rerunning the script.
