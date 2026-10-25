# SAFE — System Documentation Summary (current)

> Purpose: a single, accurate briefing of the whole SAFE system — hardware, firmware,
> communication, backend, frontends, security/privacy, and deploy — so any new chat can
> understand how the system works end-to-end without re-reading the codebase.
> Verified against the actual code in `C:\SAFE` (firmware, `server/`, `dashboard/`, `safe-alert/`).

---

## 1. What it is

SAFE (Smart Earthquake Response System) is an IoT-based system for a single building
(Saint Benedict Hall, OLFU Valenzuela). Three jobs: (1) detect an earthquake with an
accelerometer, (2) drive a physical siren + beacon and push alerts to phones, and
(3) track an emergency headcount — who is safe, who needs help, who is unaccounted for.

Three layers: **firmware** (ESP32 on the sensor + siren), **backend** (Node.js server +
SQLite on a cloud VM), and **two frontends** — an **admin dashboard** and an **occupant PWA**.

Deployed for a December 2026 final defense.

## 2. Data flow (summary)

```
ADXL345 sensor → ESP32 (detect) → MQTT/TLS (HiveMQ Cloud)
     ↓                     ↓
 Siren + Beacon       Node.js server (VM)
 + LCD (local)         ├─ SQLite (log)
                       ├─ Firebase FCM → push to phones
                       └─ serve Dashboard + PWA
     ↑                     ↑
 Cloudflare Tunnel ←──── safe-system.site (public HTTPS)
```

**Key principle: the local alarm is independent of the cloud.** Detection + siren + beacon
run entirely on the ESP32, so they still fire even with no internet and no server. The cloud
only adds monitoring, headcount, and push notifications.

## 3. Hardware

ESP32-WROOM-32 is the brain. Attached: **ADXL345** accelerometer (3-axis, I²C `0x53`,
SDA=GPIO21 / SCL=GPIO22, 400 kHz), **16×2 LCD** (I²C `0x27`), **2-channel relay**
(ch1 = siren GPIO26, ch2 = beacon GPIO27, active-high), and **2 arcade buttons**
(red = calibrate/stop, green = drill). Battery-powered, uses a phone hotspot for WiFi —
fully standalone, no PC plugged in.

## 4. Firmware (dual-core FreeRTOS, C++/PlatformIO)

Split across two cores so the alarm is never delayed by network lag:

- **Core 1 (SensorTask)** — time-critical. Reads the ADXL345 at 100 Hz, computes per-axis
  deviation from a calibrated baseline. Detection logic is a **sustained shake**: deviation
  must exceed the threshold (default **1.5 m/s²**, runtime-adjustable) continuously for
  **5 seconds** (with a short tolerance for dips) before it alarms — this is what rejects
  false alarms from a bump or a slammed door. On trigger: relay ON (siren + beacon),
  event count++, LCD "EARTHQUAKE!!!", auto-off after 5 s.
- **Core 0 (MqttTask)** — may block on WiFi/MQTT. Publishes a snapshot (X/Y/Z, mode, alerts,
  events) at 5 Hz and subscribes to `safe/cmd/#` for remote commands. Heartbeat every 5 s.

The two cores share state safely through a **mutex (`StateLock`)**. WiFi credentials live in
**NVS flash via WiFiManager** (a browser captive portal) — **no reflash needed to change WiFi**.
Only the HiveMQ password (in `config.h`) needs a reflash to change.

## 5. Communication

**MQTT over TLS (HiveMQ Cloud, port 8883)** is the backbone.

| Topic | Payload |
|---|---|
| `safe/sensor/{x,y,z}_axis` | per-axis deviation (float, m/s²) |
| `safe/alert/status` | `"1"` / `"0"` (alarm active) |
| `safe/alert/event` | JSON event record (peaks, duration) |
| `safe/system/mode` | MONITORING / EARTHQUAKE / DRILL / CALIBRATING |
| `safe/system/heartbeat` | uptime (alive beacon) |
| `safe/cmd/#` | remote commands: calibrate, drill, threshold, sustained_shake, confirm_samples, alert_duration, restart, wifi_reset |

**Push notifications:** Firebase Cloud Messaging (FCM V1 API). Payload is **data-only** so the
service worker controls exactly one notification (vibrate, correct icon, separate branch for
DRILL vs EARTHQUAKE vs ALLCLEAR). The server mints its own OAuth JWT from the service account —
no external SDK.

**One banner per broadcast (updated 2026-10-25).** Duplicate banners are prevented at three points:
- **One service worker for push.** `getToken()` is called with the app's own registration (scope `/`).
  Before this change Firebase registered a second worker under `/firebase-cloud-messaging-push-scope`, so a
  browser could hold two push subscriptions; notification tags only replace each other within one
  registration. On start-up the PWA unsubscribes and removes that extra worker and tells the server which
  token it replaces (`POST /api/fcm/register` `{ token, device_token, replaces }`).
- **One push token per phone.** Each `fcm_token_*` is linked to the phone's device token (`fcmowner_*`);
  registering a new token for the same phone deletes the older one.
- **Send-once guard.** `sendFCMNotification()` claims `fcm_sent_<MODE>_<30 s window>` with an atomic
  `INSERT OR IGNORE`; a second request for the same broadcast kind in that window (for example from a second
  server process) is skipped and logged.
- The service worker shows every broadcast under one tag, `safe-alert-emergency` (`renotify: true`), so a
  repeated push or the All Clear after an alarm replaces the banner. Alarms use
  `requireInteraction: true` and `vibrate: [500, 120, 500, 120, 800, 200, 1000]`.

## 6. Backend (Node.js, on the cloud VM)

Two main files:

- **`server/api.js`** — HTTP server (port 8080). Serves the dashboard, the PWA, and
  **~40 REST endpoints** (`/api/overview`, `/api/events`, `/api/pwa/*`, `/api/manage/*`,
  `/api/cmd/*`, `/api/fcm/*`, `/api/auth/*`, `/api/audit-log`, `/api/admin/purge`). Auth is
  session-based for admins (`x-safe-token`) and device-token-based for occupants (`x-device-token`).
- **Entry routes (PWA-first, Oct 2026).** `https://safe-system.site/` answers `302 → /safe-alert/`, so
  occupants who type the bare domain land on the SAFE Alert app. Staff use `/admin` (also `/admin/` and
  `/dashboard`), which answers `302 → /dashboard/`; the dashboard is served under `/dashboard/*`. The older
  root paths (`/index.html`, `/login.html`, `/manage.html`, `/css/*`, `/js/*`) still serve the dashboard so
  existing bookmarks keep working. Redirects carry `Cache-Control: no-store`; `/api/*` is unchanged.
- **`server/mqtt-client.js`** — native MQTT ingest (this replaced Node-RED). Subscribes to the
  broker, parses sensor/event/mode/diagnostics, writes to SQLite, and triggers FCM.
  **60 s cooldown** for earthquake pushes (every event is still logged); **edge-triggered** for
  drills (one push per drill). Now also **validates every payload** before any DB write or FCM
  (see §9).

**Database: SQLite (`safe_data.db` at repo root).** Tables: `sensor_readings` (timestamped
X/Y/Z + mode), `earthquake_events` (peaks + duration), `audit_log` (admin/PII-access trail),
and `settings` (key-value store holding occupants `occupant_*`, headcount `headcount_*`,
device tokens `devtoken_*`, admin sessions `session_*`, FCM tokens `fcm_token_*` (each linked to its
phone by `fcmowner_*`), revocation notes `devrevoked_*`, push send-once markers `fcm_sent_*`, admin creds,
config, plus the
enrollment keys: `auth_mode`, single-use access codes `claim_<hmac>` and pseudonymous Google links
`guser_<hmac>`; see §9).

## 7. Admin Dashboard (desktop, `dashboard/`)

Eight pages, dark "command-center" look (orange accent, semantic severity colors,
Sora/Inter/JetBrains Mono, shared `safe.css`):

**Overview** (live status, KPI, 3-axis waveform, events) · **Live Graph** · **Events** ·
**Reports** · **Settings** (threshold, drill/calibrate/restart controls, admin creds,
**User Management**, audit log) · **Sensor** (diagnostics: IP, RSSI, heap, uptime, baselines) ·
**Manage** (building info, emergency contacts, floor plans, **occupants table**, **headcount
records** with per-record delete + clear-all) · **Login**.

`dashboard/safe-guard.js` enforces role visibility client-side (hides superadmin-only controls
from DRRMO); the server's 401/403 is the real control.

## 8. Occupant PWA — "SAFE Alert" (mobile, `safe-alert/`)

Installable web app (9 active pages plus a retired `history.html` redirect) at `safe-system.site/safe-alert/`. Flow:
**Sign in** (verified enrollment, see below) → **Home** → on a quake, **auto-navigates to the Alert page**
(or via FCM push) → occupant taps **"I Am Safe"** or **"I Need Help"** → reflected in the admin headcount.
Also has **Drill** mode, **Emergency** hotlines, **Exit Map**, **All Clear** (calm confirmation),
and **self-erasure** (Edit Profile → Account & data management). Uses a service worker (cache `safe-alert-v32`) for background
push even when the app is closed.

**Occupant UX and data isolation (updated 2026-10-21).** The bottom navigation is
**Home · Exit Map · I'm Safe · Emergency**. The former occupant **History** tab was removed in favor of
direct Exit Map navigation; `history.html` now only redirects to Home. Seismic telemetry (peak
acceleration in m/s², X/Y/Z waveforms, node IDs such as `SAFE_NODE_01`, alarm numbers and event logs)
is shown only on the admin dashboard (Super Admin, Building Safety Officer / Security). The occupant
PWA shows plain-language states only:
- **Home header:** SAFE logo, "SAFE Alert", "Saint Benedict Hall · OLFU Valenzuela", theme switch and
  account avatar (Edit Profile, Log out). No node badge or sensor status pill.
- **Home status banner:** "System normal" when monitoring is active; "Earthquake drill in progress"
  during a drill; "App alerts temporarily unavailable" (follow the building siren) when the building
  system is not reporting; "No internet connection" when the phone cannot reach the server. The
  "Last Alarm" card was removed.
- **Alert screen (`alert.html`, opened by FCM push, notification tap, or live polling):** red banner
  "EARTHQUAKE DETECTED! TAKE COVER", location, Duck-Cover-Hold pictograms and four instructions, then
  **View Exit Map / Evacuation Routes** (primary), **Report Safety Status** (secondary) and Emergency
  Contacts. No readings, alarm numbers or sensor IDs.
- **All Clear screen:** clearance time and who cleared it only.

**Sign-in screen (`register.html`).** There is no open registration: nobody can type a name or ID to
create or take over a profile. The page asks the server which options are on (`GET /api/pwa/auth/mode`):
- **"Sign in with OLFU Google"** (shown only when `auth_mode` is `defense` or `production`; in `study`
  mode the page does not even load Google's script). The name comes from the Google account and is
  read-only. On the first sign-in the occupant links a Student / Employee ID once, plus contact number,
  role, department and floor, and accepts the privacy notice.
- **"Use Visitor Access Code"** (code-only enrollment, updated 2026-10-23): the screen shows only the
  `XXXX-XXXX` code box (typing is upper-cased and the hyphen is inserted automatically), the Data Privacy
  Notice with its consent checkbox, and **Enter / Verify Code**. No name, ID, phone number, role,
  department or floor field is shown. The phone sends `{ code, consent, device_token }` to
  `POST /api/pwa/auth/claim`; the server uses the details already on record for that code, binds the
  phone and returns the profile, and the app opens **Home**.
  - **Officer-issued codes** (Manage → Add Occupant, Regular or Visitor / Guest): one step. Role,
    department and floor were set by the Building Safety Officer, and anything else the phone sends is
    ignored.
  - **Pre-printed survey cards (exception, kept on purpose):** the 100 cards from
    `node tools/seed_occupants.js` (IDs `SAFE-2026-001` to `SAFE-2026-100`) hold only a placeholder profile
    (Student / CCS). On a card's **first** use the server answers `400 profile_required`, and the phone shows
    one more step ("One More Step") with the code locked, asking for **role, department and floor**. These
    are the survey's demographic data, so they are not skipped; without this step every respondent would
    be stored as a CCS student.
  - **Single-use vouchers (updated 2026-10-23):** an access code works once. The first successful claim
    stamps `used_at` on the claim and it is never cleared: Log out removes only that phone's device link,
    so the same code (printed card, QR or link) is refused afterwards on any phone, including the one that
    used it (`409 code_already_claimed`). The Log out confirmation tells access-code users this. To enroll
    again (new or lost phone, or after a logout) the Building Safety Officer re-issues a code from the
    Occupants Registry (**New Code** on an Enrolled / Active row, **Issue New Code** on a "Code used" row);
    re-issuing also signs out any phone still linked to that occupant.
- **QR onboarding (updated 2026-10-23).** Every access code can travel as a link,
  `https://safe-system.site/safe-alert/register.html?code=XXXX-XXXX`, printed as a QR code on the survey cards
  and shown as a QR code in the dashboard's passcode window.
  - **Phone camera / link:** opening the link starts the "Use Visitor Access Code" step with the code
    already filled in and the consent checkbox focused, so the occupant only ticks consent and taps
    **Enter / Verify Code**. The `?code=` value is removed from the address bar and history as soon as it is
    read.
  - **In-app scanner:** a 44 × 44 px scan button sits inside the code box. It opens a camera sheet
    (rear camera) that reads QR codes with the browser's `BarcodeDetector` when available, otherwise with
    `safe-alert/vendor/jsQR.js` (Apache-2.0, loaded only when needed, for example on iPhone). Accepted
    content: a SAFE link with `?code=`, or a bare code. On a valid code the phone vibrates briefly
    (`navigator.vibrate(50)`), fills the code and closes the sheet. The camera is opened only after the
    tap, and every video track is stopped (`track.stop()`) whenever the sheet closes: after a scan,
    **Close / Cancel**, Esc or back gesture, the app going to the background, or leaving the page.
  - **Upload QR Image (added 2026-10-23):** a secondary button under the camera view opens the phone's
    gallery or Files picker (`<input type="file" accept="image/*">`) for a screenshot or photo of the QR
    code, for example a card image received over Messenger or email, or when the camera is blocked in an
    in-app browser. The image is decoded on the phone only: `BarcodeDetector` first, otherwise `jsQR` on an
    offscreen canvas at up to three sizes (1280, 2048 and 640 px on the long side, so a small QR inside a
    tall screenshot is still found; light-on-dark codes are also tried). It is never uploaded to the server.
    A valid code takes the same path as a live scan (brief vibration, every camera track stopped, sheet
    closed, code filled). Otherwise an inline message is shown ("No valid QR code detected in this image.
    Please try another photo.", a QR that is not a SAFE code, a file that is not an image, or an image over
    25 MB) and the camera keeps running. The file input is cleared after every attempt, so the same file can
    be chosen again. If the camera is blocked or unavailable, the sheet now stays open in an upload-only
    state with that message instead of closing.

**Visitor passes (Admin Dashboard, updated 2026-10-23).** Manage → Occupants Registry → **+ Add Occupant**
opens a modal with a **Regular Occupant / Visitor / Guest** toggle (default Regular):
- **Regular Occupant:** Full Name, Student / Employee ID, optional contact number, Role (the 4 occupant
  roles: Student, Faculty / Teaching Staff, Non-Teaching Staff / Administrative, Security / Maintenance),
  dependent Department, and Floor. Button: **Add Occupant**.
- **Visitor / Guest:** Visitor Name / Description (for example "Parent - Maria Santos" or
  "Contractor / Aircon Tech"), optional contact number and **Visiting Floor** only. Button:
  **Generate Visitor Pass Code**. The dashboard sends `{ kind: "visitor", name, contact_number, floor }`;
  the server assigns the next free ID `VIS-YYYY-NNN` (for example `VIS-2026-001`), sets role
  **Visitor / Guest** and department **Others: Visitor**, and returns the single-use code once in a
  "Visitor Pass Code Issued" dialog. The visitor then enters only that code on their phone.

**View Passcode / Re-issue (Admin Dashboard, updated 2026-10-23).** The Action column of the Occupants
Registry shows one of: **View Passcode** (the account has a valid code that no phone has used yet),
a green **Enrolled / Active** (a phone is linked, so the code is spent and cannot be viewed), or
"Google sign-in" / "No code".
- **View Passcode** opens a window with the occupant's name, floor and ID, the code in large monospace
  type with **Copy code**, and a QR code of the `?code=` link (drawn in the browser by
  `dashboard/vendor/qrcode-generator.js`, MIT, no internet needed) that a visitor in the lobby can scan from
  the guard's monitor. The code is fetched only when the window opens and is cleared from the page when it
  closes.
- **Re-issue code** asks for confirmation inside the window (the current code stops working at once,
  including on any printed card), then shows the new code and QR code.

**Printable survey cards (`tools/seed_occupants.js`, updated 2026-10-23).** `visitor_cards.html`
(git-ignored) is grouped by floor, Ground to 5th, and each floor starts on a new page: 10 cards per page
(2 columns × 5 rows, dashed cut lines), 10 pages in total, fitting Letter and A4. Each card shows the
card number, alias, ID, role, floor and the code in bold monospace on the left, a QR code of about 24 mm
(≈ 90 px) on the right, and the line "Point your phone camera at the QR code to sign in instantly, or
enter code manually." The QR codes are generated locally with the same vendored library.
- `node tools/seed_occupants.js` creates the 100 accounts with **new** codes (previously printed cards
  stop working).
- `node tools/seed_occupants.js --cards` **reprints** the cards for the **current** codes without changing
  any of them; cards already enrolled on a phone are skipped and listed.

**Header avatar.** Every inner page shows a circular avatar (initials) next to the theme toggle. Its menu
shows the verified name, ID and how the account was verified, plus **Edit Profile** and **Log out**.
- **Edit Profile** reuses `register.html` in edit mode. Name and ID are locked; role, department, floor
  (and contact number, except for access-code accounts) can be changed. Offline edits are kept on the
  phone and synced later.
- **Log out** unbinds this phone on the server (`POST /api/pwa/auth/logout`, which also receives the
  phone's `fcm_token`), deletes that phone's push token, drops the browser's push subscription
  (Firebase `deleteToken()` plus `PushSubscription.unsubscribe()`, bounded at 2.5 s so an offline logout
  still completes) and clears it locally. A logged-out phone receives no further drill, earthquake or
  All Clear pushes. The
  profile stays on the server (unlike "Delete my data"); an access code is released so the same card can
  sign in again.
- **Self-erasure (RA 10173 right to erasure)** sits at the bottom of Edit Profile, below Save Changes /
  Cancel, as a quiet "Unlink Device & Erase My Profile" link under **Account & data management**, so it is
  not confused with Log out. It opens a two-step dialog ("Remove profile from Saint Benedict Hall?",
  default focus on **Keep My Profile**, destructive **Yes, Delete Everything**). Only after the server
  confirms does the phone clear its SAFE storage, unsubscribe push, show "Your profile has been removed."
  and return to the sign-in screen; offline, nothing is deleted and the dialog says so.

**Roles and departments (5 roles, dependent dropdowns).** Same taxonomy in the PWA, the dashboard and the
server (`server/occupant-taxonomy.js`), which also validates every submission:

| Role | Department options |
|---|---|
| Student | CCS, CRT, CPT, Others |
| Faculty / Teaching Staff | CCS, CRT, CPT, Others |
| Non-Teaching Staff / Administrative | locked to Administrative / Non-Teaching Office |
| Security / Maintenance | locked to Security / Maintenance Department |
| Visitor / Guest | locked to Others |

Choosing **Others** (or the Visitor / Guest role) reveals a text box pre-filled with "Visitor / Guest",
focused and selected so one keystroke replaces it. It is stored as `Others: <text>`. Officer-issued
visitor passes are stored as `Others: Visitor`. The dashboard's Regular mode lists the 4 occupant roles;
visitors are added through the Visitor / Guest toggle instead (the PWA's Google sign-in and Edit Profile
still list all 5 roles).

**Dark mode.** Inputs, selects and open option lists use one dark surface (`#0F172A`, locked fields
`#1E293B`) with `#F8FAFC` text, including disabled (locked) selects and browser autofill.

## 9. Security & Privacy (implemented)

This layer sits on top of the core system. All of it is live in the code.

**3-Tier RBAC (role-based access control):**

| Tier | Role | Can do | Cannot do |
|---|---|---|---|
| 1 | **Super Admin** (IT) | technical settings, restart/calibrate/wifi, user management, audit log, retention purge, view everything | — |
| 2 | **Building / DRRMO Admin** | headcount + PII to respond, manage occupants/building/contacts, drill, all-clear, notify, telemetry | technical settings, restart firmware, manage users, audit log |
| 3 | **End-User** (occupant) | enroll via OLFU Google SSO or a single-use access code, edit own non-identity fields, mark self safe/help (device-token bound), see aggregate counts + own status, log out, self-erase own data | any admin route; others' PII; changing own name or ID |

Enforced **server-side** in `api.js` with a **deny-by-default gate** (`requiredRole`) over an
**exact-match** public allow-list (`PUBLIC` + GET-only `PUBLIC_GET`). Passwords are **scrypt-hashed**
(salt + hash, never plaintext); admin sessions are random tokens with an **8-hour expiry**; the
existing legacy admin login **auto-migrates to superadmin** on first login (no lockout).

**User Management GUI** (Settings, superadmin only): add / list / delete admin accounts, wired to
`GET/POST /api/auth/users` (POST is create-only; an existing username returns 409), `PUT /api/auth/users/:username` (role change and password reset for other staff; guards: not own role or password, not last superadmin) and `DELETE /api/auth/users/:username` (guards: not self, not last superadmin). Self-service: `PUT /api/auth/profile/password` (both roles; current password verified server-side; 5 failed attempts per 15 min per account returns 429; other sessions are signed out). `POST /api/auth/change` is retired (410).

**Occupant enrollment and identity verification (fixes Student ID hijacking).**
Before this change, `POST /api/pwa/register` accepted a typed Student ID and moved that ID to the
calling phone, so typing someone else's ID silently took over their profile and headcount identity.
Now a device token is bound only after identity is proven, and only by the server:

| Mode (`auth_mode` in `settings`) | Google SSO | Access codes | Use |
|---|---|---|---|
| `study` (default; also used if the value is missing or invalid) | refused server-side (403) | yes | live survey: no real PII (RDIC/IERC Option A) |
| `defense` | yes (researcher accounts) | yes | panel demonstration |
| `production` | yes | officer-issued | real deployment |

Switched by a Super Admin (`POST /api/admin/auth-mode`, audited) or on the server with
`node server/set-auth-mode.js <mode>`. No restart is needed.

- **`POST /api/pwa/auth/google`**: verifies the Google ID token signature, audience (`GOOGLE_CLIENT_ID`)
  and expiry (`google-auth-library`, with a built-in RS256 fallback so a missing package cannot stop the
  server), then requires `email_verified`, and both `hd` and the email domain to be on the `GOOGLE_ALLOWED_HD`
  allow-list (exact match: `fatima.edu.ph`, `student.fatima.edu.ph`); personal (no `hd`) or
  other-domain accounts get 403 `domain_not_allowed`. A Google account links one Student / Employee ID
  once; an ID already linked to another verified account returns 409 `id_taken`, and `SAFE-*` demo IDs
  and `VIS-*` visitor pass IDs cannot be linked. Stored: name from Google and an HMAC of the Google subject ID (`guser_<hmac>`); the
  email address is not stored. A verified owner replaces an unverified legacy registration of the same ID.
- **`POST /api/pwa/auth/claim`**: single-use access codes (`XXXX-XXXX`, ~39 bits, no look-alike
  characters; case and hyphen are ignored). Sign-in is checked only against an HMAC keyed with
  `CLAIM_PEPPER` (`claim_<hmac>`). A code already in use returns 409 on any other phone. Payload: `{ code, consent,
  device_token }`; consent is required (400 `consent_required`).
  - Officer-issued record (`added_by` set, not a seed): enrolls with code + consent only; the stored role,
    department, floor and contact number are kept and any fields sent by the phone are ignored.
  - Survey card (`seed: true`) on first use, or a record whose stored profile is invalid: 400
    `profile_required` (with the card alias) until the phone sends role, department and floor, which are
    then validated against the taxonomy. After the first enrollment (`consent_ts` set), re-entry needs
    code + consent only.
  - 100 demo codes for Tester 01 to Tester 100 come from `node tools/seed_occupants.js` (prints
    `visitor_cards.csv` + `visitor_cards.html` with QR codes, both git-ignored); `--cards` reprints the
    cards for the current codes without changing them.
- **Encrypted passcode storage (updated 2026-10-23).** So that staff can show or reprint a code, each claim
  also keeps a sealed copy, `code_enc`: AES-256-GCM with a 256-bit key derived from `CLAIM_PEPPER` by
  HKDF-SHA256 (`server/access-codes.js`: `sealCode` / `openCode`; format `v1:` + base64 of IV, auth tag and
  ciphertext). No plaintext code is stored on any occupant or claim record, so the database file alone
  never reveals a code; a copy that is tampered with or sealed under another pepper fails to open.
  Sign-in itself is unchanged (HMAC only).
  - Older seed runs left each demo card's code in plaintext on its occupant record. On every server start,
    `sealLegacyCodes()` checks each such code against its HMAC claim key, writes the sealed copy, and only
    then deletes the plaintext; a copy that does not match a claim under the current `CLAIM_PEPPER` is left
    untouched. Printed cards keep working. The server logs `[CODES] Sealed N legacy access code(s)`.
- **Passcode retrieval and re-issue** (Building Safety Officer and up, through the `/api/manage/*` rule in
  `requiredRole`; anonymous calls get 401):
  - `GET /api/manage/occupants/:id/code` returns `{ code, name, floor, student_id }` with
    `Cache-Control: no-store`. Refused with 409 `enrolled` once a phone is linked, 404 `no_code` for an
    account without a code (Google sign-in), and 410 `not_retrievable` for a code that has no sealed copy.
  - `POST /api/manage/occupants/:id/regenerate-code` deletes the old claim key (the old code stops working),
    issues a new random code, stores its HMAC claim with a sealed copy, points the occupant record at it,
    and returns `{ code }`. Refused with 409 for an enrolled account and 400 for a Google account.
  - Codes are never part of the occupant list: `GET /api/pwa/occupants`, which the dashboard polls and the
    CSV export uses, returns only `code_status` (`enrolled`, `unclaimed` or `none`). A code leaves the server
    only through the single-occupant endpoint above.
- **`POST /api/pwa/occupant`** (Building Safety Officer and up): creates an occupant and issues one code,
  returned once.
  - Regular (default): `{ name, student_id, contact_number, role, department, floor }`; `VIS-` IDs are
    reserved and rejected (400); an existing ID returns 409.
  - Visitor: `{ kind: "visitor", name, contact_number, floor }`; the server assigns `VIS-YYYY-NNN` and binds
    role Visitor / Guest and department `Others: Visitor` (role, department or ID sent by the client are
    ignored); name and floor are required, contact number is optional. The record is marked `visitor: true`.
- **`POST /api/pwa/register`** is now **edit-only**: identity comes from the caller's bound device token;
  a changed name or ID returns 403 `identity_locked`; it cannot create an occupant or move an ID.
- **`POST /api/pwa/auth/logout`** unbinds the caller's device token and every push token linked to it.
  The exact `fcm_token` the phone sends is also deleted, but only when it belongs to that phone or to no
  phone, so one caller cannot unsubscribe another occupant's device. Audited as `pwa.logout` (detail
  records whether a push token was removed).
- One occupant = one phone: binding a new phone revokes the previous token.
- **Session invalidation reasons (updated 2026-10-25).** Every revocation goes through
  `services/device.service.js` (`revokeToken`, `revokeOccupantTokens`), which also deletes the revoked
  phone's push tokens. Server-initiated revocations leave a PII-free note, `devrevoked_<token>` =
  `{ reason, at }`, deleted after 30 days. `GET /api/pwa/status` returns `reason` only when
  `registered` is false, and the phone opens `register.html?removed=<reason>`:

  | `reason` | Set by | Notice on the phone |
  |---|---|---|
  | `session_replaced` | the same account signing in on another device (`bindDevice`) | "You were signed in on another device. Please sign in again on this phone to continue receiving emergency headcount alerts." |
  | `removed_by_admin` | `DELETE /api/pwa/occupant/:id` only | "Your registration was removed by an administrator. Please sign in again to keep appearing in the emergency headcount." |
  | `reset_by_admin` | `POST /api/manage/occupants/:id/regenerate-code` | "Your access code was re-issued by the Building Safety Officer, so this phone was signed out. Sign in with the new code to stay active." |
  | `session_expired` | any token with no note (logout, erasure, unknown or expired) | "Your session has expired. Please sign in again to stay active." |

  Logout, self-erasure and switching accounts on the same phone store no note. The administrator
  message is shown only when the server returns `removed_by_admin`. Admin removal also revokes
  the occupant's access code and Google link; self-erasure releases the code and deletes the Google link.
- Every enrollment event is written to `audit_log` (`pwa.claim`, `pwa.claim.fail`,
  `pwa.claim.reuse-blocked`, `pwa.sso`, `pwa.sso.fail`, `pwa.sso.domain-rejected`, `pwa.sso.id-conflict`,
  `pwa.edit.identity-blocked`, `pwa.logout`, `occupant_self_erasure`, `auth.mode`, `occupant.add+code`,
  `occupant.add-visitor+code`). Passcode access is logged too: `occupant.code.view` (every time a code is
  shown, with the staff username, role and IP), `occupant.code.regenerate`, and `codes.seal-legacy` (system,
  at start-up).
- Residual risk: on the first Google sign-in the linked Student / Employee ID is still declared by the
  user. It is single-claim, tied to a verified OLFU account and audited, and disputes go to the Building
  Safety Officer (remove the occupant to unlink).
- `server/.env` needs `GOOGLE_CLIENT_ID`, `GOOGLE_ALLOWED_HD=fatima.edu.ph,student.fatima.edu.ph` and `CLAIM_PEPPER` (same value
  on the PC and the VM, or printed codes stop matching).

**Data Privacy Act (RA 10173) compliance:**
- **Consent + notice** at enrollment (`register.html`): a Data Privacy Notice whose first sentence states
  exactly what that path uses (access code: the details already on record for the card, meaning the name or
  alias, floor and optional contact number entered by the Building Safety Officer, or for a survey card the
  alias plus the role, department and floor the respondent chooses; the phone itself sends no name, ID,
  email or phone number. Google: name, ID, contact, role, department, floor, no email) + required consent
  checkbox; the server records `consent` and its own `consent_ts` timestamp (lawful-basis evidence).
- **Right to erasure** (Edit Profile → `POST /api/pwa/forget`, device-token authed): wipes the
  occupant's profile, headcount, device links (with every push token linked to them), Google link and
  this phone's FCM push token server-side,
  releases any access code, logs `occupant_self_erasure` in `audit_log`, and clears the device.
- **Storage limitation** — `purgeRetention()` auto-deletes headcount PII after **24 h**, raw
  `sensor_readings` after **30 d**, `earthquake_events` after **365 d** (on boot + every 6 h +
  manual `POST /api/admin/purge`). All-clear also wipes headcount immediately.
- **Accountability** — `audit_log` table records every state-changing admin action and PII read
  (timestamp, username, role, action, route, method, IP), including each passcode view and re-issue;
  viewable/exportable by superadmin via `GET /api/audit-log?format=csv`.
- **Security of access codes** — sealed at rest (AES-256-GCM, key derived from `CLAIM_PEPPER`), revealed
  only one at a time to an authenticated Building Safety Officer or Super Admin, never cached, never in
  the polled occupant list or its CSV export, and unavailable once the code is in use on a phone.

**PWA PII protection (data minimization):** `/api/pwa/status` is PII-free; the occupant view shows
only aggregate counts + the caller's own status. Personal contact details are visible only to
DRRMO/building responders, never occupant-to-occupant. Headcount identity is derived from the
registered **device token**, so one occupant cannot mark another person safe, and that token is issued
only after Google SSO or a single-use access code (no ID typing, no profile takeover).

**MQTT input validation** (`mqtt-client.js`): before any DB write or FCM, axis values must be finite
and within ±200 m/s²; `safe/alert/event` must be valid JSON with in-range numeric peaks + duration
(0–600 s) **or the fake quake is dropped — no insert, no mass push**; `safe/system/mode` must be one
of the four valid modes; `safe/alert/status` is clamped to `0|1`. This is the fake-quake / panic-DoS
defense.

**Known pending (optional, post-defense):** login/register rate-limiting, `sessionStorage` →
httpOnly-cookie hardening, and availability/SPOF mitigations (UPS, on-site fallback page, SMS gateway).

## 10. Infrastructure / Deploy

- **Azure for Students VM** (`safe-vm`, Ubuntu 24.04, Korea Central, IP 20.196.195.65). Repo at
  `~/SAFE-System`. Server runs under **PM2** (auto-start on reboot via systemd).
- **Cloudflare Tunnel** (outbound-only) → `localhost:8080`. This gives `safe-system.site` HTTPS
  **without opening any inbound port** on the Azure NSG — more secure.
- **Deploy = git-based:** edit on the PC (`C:\SAFE`) → `git push` → `git pull` on the VM. Static
  files (HTML/CSS/PWA) take effect immediately; **`server/api.js` and `server/mqtt-client.js` need
  `pm2 restart all`.** The VM has a read-only SSH deploy key to GitHub for the pull.
- Local Git remote: `github.com/<owner>/SAFE-System.git`, branch `main`.
- **Enrollment patch (Oct 2026):** after `git pull` on the VM, run `npm install` (adds
  `google-auth-library`) and add `GOOGLE_CLIENT_ID`, `GOOGLE_ALLOWED_HD`, `CLAIM_PEPPER` to `server/.env`
  (copy `CLAIM_PEPPER` from the PC), then `pm2 restart all`. Run `node tools/seed_occupants.js` on the machine
  whose database the survey uses, since the codes are stored there.

## 11. End-to-end: what happens during an earthquake

1. Shaking exceeds the threshold for 5 s → **ESP32 alarms** (siren + beacon + LCD).
2. ESP32 publishes the event + `mode=EARTHQUAKE` over MQTT.
3. Server logs it to the DB (after validation) and **pushes FCM to every registered phone**.
4. PWA **auto-opens the Alert page**, vibrates, "Take cover."
5. Occupants tap **I Am Safe / I Need Help** → reflected in real time in the admin **headcount**.
6. Admin sees who is safe, who needs help, and who is **unaccounted for**.
7. Admin issues **All Clear** → calm notification to everyone + headcount cleared.

Throughout, steps 1–2 work with no internet and no server; the cloud adds everything from step 3 on.
