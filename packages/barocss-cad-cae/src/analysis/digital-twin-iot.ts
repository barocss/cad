// #1584: Digital Twin Live IoT Telemetry Binding & WebGPU Sensor Overlay Pack

export interface IoTSensorBinding {
  readonly sensorId: string;
  readonly faceTnpId: string;
  readonly positionMM: readonly [number, number, number];
  readonly unit: 'C' | 'MPa' | 'mm/s' | 'bar';
  readonly minNormal: number;
  readonly maxNormal: number;
}

export interface IoTTelemetrySample {
  readonly sensorId: string;
  readonly value: number;
  readonly timestampMs: number;
}

export interface DigitalTwinOverlayState {
  readonly sensorCount: number;
  readonly alertSensorIds: readonly string[];
  /** Packed Float32 uniform buffer `[x, y, z, normalizedHeat01]` per sensor for WebGPU overlay shader. */
  readonly gpuUniformData: Float32Array;
}

/**
 * Binds live IoT sensor readings to B-Rep face anchors, detects threshold anomalies,
 * and packs normalized `[x, y, z, heat01]` uniforms for WebGPU real-time heatmap overlays.
 */
export function evaluateDigitalTwinOverlay(
  bindings: readonly IoTSensorBinding[],
  latestSamples: readonly IoTTelemetrySample[],
): DigitalTwinOverlayState {
  const byId = new Map(latestSamples.map(s => [s.sensorId, s]));
  const gpuUniformData = new Float32Array(bindings.length * 4);
  const alertSensorIds: string[] = [];

  bindings.forEach((b, i) => {
    const sample = byId.get(b.sensorId);
    const val = sample !== undefined ? sample.value : b.minNormal;
    let norm: number;
    if (!Number.isFinite(val) || !Number.isFinite(b.minNormal) || !Number.isFinite(b.maxNormal)) {
      // Flag non-finite telemetry or binding thresholds as an alert and write a finite sentinel
      // heat value (1.0) so NaN/Infinity never poisons WebGPU uniform buffers (#5184).
      alertSensorIds.push(b.sensorId);
      norm = 1;
    } else {
      const span = Math.max(1e-6, b.maxNormal - b.minNormal);
      norm = Math.max(0, Math.min(1, (val - b.minNormal) / span));
      if (sample && (val < b.minNormal || val > b.maxNormal)) {
        alertSensorIds.push(b.sensorId);
      }
    }
    gpuUniformData[i * 4 + 0] = Number.isFinite(b.positionMM[0]) ? b.positionMM[0] : 0;
    gpuUniformData[i * 4 + 1] = Number.isFinite(b.positionMM[1]) ? b.positionMM[1] : 0;
    gpuUniformData[i * 4 + 2] = Number.isFinite(b.positionMM[2]) ? b.positionMM[2] : 0;
    gpuUniformData[i * 4 + 3] = norm;
  });

  return { sensorCount: bindings.length, alertSensorIds, gpuUniformData };
}
