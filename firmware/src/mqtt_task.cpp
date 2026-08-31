// ============================================================
//  mqtt_task.cpp  —  Core 0 (PRO_CPU)
//
//  Design contract:
//    - This task MAY block on WiFi/MQTT I/O.
//    - It NEVER writes to hardware peripherals (relays, LCD).
//    - It reads g_state under mutex and publishes a snapshot.
//    - If the broker is unreachable, local alerts (Core 1) are
//      unaffected — exactly as per the scope & limitations.
//
//  WiFi change (v1.1):
//    Replaced manual wifi_connect() + hardcoded WIFI_SSID/PASS
//    with wifi_provision() — credentials are entered once via a
//    browser portal and stored in flash.  No reflash required
//    when moving to a different network.
// ============================================================

#include "mqtt_task.h"
#include "shared_state.h"
#include "config.h"
#include "wifi_provision.h"   // ← replaces hardcoded WiFi connect

#include <Arduino.h>
#include <WiFi.h>
#include <PubSubClient.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

// ── PubSubClient instances (owned by Core 0) ─────────────────────────────────
#include <WiFiClientSecure.h>
static WiFiClientSecure s_wifi_client;
static PubSubClient     s_mqtt(s_wifi_client);

// ── Runtime broker IP (set once by wifi_provision, used by reconnect logic) ──
static char s_broker_ip[40] = {0};   // filled during task init

// ── WiFi watchdog ─────────────────────────────────────────────────────────────
// Called periodically in the main loop. If WiFi drops, try to reconnect.
// wifi_provision() already handled the initial connection; here we just
// call WiFi.reconnect() which uses the credentials already in flash.

static void wifi_watchdog() {
    if (WiFi.status() == WL_CONNECTED) return;

    Serial.println("[MQTT] WiFi lost — reconnecting...");
    WiFi.reconnect();

    uint32_t start = millis();
    while (WiFi.status() != WL_CONNECTED &&
           (millis() - start) < WIFI_CONNECT_TIMEOUT_MS) {
        vTaskDelay(pdMS_TO_TICKS(500));
        Serial.print(".");
    }
    Serial.println();

    if (WiFi.status() == WL_CONNECTED) {
        Serial.printf("[MQTT] Reconnected. IP: %s\n",
                      WiFi.localIP().toString().c_str());
    } else {
        Serial.println("[MQTT] Reconnect failed. Local alerts still active.");
    }
}

// ── MQTT management ──────────────────────────────────────────────────────────

// MQTT subscription callback — handles remote commands from dashboard
static void mqtt_callback(char* topic, byte* payload, unsigned int length) {
    char msg[length + 1];
    memcpy(msg, payload, length);
    msg[length] = '\0';
    Serial.printf("[MQTT] Received [%s]: %s\n", topic, msg);

    // ── Calibrate ────────────────────────────────────────────────
    if (strcmp(topic, "safe/cmd/calibrate") == 0) {
        StateLock lock(g_state);
        g_state.cmd_calibrate = true;
    }

    // ── Drill ────────────────────────────────────────────────────
    else if (strcmp(topic, "safe/cmd/drill") == 0) {
        StateLock lock(g_state);
        g_state.cmd_drill = (strcmp(msg, "1") == 0);
        g_state.cmd_drill_pending = true;
    }

    // ── Threshold ────────────────────────────────────────────────
    else if (strcmp(topic, "safe/cmd/threshold") == 0) {
        float val = atof(msg);
        if (val >= 0.1f && val <= 20.0f) {
            StateLock lock(g_state);
            g_state.threshold_ms2 = val;
            Serial.printf("[MQTT] Threshold updated → %.3f m/s²\n", val);
        }
    }

    // ── Sustained shake duration ─────────────────────────────────
    else if (strcmp(topic, "safe/cmd/sustained_shake") == 0) {
        int val = atoi(msg);
        if (val >= 1 && val <= 30) {
            StateLock lock(g_state);
            g_state.sustained_shake_ms = val * 1000;
            Serial.printf("[MQTT] Sustained-shake duration updated → %d s\n", val);
        }
    }

    // -- Confirm samples (consecutive frames to confirm an alert) --
    else if (strcmp(topic, "safe/cmd/confirm_samples") == 0) {
        int val = atoi(msg);
        if (val >= 1 && val <= 20) {
            StateLock lock(g_state);
            g_state.confirm_samples = val;
            Serial.printf("[MQTT] Confirm samples updated → %d\n", val);
        }
    }

    // -- Alert duration (dashboard sends SECONDS -> store as ms) --
    else if (strcmp(topic, "safe/cmd/alert_duration") == 0) {
        int val = atoi(msg);
        if (val >= 1 && val <= 60) {
            StateLock lock(g_state);
            g_state.alert_duration_ms = (uint32_t)val * 1000;
            Serial.printf("[MQTT] Alert duration updated → %d s\n", val);
        }
    }

    // ── Restart ──────────────────────────────────────────────────
    else if (strcmp(topic, "safe/cmd/restart") == 0) {
        Serial.println("[MQTT] Restart command received — rebooting in 1s...");
        vTaskDelay(pdMS_TO_TICKS(1000));
        ESP.restart();
    }

    // ── WiFi Reset ───────────────────────────────────────────────
    else if (strcmp(topic, "safe/cmd/wifi_reset") == 0) {
        Serial.println("[MQTT] WiFi reset command received — clearing credentials...");
        vTaskDelay(pdMS_TO_TICKS(1000));
        wifi_clear_credentials();
    }
}

// Non-blocking reconnect attempt. Returns true if connected.
static bool mqtt_ensure_connected() {
    if (s_mqtt.connected()) return true;
    if (WiFi.status() != WL_CONNECTED) return false;

    Serial.printf("[MQTT] Connecting to broker %s:%d …\n",
                  s_broker_ip, MQTT_BROKER_PORT);

    // Last-Will Testament: if ESP32 disconnects ungracefully, broker publishes "OFFLINE"
    bool ok = s_mqtt.connect(
        MQTT_CLIENT_ID,
        MQTT_USER, MQTT_PASSWORD,
        TOPIC_HEARTBEAT, 0, true, "OFFLINE"
    );

    if (ok) {
        s_mqtt.publish(TOPIC_HEARTBEAT, "ONLINE", true);  // retained
        s_mqtt.subscribe("safe/cmd/#");
        Serial.println("[MQTT] Broker connected.");
    } else {
        Serial.printf("[MQTT] Broker error: rc=%d\n", s_mqtt.state());
    }
    return ok;
}

// ── Publish helpers ──────────────────────────────────────────────────────────

static void publish_float(const char* topic, float value) {
    char buf[16];
    snprintf(buf, sizeof(buf), "%.4f", value);
    s_mqtt.publish(topic, buf, false);
}

// Publish full system state snapshot to the dashboard
static void publish_snapshot(const SharedState& snap) {
    if (!s_mqtt.connected()) return;

    // Axis deviations (m/s²)
    publish_float(TOPIC_AXIS_X, snap.dev_x_ms2);
    publish_float(TOPIC_AXIS_Y, snap.dev_y_ms2);
    publish_float(TOPIC_AXIS_Z, snap.dev_z_ms2);

    // Alert flag
    s_mqtt.publish(TOPIC_ALERT, snap.alert_active ? "1" : "0", false);

    // System mode string
    const char* mode_str = "MONITORING";
    switch (snap.mode) {
        case SafeMode::CALIBRATING:  mode_str = "CALIBRATING";  break;
        case SafeMode::ALERT_ACTIVE: mode_str = "EARTHQUAKE";   break;
        case SafeMode::DRILL_MODE:   mode_str = "DRILL";         break;
        case SafeMode::STARTUP:      mode_str = "STARTUP";       break;
        default:                     mode_str = "MONITORING";    break;
    }
    s_mqtt.publish(TOPIC_MODE, mode_str, false);

    // Earthquake event record (published only when a new event is detected)
    static uint32_t last_event_count = 0;
    if (snap.event_count != last_event_count) {
        last_event_count = snap.event_count;
        char event_json[192];
        snprintf(event_json, sizeof(event_json),
                 "{\"event\":%lu,\"x\":%.3f,\"y\":%.3f,\"z\":%.3f,\"peak_x\":%.3f,\"peak_y\":%.3f,\"peak_z\":%.3f,\"ts\":%lu}",
                 snap.event_count,
                 snap.dev_x_ms2, snap.dev_y_ms2, snap.dev_z_ms2,
                 snap.peak_x, snap.peak_y, snap.peak_z,
                 snap.alert_timestamp_ms);
        s_mqtt.publish(TOPIC_EVENT, event_json, false);
        Serial.printf("[MQTT] Event published: %s\n", event_json);
    }
}

// ============================================================
//  mqtt_task  (FreeRTOS entry point — Core 0)
// ============================================================

void mqtt_task(void* pvParameters) {
    // Give Core 1 (sensor init + LCD + ADXL345) a head start before
    // WiFi radio bring-up stresses the shared I2C bus clock domain.
    vTaskDelay(pdMS_TO_TICKS(2000));

    // ── WiFi Provisioning (replaces old wifi_connect()) ───────────────────
    // Blocks here until connected OR portal times out.
    // s_broker_ip is populated from NVS (or config.h default on first boot).
    bool wifi_ok = wifi_provision(s_broker_ip, sizeof(s_broker_ip));

    if (!wifi_ok) {
        // Portal timed out — run in offline mode.
        // Core 1 (sensor_task) continues detecting earthquakes unaffected.
        Serial.println("[MQTT] Offline mode — MQTT disabled. Retrying in 60s...");
        // Retry loop: check every 60s if WiFi credentials appear
        while (true) {
            vTaskDelay(pdMS_TO_TICKS(60000));
            if (WiFi.status() == WL_CONNECTED) break;  // Reconnected somehow
        }
    }

    // ── MQTT client setup ─────────────────────────────────────────────────
    // Use runtime s_broker_ip (from NVS), NOT the hardcoded MQTT_BROKER_IP
    s_wifi_client.setInsecure();
    s_mqtt.setServer(MQTT_BROKER_IP, MQTT_BROKER_PORT);
    s_mqtt.setKeepAlive(MQTT_KEEPALIVE_S);
    s_mqtt.setCallback(mqtt_callback);
    s_mqtt.setBufferSize(512);   // Needed for JSON event payloads

    uint32_t last_sensor_pub  = 0;
    uint32_t last_heartbeat   = 0;
    uint32_t last_reconnect   = 0;
    uint32_t last_wifi_check  = 0;

    while (true) {
        uint32_t now = millis();

        // ── WiFi watchdog (check every 10s) ──────────────────────────────
        if ((now - last_wifi_check) >= 10000) {
            last_wifi_check = now;
            wifi_watchdog();
        }

        // ── MQTT reconnect (rate-limited) ─────────────────────────────────
        if (!s_mqtt.connected()) {
            if ((now - last_reconnect) >= MQTT_RECONNECT_MS) {
                last_reconnect = now;
                mqtt_ensure_connected();
            }
            vTaskDelay(pdMS_TO_TICKS(100));
            continue;
        }

        // ── MQTT client loop ──────────────────────────────────────────────
        s_mqtt.loop();

        // ── Sensor data publish (5 Hz) ────────────────────────────────────
        if ((now - last_sensor_pub) >= MQTT_PUBLISH_MS) {
            last_sensor_pub = now;

            SharedState snap;
            {
                StateLock lock(g_state);
                snap = g_state;
            }
            publish_snapshot(snap);
        }

        // ── Heartbeat (0.2 Hz) ────────────────────────────────────────────
        if ((now - last_heartbeat) >= HEARTBEAT_MS) {
            last_heartbeat = now;
            char buf[16];
            snprintf(buf, sizeof(buf), "%lu", now / 1000UL);
            s_mqtt.publish(TOPIC_HEARTBEAT, buf, false);
        }

        vTaskDelay(pdMS_TO_TICKS(10));
    }
}
