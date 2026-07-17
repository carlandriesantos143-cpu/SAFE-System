#pragma once
// ============================================================
//  mqtt_task.h  —  Core 0 Task Declaration
//  Owns: WiFi connection, MQTT broker connection/reconnect,
//        sensor data publishing, heartbeat.
//  Never blocks Core 1's alert path.
// ============================================================

void mqtt_task(void* pvParameters);
