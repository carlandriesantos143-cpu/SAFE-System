#pragma once
// ============================================================
//  wifi_provision.h  —  WiFi Provisioning via Portal + NVS
//
//  Replaces hardcoded WIFI_SSID / WIFI_PASSWORD in config.h.
//
//  Flow:
//    1. On boot, check if RED button (GPIO14) is held → clear creds
//    2. WiFiManager tries saved WiFi credentials first
//    3. If no creds or connection fails → opens "SAFE-Setup" AP
//    4. User connects phone/laptop to "SAFE-Setup" (no password)
//    5. Browser opens at 192.168.4.1 → fill SSID, Password, Broker IP
//    6. ESP32 saves WiFi to internal flash, Broker IP to NVS
//    7. Reboots → connects directly, portal never opens again
//
//  Reset WiFi:  hold RED button (GPIO14) for 5s at boot
//               OR call wifi_clear_credentials() from code
// ============================================================

#include <Arduino.h>

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * @brief  Provision WiFi and retrieve the configured MQTT broker IP.
 *
 * Blocks until either:
 *   - WiFi connects successfully (returns true), or
 *   - Portal timeout elapses with no input (returns false).
 *
 * @param broker_ip_out  Output buffer for the broker IP string.
 * @param buf_len        Size of broker_ip_out (minimum 40 bytes).
 * @return true   WiFi connected; broker_ip_out is populated.
 * @return false  Portal timed out; local alerts still run on Core 1.
 */
bool wifi_provision(char* broker_ip_out, size_t buf_len);

/**
 * @brief  Erase all saved WiFi credentials and broker IP from flash.
 *         Triggers an ESP32 restart — portal will open on next boot.
 *         Call this if you need to switch to a different network.
 */
void wifi_clear_credentials();
