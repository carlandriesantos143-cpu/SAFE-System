#pragma once
// ============================================================
//  shared_state.h
//  Single source of truth for all data shared between
//  Core 1 (SensorTask, writer) and Core 0 (MqttTask, reader).
//
//  RULE: Never read or write any field without first acquiring
//        g_state.mutex.  Use StateLock for RAII safety.
// ============================================================

#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <stdint.h>

// ── Operating mode enum ──────────────────────────────────────────────────────
enum class SafeMode : uint8_t {
    STARTUP     = 0,
    CALIBRATING = 1,
    MONITORING  = 2,
    ALERT_ACTIVE = 3,
    DRILL_MODE  = 4
};

// ── Shared data block ────────────────────────────────────────────────────────
struct SharedState {
    // ── Live sensor readings (updated at SENSOR_POLL_MS by Core 1) ─────────
    int16_t raw_x;
    int16_t raw_y;
    int16_t raw_z;

    // ── Axis deviations from calibrated baseline (m/s²) ────────────────────
    float   dev_x_ms2;
    float   dev_y_ms2;
    float   dev_z_ms2;

    // ── Calibration baselines (raw LSB counts, set once per calibration) ───
    int16_t baseline_x;
    int16_t baseline_y;
    int16_t baseline_z;

    // ── System mode & alert flags ───────────────────────────────────────────
    SafeMode mode;
    bool     alert_active;
    bool     drill_active;
    uint32_t alert_timestamp_ms;
    uint32_t event_count;

    // ── Runtime-adjustable parameters (via MQTT cmd) ────────────────────────
    float    threshold_ms2;
    int      confirm_samples;
    uint32_t alert_duration_ms;
    uint32_t sustained_shake_ms;   // How long shaking must persist before alarm
    float    peak_x;
    float    peak_y;
    float    peak_z;

    // ── Inter-task command flags (set by MqttTask, cleared by SensorTask) ───
    bool     cmd_calibrate;
    bool     cmd_drill;
    bool     cmd_drill_pending;       // Cumulative earthquake event counter

    // ── Inter-task synchronisation ──────────────────────────────────────────
    SemaphoreHandle_t mutex;     // Binary mutex — init in main.cpp BEFORE task spawn
};

// Global singleton — defined in main.cpp, declared here for all translation units
extern SharedState g_state;

// ── RAII mutex guard ─────────────────────────────────────────────────────────
// Usage:
//   {
//     StateLock lock(g_state);   // Mutex taken
//     g_state.dev_x_ms2 = ...;  // Safe access
//   }                            // Mutex released automatically
struct StateLock {
    explicit StateLock(SharedState& s) : _s(s) {
        xSemaphoreTake(_s.mutex, portMAX_DELAY);
    }
    ~StateLock() {
        xSemaphoreGive(_s.mutex);
    }
    // Non-copyable
    StateLock(const StateLock&) = delete;
    StateLock& operator=(const StateLock&) = delete;
private:
    SharedState& _s;
};
