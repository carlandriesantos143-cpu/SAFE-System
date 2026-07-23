// ============================================================
//  sensor_task.cpp  —  Core 1 (APP_CPU)
//
//  Execution model:
//    This task runs exclusively on Core 1, isolated from the
//    WiFi/MQTT stack on Core 0. It never blocks on network I/O.
//    All shared data is protected by g_state.mutex (StateLock).
//
//  ADXL345 interface:
//    Driven via raw Wire I2C calls against the register map
//    (ADXL345 Rev.G datasheet, Analog Devices).  No third-party
//    sensor library is used so the calibration math and scale
//    factors are fully transparent and auditable.
// ============================================================

#include "sensor_task.h"
#include "shared_state.h"
#include "config.h"

#include <Arduino.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

// ── LCD instance (I2C, owned exclusively by Core 1) ─────────────────────────
static LiquidCrystal_I2C lcd(LCD_I2C_ADDR, LCD_COLS, LCD_ROWS);

// ── Button debounce state ────────────────────────────────────────────────────
static bool     s_btn_red_prev   = HIGH;
static bool     s_btn_green_prev = HIGH;
static uint32_t s_btn_red_last   = 0;
static uint32_t s_btn_green_last = 0;

// ============================================================
//  ADXL345 Low-Level Driver
// ============================================================

static bool adxl_write_reg(uint8_t reg, uint8_t value) {
    Wire.beginTransmission(ADXL345_I2C_ADDR);
    Wire.write(reg);
    Wire.write(value);
    return (Wire.endTransmission() == 0);
}

static void adxl_init() {
    Wire.beginTransmission(ADXL345_I2C_ADDR);
    Wire.write(REG_DEVID);
    Wire.endTransmission(false);
    Wire.requestFrom((uint8_t)ADXL345_I2C_ADDR, (uint8_t)1, (uint8_t)true);
    uint8_t devid = Wire.available() ? Wire.read() : 0x00;

    if (devid != ADXL345_DEVID) {
        Serial.printf("[SENSOR] FAULT: ADXL345 DEVID=0x%02X (expected 0x%02X)\n",
                      devid, ADXL345_DEVID);
        Serial.println("[SENSOR] CHECK: SDA=GPIO21, SCL=GPIO22, VCC=3.3V, SDO→GND");
        lcd.clear();
        lcd.setCursor(0, 0); lcd.print("SENSOR FAULT");
        lcd.setCursor(0, 1); lcd.print("Check I2C wires");
        while (true) { vTaskDelay(pdMS_TO_TICKS(1000)); }
    }

    bool ok = true;
    ok &= adxl_write_reg(REG_DATA_FORMAT, ADXL345_DATA_FMT_VAL);
    ok &= adxl_write_reg(REG_BW_RATE,     ADXL345_BW_RATE_VAL);
    ok &= adxl_write_reg(REG_POWER_CTL,   ADXL345_POWER_CTL_VAL);

    if (!ok) {
        Serial.println("[SENSOR] FAULT: Register write failed (I2C bus error)");
        lcd.clear();
        lcd.setCursor(0, 0); lcd.print("I2C WRITE FAULT");
        lcd.setCursor(0, 1); lcd.print("Power-cycle MCU");
        while (true) { vTaskDelay(pdMS_TO_TICKS(1000)); }
    }

    vTaskDelay(pdMS_TO_TICKS(20));
    Serial.println("[SENSOR] ADXL345 OK — DEVID=0xE5, 100 Hz, ±2g full-res, 3.9 mg/LSB");
}

static void adxl_read_raw(int16_t& x, int16_t& y, int16_t& z) {
    Wire.beginTransmission(ADXL345_I2C_ADDR);
    Wire.write(REG_DATAX0);
    if (Wire.endTransmission(false) != 0) return;
    Wire.requestFrom((uint8_t)ADXL345_I2C_ADDR, (uint8_t)6, (uint8_t)true);
    if (Wire.available() < 6) return;

    uint8_t buf[6];
    for (int i = 0; i < 6; i++) buf[i] = Wire.read();

    x = (int16_t)((buf[1] << 8) | buf[0]);
    y = (int16_t)((buf[3] << 8) | buf[2]);
    z = (int16_t)((buf[5] << 8) | buf[4]);
}

// ============================================================
//  Relay Control
// ============================================================

static void relay_set(bool siren_on, bool beacon_on) {
    bool siren_out  = RELAY_ACTIVE_LOW ? !siren_on  : siren_on;
    bool beacon_out = RELAY_ACTIVE_LOW ? !beacon_on : beacon_on;
    digitalWrite(PIN_RELAY_SIREN,  siren_out);
    digitalWrite(PIN_RELAY_BEACON, beacon_out);
}

// ============================================================
//  Button Debouncing
// ============================================================

static bool button_pressed(uint8_t pin, bool& prev, uint32_t& last_ms) {
    bool cur = digitalRead(pin);
    uint32_t now = millis();
    bool edge = (prev == HIGH) && (cur == LOW) && ((now - last_ms) >= BTN_DEBOUNCE_MS);
    prev    = cur;
    last_ms = edge ? now : last_ms;
    return edge;
}

// ============================================================
//  Baseline Calibration
// ============================================================

static void run_calibration() {
    {
        StateLock lock(g_state);
        g_state.mode = SafeMode::CALIBRATING;
    }

    lcd.clear();
    lcd.setCursor(0, 0); lcd.print("Calibrating...");
    Serial.println("[SENSOR] Calibration started.");

    long sum_x = 0, sum_y = 0, sum_z = 0;

    for (int i = 0; i < CALIBRATION_SAMPLES; i++) {
        int16_t rx = 0, ry = 0, rz = 0;
        adxl_read_raw(rx, ry, rz);
        sum_x += rx;
        sum_y += ry;
        sum_z += rz;

        lcd.setCursor(0, 1);
        lcd.printf("Sample %3d / %3d", i + 1, CALIBRATION_SAMPLES);

        vTaskDelay(pdMS_TO_TICKS(SENSOR_POLL_MS));
    }

    int16_t bx = (int16_t)(sum_x / CALIBRATION_SAMPLES);
    int16_t by = (int16_t)(sum_y / CALIBRATION_SAMPLES);
    int16_t bz = (int16_t)(sum_z / CALIBRATION_SAMPLES);

    {
        StateLock lock(g_state);
        g_state.baseline_x = bx;
        g_state.baseline_y = by;
        g_state.baseline_z = bz;
        g_state.mode       = SafeMode::MONITORING;
    }

    Serial.printf("[SENSOR] Baseline set — X:%d  Y:%d  Z:%d (raw LSB)\n", bx, by, bz);

    lcd.clear();
    lcd.setCursor(0, 0); lcd.print("Calibrated OK");
    lcd.setCursor(0, 1); lcd.print("System Armed");
    vTaskDelay(pdMS_TO_TICKS(1500));
}

// ============================================================
//  sensor_task  (FreeRTOS entry point — Core 1)
// ============================================================

void sensor_task(void* pvParameters) {
    // ── Hardware Initialisation ──────────────────────────────────────────────
    Wire.begin(I2C_SDA_PIN, I2C_SCL_PIN);
    Wire.setClock(I2C_CLOCK_HZ);

    lcd.init();
    lcd.backlight();
    lcd.clear();
    lcd.setCursor(0, 0); lcd.print("SAFE  System v1");
    lcd.setCursor(0, 1); lcd.print("Initialising...");
    vTaskDelay(pdMS_TO_TICKS(1500));

    adxl_init();

    pinMode(PIN_BTN_RED,      INPUT_PULLUP);
    pinMode(PIN_BTN_GREEN,    INPUT_PULLUP);
    pinMode(PIN_RELAY_SIREN,  OUTPUT);
    pinMode(PIN_RELAY_BEACON, OUTPUT);
    relay_set(false, false);

    // ── Startup Menu ─────────────────────────────────────────────────────────
    {
        StateLock lock(g_state);
        g_state.mode = SafeMode::STARTUP;
    }
    lcd.clear();
    lcd.setCursor(0, 0); lcd.print("RED : Calibrate");
    lcd.setCursor(0, 1); lcd.print("GRN : Drill Sim");

    bool in_startup = true;
    while (in_startup) {
        bool red_hit   = button_pressed(PIN_BTN_RED,   s_btn_red_prev,   s_btn_red_last);
        bool green_hit = button_pressed(PIN_BTN_GREEN, s_btn_green_prev, s_btn_green_last);

        if (red_hit) {
            run_calibration();
            in_startup = false;
        } else if (green_hit) {
            StateLock lock(g_state);
            g_state.mode         = SafeMode::DRILL_MODE;
            g_state.drill_active = true;
            relay_set(true, true);
            lcd.clear();
            lcd.setCursor(0, 0); lcd.print("** DRILL MODE **");
            lcd.setCursor(0, 1); lcd.print("TAKE COVER!!!!");
            in_startup = false;
        }
        vTaskDelay(pdMS_TO_TICKS(20));
    }

    // ── Main Monitoring Loop ─────────────────────────────────────────────────
    uint32_t alert_start     = 0;
    uint32_t last_lcd_update = 0;
    uint32_t shake_start_ms  = 0;   // When sustained shaking began (0 = not shaking)
    uint32_t last_shake_ms   = 0;   // Last moment shaking was confirmed

    while (true) {
        uint32_t now = millis();

        // ── Poll MQTT command flags (set by MqttTask, Core 0) ────────────────
        bool do_calibrate    = false;
        bool do_drill_pending = false;
        bool do_drill_val    = false;

        {
            StateLock lock(g_state);
            if (g_state.cmd_calibrate) {
                g_state.cmd_calibrate = false;
                do_calibrate = true;
            }
            if (g_state.cmd_drill_pending) {
                g_state.cmd_drill_pending = false;
                do_drill_pending = true;
                do_drill_val = g_state.cmd_drill;
            }
        }

        if (do_calibrate) {
            relay_set(false, false);
            {
                StateLock lock(g_state);
                g_state.alert_active = false;
                g_state.drill_active = false;
            }
            run_calibration();
        }

        if (do_drill_pending) {
            if (do_drill_val) {
                relay_set(true, true);
                StateLock lock(g_state);
                g_state.mode         = SafeMode::DRILL_MODE;
                g_state.drill_active = true;
                lcd.clear();
                lcd.setCursor(0, 0); lcd.print("** DRILL MODE **");
                lcd.setCursor(0, 1); lcd.print("TAKE COVER!!!!");
            } else {
                relay_set(false, false);
                StateLock lock(g_state);
                g_state.mode         = SafeMode::MONITORING;
                g_state.drill_active = false;
            }
        }

        // ── Read current mode (minimal lock duration) ─────────────────────────
        SafeMode cur_mode;
        {
            StateLock lock(g_state);
            cur_mode = g_state.mode;
        }

        // ── Button handling ───────────────────────────────────────────────────
        bool red_hit   = button_pressed(PIN_BTN_RED,   s_btn_red_prev,   s_btn_red_last);
        bool green_hit = button_pressed(PIN_BTN_GREEN, s_btn_green_prev, s_btn_green_last);

        if (red_hit) {
            relay_set(false, false);
            {
                StateLock lock(g_state);
                g_state.alert_active = false;
                g_state.drill_active = false;
                g_state.mode         = SafeMode::CALIBRATING;
            }
            run_calibration();

            StateLock lock(g_state);
            cur_mode = g_state.mode;
        }

        if (green_hit) {
            if (cur_mode == SafeMode::MONITORING) {
                relay_set(true, true);
                StateLock lock(g_state);
                g_state.mode         = SafeMode::DRILL_MODE;
                g_state.drill_active = true;
                cur_mode             = SafeMode::DRILL_MODE;
                lcd.clear();
                lcd.setCursor(0, 0); lcd.print("** DRILL MODE **");
                lcd.setCursor(0, 1); lcd.print("TAKE COVER!!!!");
            } else if (cur_mode == SafeMode::DRILL_MODE) {
                relay_set(false, false);
                StateLock lock(g_state);
                g_state.mode         = SafeMode::MONITORING;
                g_state.drill_active = false;
                cur_mode             = SafeMode::MONITORING;
            }
        }

        // ── Sensor read + threshold detection ────────────────────────────────
        if (cur_mode == SafeMode::MONITORING || cur_mode == SafeMode::ALERT_ACTIVE) {

            int16_t rx = 0, ry = 0, rz = 0;
            adxl_read_raw(rx, ry, rz);

            int16_t bx, by, bz;
            float thr;
            {
                StateLock lock(g_state);
                bx  = g_state.baseline_x;
                by  = g_state.baseline_y;
                bz  = g_state.baseline_z;
                thr = g_state.threshold_ms2 > 0.0f ? g_state.threshold_ms2 : THRESHOLD_MS2;
            }

            int16_t dxr = rx - bx;
            int16_t dyr = ry - by;
            int16_t dzr = rz - bz;

            float dx_ms2 = dxr * SCALE_MS2_PER_LSB;
            float dy_ms2 = dyr * SCALE_MS2_PER_LSB;
            float dz_ms2 = dzr * SCALE_MS2_PER_LSB;

            // Use runtime-adjustable threshold from g_state
            bool exceeded = (fabsf(dx_ms2) >= thr ||
                             fabsf(dy_ms2) >= thr ||
                             fabsf(dz_ms2) >= thr);

            {
                StateLock lock(g_state);
                g_state.raw_x     = rx;
                g_state.raw_y     = ry;
                g_state.raw_z     = rz;
                g_state.dev_x_ms2 = dx_ms2;
                g_state.dev_y_ms2 = dy_ms2;
                g_state.dev_z_ms2 = dz_ms2;

                // ── Sustained-shaking detection (time-based) ──────────────
                // Alarm triggers ONLY if shaking persists for the full
                // sustained_shake_ms window. A single bump that stops
                // immediately will NOT trigger — the timer resets.
                uint32_t sustain_req = g_state.sustained_shake_ms > 0
                                       ? g_state.sustained_shake_ms : SUSTAINED_SHAKE_MS;

                if (g_state.mode == SafeMode::MONITORING) {
                    if (exceeded) {
                        if (shake_start_ms == 0) {
                            // Shaking just began — start the sustain timer
                            shake_start_ms = now;
                            Serial.println("[SENSOR] Shaking started — timing for sustained event...");
                        }
                        last_shake_ms = now;   // Mark last confirmed shake moment
                    } else {
                        // Below threshold — reset only if the dip exceeds tolerance
                        if (shake_start_ms != 0 && (now - last_shake_ms) > SHAKE_TOLERANCE_MS) {
                            shake_start_ms = 0;
                            Serial.println("[SENSOR] Shaking stopped before threshold — no alarm.");
                        }
                    }

                    // Trigger alarm only after sustained shaking for full duration
                    if (shake_start_ms != 0 && (now - shake_start_ms) >= sustain_req) {
                        shake_start_ms = 0;
                        g_state.mode               = SafeMode::ALERT_ACTIVE;
                        g_state.alert_active       = true;
                        g_state.alert_timestamp_ms = now;
                        g_state.event_count++;
                        alert_start = now;
                        g_state.peak_x = fabsf(dx_ms2);
                        g_state.peak_y = fabsf(dy_ms2);
                        g_state.peak_z = fabsf(dz_ms2);

                        Serial.printf("[SENSOR] EARTHQUAKE CONFIRMED — Event #%lu | "
                                      "Sustained %lu ms | dX=%.3f dY=%.3f dZ=%.3f m/s²\n",
                                      g_state.event_count, sustain_req, dx_ms2, dy_ms2, dz_ms2);

                        relay_set(true, true);
                    }
                }

                // Update peak during entire alert window
                if (g_state.mode == SafeMode::ALERT_ACTIVE) {
                    if (fabsf(dx_ms2) > g_state.peak_x) g_state.peak_x = fabsf(dx_ms2);
                    if (fabsf(dy_ms2) > g_state.peak_y) g_state.peak_y = fabsf(dy_ms2);
                    if (fabsf(dz_ms2) > g_state.peak_z) g_state.peak_z = fabsf(dz_ms2);
                }

                // Extend-if-shaking: reset auto-off timer while still exceeded
                if (g_state.mode == SafeMode::ALERT_ACTIVE && exceeded) {
                    alert_start = now;
                }
            }

            // ── Auto-deactivation ─────────────────────────────────────────────
            {
                StateLock lock(g_state);
                if (g_state.mode == SafeMode::ALERT_ACTIVE &&
                    (now - alert_start) >= g_state.alert_duration_ms)
                {
                    relay_set(false, false);
                    g_state.mode         = SafeMode::MONITORING;
                    g_state.alert_active = false;
                    Serial.println("[SENSOR] Alert auto-deactivated. Resuming monitoring.");
                }
            }
        }

        // ── LCD update (throttled) ────────────────────────────────────────────
        if ((now - last_lcd_update) >= LCD_REFRESH_MS) {
            last_lcd_update = now;

            SafeMode disp_mode;
            float dx, dy, dz;
            {
                StateLock lock(g_state);
                disp_mode = g_state.mode;
                dx = g_state.dev_x_ms2;
                dy = g_state.dev_y_ms2;
                dz = g_state.dev_z_ms2;
            }

            lcd.clear();
            switch (disp_mode) {
                case SafeMode::ALERT_ACTIVE:
                    lcd.setCursor(0, 0); lcd.print("EARTHQUAKE!!!!  ");
                    lcd.setCursor(0, 1); lcd.printf("X:%.1f Y:%.1f Z:%.1f", dx, dy, dz);
                    break;
                case SafeMode::DRILL_MODE:
                    lcd.setCursor(0, 0); lcd.print("** DRILL MODE **");
                    lcd.setCursor(0, 1); lcd.print("TAKE COVER!!!!");
                    break;
                case SafeMode::MONITORING:
                    lcd.setCursor(0, 0); lcd.print("Monitoring...   ");
                    lcd.setCursor(0, 1); lcd.printf("X:%.1f Y:%.1f Z:%.1f", dx, dy, dz);
                    break;
                case SafeMode::STARTUP:
                    lcd.setCursor(0, 0); lcd.print("SAFE System     ");
                    lcd.setCursor(0, 1); lcd.print("Starting up...  ");
                    break;
                default:
                    break;
            }
        }

        vTaskDelay(pdMS_TO_TICKS(SENSOR_POLL_MS));
    }
}