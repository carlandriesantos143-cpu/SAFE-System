#pragma once
// ============================================================
//  sensor_task.h  —  Core 1 Task Declaration
//  Owns: ADXL345 polling, baseline calibration, threshold
//        detection, relay control, LCD, button debouncing.
// ============================================================

// FreeRTOS task entry point — passed to xTaskCreatePinnedToCore()
void sensor_task(void* pvParameters);
