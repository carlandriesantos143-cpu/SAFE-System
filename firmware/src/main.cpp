// ============================================================
//  main.cpp  —  SAFE System Entry Point
//
//  Responsibilities of setup():
//    1. Initialise the shared-state mutex (MUST happen before
//       any task that accesses g_state is created).
//    2. Zero-initialise g_state fields.
//    3. Spawn SensorTask on Core 1 (APP_CPU).
//    4. Spawn MqttTask  on Core 0 (PRO_CPU).
//
//  loop() is intentionally idle — all execution is in tasks.
// ============================================================

#include <Arduino.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <freertos/semphr.h>

#include "config.h"
#include "shared_state.h"
#include "sensor_task.h"
#include "mqtt_task.h"

// ── Global shared state definition ───────────────────────────────────────────
// Declared extern in shared_state.h; defined (allocated) exactly once here.
SharedState g_state = {};

// ── setup() ──────────────────────────────────────────────────────────────────
void setup() {
    Serial.begin(115200);
    // Brief delay ensures serial monitor can attach before first log line
    delay(500);
    Serial.println("\n========================================");
    Serial.println("  SAFE — Smart Earthquake Response System");
    Serial.println("  Firmware v1.0 | ESP32 Dual-Core");
    Serial.println("========================================\n");

    // ── Initialise shared state ──────────────────────────────────────────
    g_state.mutex = xSemaphoreCreateMutex();
    configASSERT(g_state.mutex != nullptr);   // Halt if heap is too fragmented

    g_state.mode              = SafeMode::STARTUP;
    g_state.alert_active      = false;
    g_state.drill_active      = false;
    g_state.event_count       = 0;
    g_state.alert_timestamp_ms = 0;
    g_state.baseline_x = g_state.baseline_y = g_state.baseline_z = 0;
    g_state.raw_x      = g_state.raw_y      = g_state.raw_z      = 0;
    g_state.dev_x_ms2  = g_state.dev_y_ms2  = g_state.dev_z_ms2  = 0.0f;
    g_state.threshold_ms2     = THRESHOLD_MS2;
    g_state.confirm_samples   = 3;
    g_state.cmd_calibrate     = false;
    g_state.cmd_drill         = false;
    g_state.cmd_drill_pending = false;
    g_state.alert_duration_ms = ALERT_DURATION_MS;
    g_state.sustained_shake_ms = SUSTAINED_SHAKE_MS;

    Serial.printf("[MAIN] Free heap after state init: %u bytes\n",
                  ESP.getFreeHeap());

    // ── Spawn Core 1 Task — Sensor / Alert ──────────────────────────────
    BaseType_t sensor_rc = xTaskCreatePinnedToCore(
        sensor_task,             // Task function
        "SensorTask",            // Debug name
        SENSOR_TASK_STACK,       // Stack size (words, not bytes)
        nullptr,                 // No parameters needed
        SENSOR_TASK_PRIORITY,    // Priority 5 — highest; never pre-empted by MQTT
        nullptr,                 // No handle needed
        SENSOR_TASK_CORE         // Core 1 (APP_CPU)
    );
    configASSERT(sensor_rc == pdPASS);
    Serial.println("[MAIN] SensorTask spawned on Core 1.");

    // ── Spawn Core 0 Task — WiFi / MQTT ─────────────────────────────────
    BaseType_t mqtt_rc = xTaskCreatePinnedToCore(
        mqtt_task,
        "MqttTask",
        MQTT_TASK_STACK,
        nullptr,
        MQTT_TASK_PRIORITY,      // Priority 3 — below sensor; WiFi jitter won't affect alerts
        nullptr,
        MQTT_TASK_CORE           // Core 0 (PRO_CPU) — where WiFi stack lives
    );
    configASSERT(mqtt_rc == pdPASS);
    Serial.println("[MAIN] MqttTask spawned on Core 0.");

    Serial.println("[MAIN] Boot complete. Handing control to FreeRTOS scheduler.");
}

// ── loop() — intentionally idle ──────────────────────────────────────────────
// The Arduino loop() task runs on Core 1 at the lowest priority.
// Blocking it here prevents it from consuming stack or CPU cycles.
void loop() {
    vTaskDelay(portMAX_DELAY);
}
