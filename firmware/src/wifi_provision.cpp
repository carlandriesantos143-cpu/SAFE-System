// ============================================================
//  wifi_provision.cpp  —  Core 0 (PRO_CPU), called once at boot
//
//  Libraries used:
//    - WiFiManager (tzapu)  : AP portal + credential management
//    - Preferences          : NVS storage for broker IP
//
//  WiFi credentials (SSID + password) are managed entirely by
//  WiFiManager and stored in ESP32's internal flash partition.
//  The MQTT broker IP is stored separately in NVS under the
//  "safe_cfg" namespace so it survives firmware updates.
// ============================================================

#include "wifi_provision.h"
#include "config.h"

#include <WiFiManager.h>    // tzapu/WiFiManager
#include <Preferences.h>    // Built-in ESP32 NVS wrapper
#include <Arduino.h>

// ── NVS namespace + key ──────────────────────────────────────────────────────
#define NVS_NAMESPACE       "safe_cfg"
#define NVS_KEY_BROKER      "broker_ip"

// ── Portal settings ──────────────────────────────────────────────────────────
#define PORTAL_AP_NAME      "SAFE-Setup"    // Hotspot name user connects to
#define PORTAL_AP_PASS      nullptr         // Open network — no password needed
#define PORTAL_TIMEOUT_S    180             // 3 minutes; 0 = never timeout
#define WIFI_CONNECT_TIMEOUT_S  15          // Per-attempt connection timeout

// ── Internal helpers ─────────────────────────────────────────────────────────

static Preferences s_prefs;

// Read saved broker IP from NVS. Returns MQTT_BROKER_IP from config.h
// as the default if nothing has been saved yet.
static String nvs_read_broker() {
    s_prefs.begin(NVS_NAMESPACE, /*readOnly=*/true);
    String ip = s_prefs.getString(NVS_KEY_BROKER, MQTT_BROKER_IP);
    s_prefs.end();
    return ip;
}

// Persist broker IP to NVS.
static void nvs_write_broker(const char* ip) {
    s_prefs.begin(NVS_NAMESPACE, /*readOnly=*/false);
    s_prefs.putString(NVS_KEY_BROKER, ip);
    s_prefs.end();
}

// ── Red-button credential reset check ────────────────────────────────────────
// Called once at the very start of wifi_provision().
// If the user holds GPIO14 (RED button, INPUT_PULLUP → LOW when pressed)
// for RESET_HOLD_MS milliseconds, credentials are wiped and ESP32 restarts.

#define RESET_HOLD_MS   5000   // 5-second hold to trigger reset

static void check_reset_button() {
    // Button is INPUT_PULLUP → LOW = pressed
    if (digitalRead(PIN_BTN_RED) != LOW) return;   // Not held, skip

    Serial.println("[PROVISION] RED button held — hold 5s to reset WiFi...");

    uint32_t start = millis();
    while (digitalRead(PIN_BTN_RED) == LOW) {
        if ((millis() - start) >= RESET_HOLD_MS) {
            Serial.println("[PROVISION] Resetting WiFi credentials...");
            wifi_clear_credentials();   // Does not return — triggers restart
        }
        delay(100);
    }
    // Button released before 5s — abort reset, continue normal boot
    Serial.println("[PROVISION] Reset cancelled (button released early).");
}

// ── Public: wifi_clear_credentials ───────────────────────────────────────────

void wifi_clear_credentials() {
    // Erase WiFiManager's internal flash storage (SSID + password)
    WiFiManager wm;
    wm.resetSettings();

    // Erase our NVS namespace (broker IP)
    s_prefs.begin(NVS_NAMESPACE, false);
    s_prefs.clear();
    s_prefs.end();

    Serial.println("[PROVISION] All credentials cleared. Restarting in 2s...");
    delay(2000);
    ESP.restart();   // Portal opens on next boot
}

// ── Public: wifi_provision ────────────────────────────────────────────────────

bool wifi_provision(char* broker_ip_out, size_t buf_len) {
    // ── 1. Red button hold check (must happen before WiFiManager init) ────
    pinMode(PIN_BTN_RED, INPUT_PULLUP);
    check_reset_button();

    // ── 2. Load previously saved broker IP as default for the portal ──────
    nvs_write_broker(MQTT_BROKER_IP); // force update NVS to config.h value
    String saved_broker = nvs_read_broker();
    Serial.printf("[PROVISION] Saved broker IP: %s\n", saved_broker.c_str());

    // ── 3. Build custom portal field for broker IP ─────────────────────────
    //   WiFiManagerParameter(id, label, default, maxLength)
    WiFiManagerParameter param_broker(
        "broker_ip",
        "MQTT Broker IP (your laptop IP)",
        saved_broker.c_str(),
        40
    );

    // ── 4. Configure WiFiManager ───────────────────────────────────────────
    WiFiManager wm;
    wm.addParameter(&param_broker);

    // Cosmetic: page title shown in the portal browser tab
    wm.setTitle("SAFE System — Network Setup");

    // How long the portal stays open waiting for user input.
    // After timeout, ESP32 continues in offline mode (Core 1 still detects quakes).
    wm.setConfigPortalTimeout(PORTAL_TIMEOUT_S);

    // How long to wait when attempting to join a known AP
    wm.setConnectTimeout(WIFI_CONNECT_TIMEOUT_S);

    // Callback: runs when portal opens so user knows to connect to "SAFE-Setup"
    wm.setAPCallback([](WiFiManager* wm) {
        Serial.println("\n[PROVISION] ╔══════════════════════════════════════╗");
        Serial.println("[PROVISION] ║  WiFi not configured — portal open   ║");
        Serial.println("[PROVISION] ║                                      ║");
        Serial.println("[PROVISION] ║  1. Connect to WiFi: SAFE-Setup      ║");
        Serial.println("[PROVISION] ║  2. Open browser → 192.168.4.1       ║");
        Serial.println("[PROVISION] ║  3. Enter SSID, Password, Broker IP  ║");
        Serial.println("[PROVISION] ║  4. Click Save — ESP32 will reboot   ║");
        Serial.println("[PROVISION] ╚══════════════════════════════════════╝\n");
    });

    // Callback: runs when user submits the portal form
    wm.setSaveConfigCallback([]() {
        Serial.println("[PROVISION] Portal form submitted — saving config...");
    });

    // ── 5. autoConnect: tries saved creds first, portal if needed ─────────
    Serial.println("[PROVISION] Attempting WiFi connection...");
    bool connected = wm.autoConnect(PORTAL_AP_NAME, PORTAL_AP_PASS);

    if (!connected) {
        // Portal timed out without user input (or connection failed after portal)
        Serial.println("[PROVISION] WiFi not connected — offline mode.");
        Serial.println("[PROVISION] Local earthquake detection still active (Core 1).");
        // Return config.h fallback so caller has a valid string
        strncpy(broker_ip_out, MQTT_BROKER_IP, buf_len - 1);
        broker_ip_out[buf_len - 1] = '\0';
        return false;
    }

    // ── 6. Save broker IP to NVS ──────────────────────────────────────────
    const char* new_broker = param_broker.getValue();

    // Only overwrite NVS if user actually typed something in the portal.
    // If they connected via saved creds (portal never opened), getValue()
    // returns the default string we pre-filled — which is already correct.
    nvs_write_broker(new_broker);

    strncpy(broker_ip_out, new_broker, buf_len - 1);
    broker_ip_out[buf_len - 1] = '\0';

    Serial.printf("[PROVISION] WiFi connected. IP: %s\n",
                  WiFi.localIP().toString().c_str());
    Serial.printf("[PROVISION] MQTT broker: %s:%d\n",
                  broker_ip_out, MQTT_BROKER_PORT);

    return true;
}
