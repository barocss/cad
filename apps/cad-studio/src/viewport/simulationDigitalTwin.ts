import {
  DigitalTwinRuntime,
  evaluateTwinThermalRgb,
  resolveTwinAnchor,
  type TwinAnchorResolution,
  type TwinTelemetryBinding,
  type TwinTelemetryPacket,
} from '@barocss/gpu';
import type { SimulationTelemetryBindingDoc } from '@barocss/cad-model/doc';
import type { BodyResult, DisplayFace, DisplayMesh, Vec3 } from '@barocss/cad-model/engine';
import type { ScalarMap } from './scalarMaps';
import type { AnalysisTriangleMesh } from './thicknessAnalysis';
import { resolveSimulationFace } from './simulationFea';

export interface TwinChannelFrameReadout {
  readonly channelId: string;
  readonly label: string;
  readonly faceName: string;
  readonly value: number;
  readonly unit: string;
  readonly normalized: number;
  readonly severity: 'normal' | 'warning' | 'critical';
  readonly colorHex: string;
  readonly centroid: Vec3;
}

export interface StudioDigitalTwinReplayFrame {
  readonly index: number;
  readonly elapsedSec: number;
  readonly timestampMs: number;
  readonly channels: readonly TwinChannelFrameReadout[];
  readonly maxTempC: number;
  readonly hasAnomaly: boolean;
}

export interface StudioDigitalTwinSession {
  readonly bodyKey: string;
  readonly frames: readonly StudioDigitalTwinReplayFrame[];
  readonly anchorResolutions: readonly { readonly id: string; readonly resolvedEntityId: string | null; readonly strategy: TwinAnchorResolution['strategy'] }[];
  readonly anomalyCount: number;
  readonly packetsIngested: number;
  readonly sparklinePoints: string;
  readonly refinedMesh: AnalysisTriangleMesh;
  readonly characteristicRadiusMM: number;
}

function rgbToHex(rgb: readonly [number, number, number]): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return `#${c(rgb[0])}${c(rgb[1])}${c(rgb[2])}`;
}

function subdivideDisplayForThermal(mesh: DisplayMesh, targetEdgeMM: number): AnalysisTriangleMesh {
  const pos: number[] = [];
  const nrm: number[] = [];
  const faces: number[] = [];
  const indices: number[] = [];
  const maxEdge2 = targetEdgeMM * targetEdgeMM;
  const maxTris = 6_000;

  const pushTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    nx: number, ny: number, nz: number,
    faceId: number,
    depth: number,
  ) => {
    const ab2 = (bx - ax) ** 2 + (by - ay) ** 2 + (bz - az) ** 2;
    const bc2 = (cx - bx) ** 2 + (cy - by) ** 2 + (cz - bz) ** 2;
    const ca2 = (ax - cx) ** 2 + (ay - cy) ** 2 + (az - cz) ** 2;
    if (depth < 4 && Math.max(ab2, bc2, ca2) > maxEdge2 && indices.length / 3 < maxTris) {
      const mabx = 0.5 * (ax + bx), maby = 0.5 * (ay + by), mabz = 0.5 * (az + bz);
      const mbcx = 0.5 * (bx + cx), mbcy = 0.5 * (by + cy), mbcz = 0.5 * (bz + cz);
      const mcax = 0.5 * (cx + ax), mcay = 0.5 * (cy + ay), mcaz = 0.5 * (cz + az);
      pushTri(ax, ay, az, mabx, maby, mabz, mcax, mcay, mcaz, nx, ny, nz, faceId, depth + 1);
      pushTri(mabx, maby, mabz, bx, by, bz, mbcx, mbcy, mbcz, nx, ny, nz, faceId, depth + 1);
      pushTri(mcax, mcay, mcaz, mbcx, mbcy, mbcz, cx, cy, cz, nx, ny, nz, faceId, depth + 1);
      pushTri(mabx, maby, mabz, mbcx, mbcy, mbcz, mcax, mcay, mcaz, nx, ny, nz, faceId, depth + 1);
      return;
    }
    const base = pos.length / 3;
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    nrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    indices.push(base, base + 1, base + 2);
    faces.push(faceId);
  };

  const triCount = mesh.indices.length / 3;
  for (let t = 0; t < triCount; t++) {
    const ia = mesh.indices[t * 3], ib = mesh.indices[t * 3 + 1], ic = mesh.indices[t * 3 + 2];
    const ax = mesh.positions[ia * 3], ay = mesh.positions[ia * 3 + 1], az = mesh.positions[ia * 3 + 2];
    const bx = mesh.positions[ib * 3], by = mesh.positions[ib * 3 + 1], bz = mesh.positions[ib * 3 + 2];
    const cx = mesh.positions[ic * 3], cy = mesh.positions[ic * 3 + 1], cz = mesh.positions[ic * 3 + 2];
    const nx = mesh.normals[ia * 3], ny = mesh.normals[ia * 3 + 1], nz = mesh.normals[ia * 3 + 2];
    const faceId = Math.round(mesh.faceOfVertex[ia]);
    pushTri(ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz, faceId, 0);
  }

  return {
    positions: Float32Array.from(pos),
    normals: Float32Array.from(nrm),
    indices: Uint32Array.from(indices),
    faces: Uint32Array.from(faces),
  };
}

/**
 * Automatically selects 2 meaningful B-Rep faces (preferring a cylindrical bore + an end/mounting face)
 * on the active Studio part to seed a live Digital Twin telemetry binding set.
 */
export function buildAutoTelemetryBindings(bodies: readonly BodyResult[]): SimulationTelemetryBindingDoc[] {
  const body = bodies.find(b => b.mesh.indices.length > 0 && b.mesh.faces.length >= 2);
  if (!body) return [];
  const faces = body.mesh.faces;
  const boreFace = faces.find(f => f.kind === 'curved') ?? faces[0];
  let farFace: DisplayFace = faces[faces.length - 1];
  let bestDist2 = -1;
  for (const f of faces) {
    if (f.index === boreFace.index) continue;
    const dx = f.centroid[0] - boreFace.centroid[0];
    const dy = f.centroid[1] - boreFace.centroid[1];
    const dz = f.centroid[2] - boreFace.centroid[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > bestDist2) {
      bestDist2 = d2;
      farFace = f;
    }
  }
  return [
    {
      id: 'twin-bore-temp',
      label: boreFace.kind === 'curved' ? 'Bearing Bore Hotspot' : 'Primary Thermal Node',
      protocol: 'mqtt',
      topic: 'factory/cell1/bearing/temp_c',
      unit: '°C',
      target: {
        bodyKey: body.key,
        face: boreFace.name,
        centroid: [...boreFace.centroid] as [number, number, number],
        normal: [...boreFace.normal] as [number, number, number],
      },
      minValue: 25,
      maxValue: 95,
      warningThreshold: 70,
      criticalThreshold: 84,
    },
    {
      id: 'twin-flange-temp',
      label: 'Mounting Flange Sink',
      protocol: 'opcua',
      topic: 'factory/cell1/flange/temp_c',
      unit: '°C',
      target: {
        bodyKey: body.key,
        face: farFace.name,
        centroid: [...farFace.centroid] as [number, number, number],
        normal: [...farFace.normal] as [number, number, number],
      },
      minValue: 25,
      maxValue: 95,
      warningThreshold: 68,
      criticalThreshold: 82,
    },
  ];
}

/**
 * Builds a live `@barocss/gpu` `DigitalTwinRuntime` replay session anchored to the user's real B-Rep faces.
 */
export function buildDigitalTwinReplaySession(
  bodies: readonly BodyResult[],
  bindings: readonly SimulationTelemetryBindingDoc[],
): StudioDigitalTwinSession | null {
  if (!bindings.length) return null;
  const targetBodyKey = bindings[0].target.bodyKey;
  const body = bodies.find(b => b.key === targetBodyKey) ?? bodies.find(b => b.mesh.indices.length > 0);
  if (!body || !body.mesh.indices.length) return null;

  const candidates = body.mesh.faces.map(f => ({
    entityId: f.name,
    semanticKey: `${body.key}::${f.name}`,
    partId: body.key,
    centroid: [f.centroid[0], f.centroid[1], f.centroid[2]] as const,
    normal: [f.normal[0], f.normal[1], f.normal[2]] as const,
    areaMM2: f.area,
  }));

  const runtimeBindings: TwinTelemetryBinding[] = [];
  const resolvedCentroidById = new Map<string, Vec3>();
  const resolvedFaceNameById = new Map<string, string>();
  const anchorResolutions: { id: string; resolvedEntityId: string | null; strategy: TwinAnchorResolution['strategy'] }[] = [];

  for (const b of bindings) {
    const face = resolveSimulationFace(body, b.target);
    const centroid: Vec3 = face ? [...face.centroid] : b.target.centroid ?? [0, 0, 0];
    const normal: Vec3 = face ? [...face.normal] : b.target.normal ?? [0, 0, 1];
    const anchor = {
      entityId: b.target.face,
      semanticKey: `${body.key}::${b.target.face}`,
      partId: body.key,
      fallbackCentroid: [centroid[0], centroid[1], centroid[2]] as const,
      fallbackNormal: [normal[0], normal[1], normal[2]] as const,
    };
    const res = resolveTwinAnchor(anchor, candidates);
    anchorResolutions.push({ id: b.id, resolvedEntityId: res.resolvedEntityId, strategy: res.strategy });
    resolvedCentroidById.set(b.id, [...res.anchorPoint] as Vec3);
    resolvedFaceNameById.set(b.id, res.resolvedEntityId ?? b.target.face);
    runtimeBindings.push({
      channelId: b.id,
      label: b.label,
      protocol: b.protocol,
      topic: b.topic,
      unit: b.unit,
      targetKind: 'thermal',
      targetId: res.resolvedEntityId ?? b.target.face,
      anchor,
      minValue: b.minValue,
      maxValue: b.maxValue,
      warningThreshold: b.warningThreshold,
      criticalThreshold: b.criticalThreshold,
    });
  }

  const runtime = new DigitalTwinRuntime(runtimeBindings, { historyCapacity: 256 });
  const baseTs = 1_700_000_000_000;
  const packets: TwinTelemetryPacket[] = [];
  const sampleCount = 41;
  for (let i = 0; i < sampleCount; i++) {
    const u = i / (sampleCount - 1); // 0..1 across 2.0s thermal duty cycle
    const ts = baseTs + i * 50;
    for (let bi = 0; bi < bindings.length; bi++) {
      const b = bindings[bi];
      const span = b.maxValue - b.minValue;
      // Channel 0 ramps into a thermal spike peak around u=0.78 then starts cooling; secondary channels track cooler
      const ramp = bi === 0
        ? 0.12 + 0.84 * Math.exp(-Math.pow((u - 0.78) / 0.34, 2)) + 0.04 * Math.sin(u * Math.PI * 5)
        : 0.10 + 0.42 * Math.sin(u * Math.PI * 0.85) + 0.03 * Math.cos(u * Math.PI * 4);
      const val = Math.max(b.minValue, Math.min(b.maxValue, b.minValue + span * ramp));
      packets.push({ topic: b.topic, value: Number(val.toFixed(2)), timestampMs: ts });
    }
  }
  runtime.ingestBatch(packets);

  const range = runtime.getTimeRange();
  const steps = 16;
  const frames: StudioDigitalTwinReplayFrame[] = [];
  for (let s = 0; s <= steps; s++) {
    const ts = range.startMs + ((range.endMs - range.startMs) * s) / steps;
    const snap = runtime.sampleAtTimestamp(ts);
    let maxTempC = 25;
    let hasAnomaly = false;
    const channels: TwinChannelFrameReadout[] = snap.channels.map(ch => {
      if (ch.value > maxTempC) maxTempC = ch.value;
      if (ch.severity !== 'normal') hasAnomaly = true;
      return {
        channelId: ch.channelId,
        label: ch.label,
        faceName: resolvedFaceNameById.get(ch.channelId) ?? ch.targetId,
        value: Number(ch.value.toFixed(1)),
        unit: ch.unit,
        normalized: ch.normalized,
        severity: ch.severity,
        colorHex: rgbToHex(evaluateTwinThermalRgb(ch.normalized, ch.severity)),
        centroid: resolvedCentroidById.get(ch.channelId) ?? [0, 0, 0],
      };
    });
    frames.push({
      index: s,
      elapsedSec: Number(((ts - range.startMs) / 1000).toFixed(2)),
      timestampMs: ts,
      channels,
      maxTempC: Number(maxTempC.toFixed(1)),
      hasAnomaly,
    });
  }

  const primary = bindings[0];
  const spark = runtime.getSparkline(primary.id, 5000, range.endMs);
  const sparkSpan = Math.max(1e-3, primary.maxValue - primary.minValue);
  const sparklinePoints = spark
    .map((pt, idx) => {
      const x = 8 + (idx / Math.max(1, spark.length - 1)) * 284;
      const t = Math.max(0, Math.min(1, (pt.value - primary.minValue) / sparkSpan));
      const y = 48 - t * 38;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const bm = body.mesh.bounds;
  const diag = Math.hypot(bm.max[0] - bm.min[0], bm.max[1] - bm.min[1], bm.max[2] - bm.min[2]);
  const refinedMesh = subdivideDisplayForThermal(body.mesh, Math.max(1.5, diag / 14));

  return {
    bodyKey: body.key,
    frames,
    anchorResolutions,
    anomalyCount: runtime.getAnomalyHistory().length,
    packetsIngested: runtime.getTotalPacketsIngested(),
    sparklinePoints,
    refinedMesh,
    characteristicRadiusMM: Math.max(8, diag * 0.36),
  };
}

/**
 * Projects a live Digital Twin Replay frame onto the user's 3D WebGPU B-Rep mesh as a smooth thermal `ScalarMap`.
 */
export function buildDigitalTwinThermalScalarMap(
  session: StudioDigitalTwinSession,
  frameIndex: number,
  ambientC = 25,
): ScalarMap {
  const frame = session.frames[Math.max(0, Math.min(session.frames.length - 1, frameIndex))];
  const mesh = session.refinedMesh;
  const triCount = mesh.indices.length / 3;
  const values = new Float32Array(triCount);
  const inv2Sigma2 = 1 / (2 * session.characteristicRadiusMM * session.characteristicRadiusMM);

  for (let t = 0; t < triCount; t++) {
    const ia = mesh.indices[t * 3], ib = mesh.indices[t * 3 + 1], ic = mesh.indices[t * 3 + 2];
    const cx = (mesh.positions[ia * 3] + mesh.positions[ib * 3] + mesh.positions[ic * 3]) / 3;
    const cy = (mesh.positions[ia * 3 + 1] + mesh.positions[ib * 3 + 1] + mesh.positions[ic * 3 + 1]) / 3;
    const cz = (mesh.positions[ia * 3 + 2] + mesh.positions[ib * 3 + 2] + mesh.positions[ic * 3 + 2]) / 3;

    let temp = ambientC;
    for (let k = 0; k < frame.channels.length; k++) {
      const ch = frame.channels[k];
      const dx = cx - ch.centroid[0];
      const dy = cy - ch.centroid[1];
      const dz = cz - ch.centroid[2];
      const influence = Math.exp(-(dx * dx + dy * dy + dz * dz) * inv2Sigma2);
      const delta = Math.max(0, ch.value - ambientC) * influence;
      temp = Math.max(temp, ambientC + delta);
    }
    values[t] = temp;
  }

  return {
    body: session.bodyKey,
    per: 'triangle',
    values,
    mesh,
    unit: '°C',
    range: [25, 95],
    thresholds: [
      { value: 70, label: 'warn (70 °C)' },
      { value: 84, label: 'critical (84 °C)' },
    ],
    legend: {
      title: `Digital Twin Thermal · t=${frame.elapsedSec.toFixed(2)}s`,
      stops: [
        [25, '#1d4ed8'],
        [42, '#06b6d4'],
        [58, '#22c55e'],
        [70, '#facc15'],
        [82, '#f97316'],
        [95, '#dc2626'],
      ],
    },
    below: '#1d4ed8',
    above: '#991b1b',
    missing: '#64748b',
  };
}
