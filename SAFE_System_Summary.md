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

## 6. Backend (Node.js, on the cloud VM)

Two main files:

- **`server/api.js`** — HTTP server (port 8080). Serves the dashboard, the PWA, and
  **~40 REST endpoints** (`/api/overview`, `/api/events`, `/api/pwa/*`, `/api/manage/*`,
  `/api/cmd/*`, `/api/fcm/*`, `/api/auth/*`, `/api/audit-log`, `/api/admin/purge`). Auth is
  session-based for admins (`x-safe-token`) and device-token-based for occupants (`x-device-token`).
- **`server/mqtt-client.js`** — native MQTT ingest (this replaced Node-RED). Subscribes to the
  broker, parses sensor/event/mode/diagnostics, writes to SQLite, and triggers FCM.
  **60 s cooldown** for earthquake pushes (every event is still logged); **edge-triggered** for
  drills (one push per drill). Now also **validates every payload** before any DB write or FCM
  (see §9).

**Database: SQLite (`safe_data.db` at repo root).** Tables: `sensor_readings` (timestamped
X/Y/Z + mode), `earthquake_events` (peaks + duration), `audit_log` (admin/PII-access trail),
and `settings` (key-value store holding occupants `occupant_*`, headcount `headcount_*`,
device tokens `devtoken_*`, admin sessions `session_*`, FCM tokens, admin creds, config).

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

Installable web app (10 pages) at `safe-system.site/safe-alert/`. Flow:
**Register** (name, ID, contact #, role, department, floor — with a **privacy notice + consent**,
saved to the server) → **Home** → on a quake, **auto-navigates to the Alert page** (or via FCM
push) → occupant taps **"I Am Safe"** or **"I Need Help"** → reflected in the admin headcount.
Also has **Drill** mode, **Emergency** hotlines, **History**, **All Clear** (calm confirmation),
and **"Delete my data"** self-erasure (Home). Uses a service worker for background push even when
the app is closed.

## 9. Security & Privacy (implemented)

This layer sits on top of the core system. All of it is live in the code.

**3-Tier RBAC (role-based access control):**

| Tier | Role | Can do | Cannot do |
|---|---|---|---|
| 1 | **Super Admin** (IT) | technical settings, restart/calibrate/wifi, user management, audit log, retention purge, view everything | — |
| 2 | **Building / DRRMO Admin** | headcount + PII to respond, manage occupants/building/contacts, drill, all-clear, notify, telemetry | technical settings, restart firmware, manage users, audit log |
| 3 | **End-User** (occupant) | register, mark self safe/help (device-token bound), see aggregate counts + own status, self-erase own data | any admin route; others' PII |

Enforced **server-side** in `api.js` with a **deny-by-default gate** (`requiredRole`) over an
**exact-match** public allow-list (`PUBLIC` + GET-only `PUBLIC_GET`). Passwords are **scrypt-hashed**
(salt + hash, never plaintext); admin sessions are random tokens with an **8-hour expiry**; the
existing legacy admin login **auto-migrates to superadmin** on first login (no lockout).

**User Management GUI** (Settings, superadmin only): add / list / delete admin accounts, wired to
`GET/POST /api/auth/users` (POST is create-only; an existing username returns 409), `PUT /api/auth/users/:username` (role change and password reset for other staff; guards: not own role or password, not last superadmin) and `DELETE /api/auth/users/:username` (guards: not self, not last superadmin). Self-service: `PUT /api/auth/profile/password` (both roles; current password verified server-side; 5 failed attempts per 15 min per account returns 429; other sessions are signed out). `POST /api/auth/change` is retired (410).

**Data Privacy Act (RA 10173) compliance:**
- **Consent + notice** at registration (`register.html`): a Data Privacy Notice card + required
  consent checkbox; the register payload records `consent` + `consent_ts` (lawful-basis evidence).
- **Right to erasure** (`home.html` → `POST /api/pwa/forget`, device-token authed): wipes the
  occupant's profile, headcount, and token mapping server-side + clears the device.
- **Storage limitation** — `purgeRetention()` auto-deletes headcount PII after **24 h**, raw
  `sensor_readings` after **30 d**, `earthquake_events` after **365 d** (on boot + every 6 h +
  manual `POST /api/admin/purge`). All-clear also wipes headcount immediately.
- **Accountability** — `audit_log` table records every state-changing admin action and PII read
  (timestamp, username, role, action, route, method, IP); viewable/exportable by superadmin via
  `GET /api/audit-log?format=csv`.

**PWA PII protection (data minimization):** `/api/pwa/status` is PII-free; the occupant view shows
only aggregate counts + the caller's own status. Personal contact details are visible only to
DRRMO/building responders, never occupant-to-occupant. Headcount identity is derived from the
registered **device token**, so one occupant cannot mark another person safe (no spoofing).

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

## 11. End-to-end: what happens during an earthquake

1. Shaking exceeds the threshold for 5 s → **ESP32 alarms** (siren + beacon + LCD).
2. ESP32 publishes the event + `mode=EARTHQUAKE` over MQTT.
3. Server logs it to the DB (after validation) and **pushes FCM to every registered phone**.
4. PWA **auto-opens the Alert page**, vibrates, "Take cover."
5. Occupants tap **I Am Safe / I Need Help** → reflected in real time in the admin **headcount**.
6. Admin sees who is safe, who needs help, and who is **unaccounted for**.
7. Admin issues **All Clear** → calm notification to everyone + headcount cleared.

Throughout, steps 1–2 work with no internet and no server; the cloud adds everything from step 3 on.
