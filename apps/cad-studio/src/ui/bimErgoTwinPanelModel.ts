import {
  clipElementsByStoreyElevation,
  detectBimMepClashes,
  evaluateDigitalTwinOverlay,
  evaluateRulaRebaScore,
  exportIfc43Snippet,
  getManikinAnthropometry,
  rebaseToFloatingOrigin,
  runEvServiceBayErgonomicsBenchmark,
  type BimClashReport,
  type DigitalTwinOverlayState,
  type EvServiceBayBenchmarkResult,
  type FloatingOriginFrame,
  type Ifc43Element,
  type IoTSensorBinding,
  type IoTTelemetrySample,
  type ManikinAnthropometry,
  type ManikinJointAnglesDeg,
  type ManikinPercentile,
  type RulaRebaResult,
} from '@barocss/cad-cae';

// ---------------------------------------------------------------------------
// BIM / IFC 4.3 Floating-Origin, Storey Clipping & MEP Clash Detection
// ---------------------------------------------------------------------------

export type BimPresetId = 'utm-factory-mep' | 'hospital-cleanroom-l2';

export interface BimProjectPreset {
  readonly id: BimPresetId;
  readonly label: string;
  readonly projectName: string;
  readonly elements: readonly Ifc43Element[];
  readonly defaultStoreyZMinMM: number;
  readonly defaultStoreyZMaxMM: number;
}

export const BIM_PROJECT_PRESETS: readonly BimProjectPreset[] = [
  {
    id: 'utm-factory-mep',
    label: 'UTM Georeferenced Plant Bay (500 km Origin)',
    projectName: 'Barocss_Plant_Bay_01',
    defaultStoreyZMinMM: 0,
    defaultStoreyZMaxMM: 4500,
    elements: [
      {
        globalId: 'BEAM_L1_01',
        ifcClass: 'IfcBeam',
        discipline: 'structural',
        storeyName: 'Level 01',
        worldMinMM: [500_000_000, 4_200_000_000, 3200],
        worldMaxMM: [500_012_000, 4_200_000_400, 3650],
      },
      {
        globalId: 'DUCT_HVAC_01',
        ifcClass: 'IfcDuctSegment',
        discipline: 'mep',
        storeyName: 'Level 01',
        worldMinMM: [500_005_000, 4_199_998_000, 3300],
        worldMaxMM: [500_005_600, 4_200_003_000, 3600],
      },
      {
        globalId: 'PIPE_CW_02',
        ifcClass: 'IfcPipeSegment',
        discipline: 'mep',
        storeyName: 'Level 01',
        worldMinMM: [500_008_000, 4_199_998_500, 2850],
        worldMaxMM: [500_008_150, 4_200_002_500, 3000],
      },
      {
        globalId: 'WALL_N_L1',
        ifcClass: 'IfcWall',
        discipline: 'architectural',
        storeyName: 'Level 01',
        worldMinMM: [500_000_000, 4_200_004_000, 0],
        worldMaxMM: [500_012_000, 4_200_004_250, 4000],
      },
      {
        globalId: 'SLAB_L2_01',
        ifcClass: 'IfcSlab',
        discipline: 'structural',
        storeyName: 'Level 02',
        worldMinMM: [500_000_000, 4_199_997_000, 4800],
        worldMaxMM: [500_012_000, 4_200_005_000, 5100],
      },
    ],
  },
  {
    id: 'hospital-cleanroom-l2',
    label: 'Cleanroom Mezzanine MEP Coordination',
    projectName: 'Cleanroom_Mezzanine_L2',
    defaultStoreyZMinMM: 3000,
    defaultStoreyZMaxMM: 7500,
    elements: [
      {
        globalId: 'COL_GRID_A1',
        ifcClass: 'IfcColumn',
        discipline: 'structural',
        storeyName: 'Level 02',
        worldMinMM: [350_002_000, 1_100_002_000, 3200],
        worldMaxMM: [350_002_450, 1_100_002_450, 7200],
      },
      {
        globalId: 'DUCT_HEPA_MAIN',
        ifcClass: 'IfcDuctSegment',
        discipline: 'mep',
        storeyName: 'Level 02',
        worldMinMM: [350_001_500, 1_100_002_100, 6100],
        worldMaxMM: [350_006_000, 1_100_002_700, 6550],
      },
      {
        globalId: 'PIPE_UPW_01',
        ifcClass: 'IfcPipeSegment',
        discipline: 'mep',
        storeyName: 'Level 02',
        worldMinMM: [350_003_200, 1_100_000_000, 5700],
        worldMaxMM: [350_003_320, 1_100_005_000, 5820],
      },
      {
        globalId: 'WALL_ISO5_WEST',
        ifcClass: 'IfcWall',
        discipline: 'architectural',
        storeyName: 'Level 02',
        worldMinMM: [350_000_000, 1_100_000_000, 3200],
        worldMaxMM: [350_000_200, 1_100_005_000, 7200],
      },
    ],
  },
];

export function getBimPreset(id: BimPresetId): BimProjectPreset {
  return BIM_PROJECT_PRESETS.find(p => p.id === id) ?? BIM_PROJECT_PRESETS[0];
}

export interface BimPanelEvaluation {
  readonly clippedElements: readonly Ifc43Element[];
  readonly floatingOrigin: FloatingOriginFrame;
  readonly clashReport: BimClashReport;
  readonly ifcSnippetLineCount: number;
  readonly ifcSnippetPreview: string;
}

export function evaluateBimPanel(
  preset: BimProjectPreset,
  zMinMM: number,
  zMaxMM: number,
  minPenetrationMM: number,
): BimPanelEvaluation {
  const clippedElements = clipElementsByStoreyElevation(preset.elements, zMinMM, zMaxMM);
  const floatingOrigin = rebaseToFloatingOrigin(clippedElements);
  const clashReport = detectBimMepClashes(clippedElements, minPenetrationMM);
  const snippet = exportIfc43Snippet(preset.projectName, clippedElements);
  const lines = snippet.split('\n');
  return {
    clippedElements,
    floatingOrigin,
    clashReport,
    ifcSnippetLineCount: lines.length,
    ifcSnippetPreview: lines.slice(0, 10).join('\n'),
  };
}

// ---------------------------------------------------------------------------
// Ergonomics Digital Human Model (Manikin, RULA/REBA & EV Service Bay)
// ---------------------------------------------------------------------------

export const MANIKIN_PERCENTILE_OPTIONS: readonly {
  readonly value: ManikinPercentile;
  readonly label: string;
}[] = [
  { value: '5th-female', label: '5th Percentile Female (1525 mm)' },
  { value: '50th-male', label: '50th Percentile Male (1755 mm)' },
  { value: '95th-male', label: '95th Percentile Male (1880 mm)' },
];

export interface ErgonomicsPanelEvaluation {
  readonly anthropometry: ManikinAnthropometry;
  readonly rulaReba: RulaRebaResult;
}

export function evaluateErgonomicsPanel(
  percentile: ManikinPercentile,
  angles: ManikinJointAnglesDeg,
  loadKg: number,
  staticHold: boolean,
): ErgonomicsPanelEvaluation {
  return {
    anthropometry: getManikinAnthropometry(percentile),
    rulaReba: evaluateRulaRebaScore(angles, { loadKg, staticHold }),
  };
}

export function runEvServiceBayBenchmarkPanel(): EvServiceBayBenchmarkResult {
  return runEvServiceBayErgonomicsBenchmark();
}

// ---------------------------------------------------------------------------
// Digital Twin Live IoT Telemetry Binding & WebGPU Sensor Overlay
// ---------------------------------------------------------------------------

export type DigitalTwinPresetId = 'cnc-spindle-twin' | 'ev-inverter-coldplate';

export interface DigitalTwinPreset {
  readonly id: DigitalTwinPresetId;
  readonly label: string;
  readonly bindings: readonly IoTSensorBinding[];
  readonly baseSamples: readonly IoTTelemetrySample[];
}

export const DIGITAL_TWIN_PRESETS: readonly DigitalTwinPreset[] = [
  {
    id: 'cnc-spindle-twin',
    label: '5-Axis CNC Spindle Thermal & Vibration Twin',
    bindings: [
      { sensorId: 'BRG_FRONT_T', faceTnpId: 'face:spindle_front', positionMM: [0, 0, 42], unit: 'C', minNormal: 20, maxNormal: 65 },
      { sensorId: 'BRG_REAR_T', faceTnpId: 'face:spindle_rear', positionMM: [0, 0, 210], unit: 'C', minNormal: 20, maxNormal: 60 },
      { sensorId: 'STATOR_VIB', faceTnpId: 'face:housing_od', positionMM: [58, 0, 120], unit: 'mm/s', minNormal: 0.1, maxNormal: 2.8 },
      { sensorId: 'COOLANT_P', faceTnpId: 'face:manifold_in', positionMM: [-45, 32, 160], unit: 'bar', minNormal: 2.5, maxNormal: 8.0 },
    ],
    baseSamples: [
      { sensorId: 'BRG_FRONT_T', value: 58.4, timestampMs: 1_700_000_000 },
      { sensorId: 'BRG_REAR_T', value: 49.2, timestampMs: 1_700_000_000 },
      { sensorId: 'STATOR_VIB', value: 1.45, timestampMs: 1_700_000_000 },
      { sensorId: 'COOLANT_P', value: 5.2, timestampMs: 1_700_000_000 },
    ],
  },
  {
    id: 'ev-inverter-coldplate',
    label: 'EV SiC Inverter Cold-Plate Telemetry Twin',
    bindings: [
      { sensorId: 'IGBT_U_TEMP', faceTnpId: 'face:phase_u_pad', positionMM: [45, 30, 12], unit: 'C', minNormal: 20, maxNormal: 95 },
      { sensorId: 'IGBT_V_TEMP', faceTnpId: 'face:phase_v_pad', positionMM: [110, 30, 12], unit: 'C', minNormal: 20, maxNormal: 95 },
      { sensorId: 'IGBT_W_TEMP', faceTnpId: 'face:phase_w_pad', positionMM: [175, 30, 12], unit: 'C', minNormal: 20, maxNormal: 95 },
      { sensorId: 'GLYCOL_DP', faceTnpId: 'face:port_out', positionMM: [210, 65, 8], unit: 'bar', minNormal: 0.2, maxNormal: 1.8 },
    ],
    baseSamples: [
      { sensorId: 'IGBT_U_TEMP', value: 82.0, timestampMs: 1_700_000_000 },
      { sensorId: 'IGBT_V_TEMP', value: 88.5, timestampMs: 1_700_000_000 },
      { sensorId: 'IGBT_W_TEMP', value: 84.0, timestampMs: 1_700_000_000 },
      { sensorId: 'GLYCOL_DP', value: 1.1, timestampMs: 1_700_000_000 },
    ],
  },
];

export function getDigitalTwinPreset(id: DigitalTwinPresetId): DigitalTwinPreset {
  return DIGITAL_TWIN_PRESETS.find(p => p.id === id) ?? DIGITAL_TWIN_PRESETS[0];
}

export interface DigitalTwinSensorRow {
  readonly sensorId: string;
  readonly unit: IoTSensorBinding['unit'];
  readonly value: number;
  readonly maxNormal: number;
  readonly heat01: number;
  readonly isAlert: boolean;
}

export interface DigitalTwinPanelEvaluation {
  readonly state: DigitalTwinOverlayState;
  readonly rows: readonly DigitalTwinSensorRow[];
}

export function evaluateDigitalTwinPanel(
  preset: DigitalTwinPreset,
  loadShiftPct: number,
): DigitalTwinPanelEvaluation {
  const scale = 1 + loadShiftPct / 100;
  const shiftedSamples: IoTTelemetrySample[] = preset.baseSamples.map(s => ({
    ...s,
    value: Number((s.value * scale).toFixed(2)),
  }));
  const state = evaluateDigitalTwinOverlay(preset.bindings, shiftedSamples);
  const alertSet = new Set(state.alertSensorIds);
  const rows: DigitalTwinSensorRow[] = preset.bindings.map((b, idx) => ({
    sensorId: b.sensorId,
    unit: b.unit,
    value: shiftedSamples[idx]?.value ?? b.minNormal,
    maxNormal: b.maxNormal,
    heat01: state.gpuUniformData[idx * 4 + 3] ?? 0,
    isAlert: alertSet.has(b.sensorId),
  }));
  return { state, rows };
}
