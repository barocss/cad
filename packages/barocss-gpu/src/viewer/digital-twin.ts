/**
 * Digital Twin Real-Time IoT Telemetry Binding & WebGPU Live Sensor Overlay (#1584).
 *
 * Provides:
 * - Declarative telemetry-to-CAD binding schema connecting MQTT / WebSocket / OPC-UA topics
 *   to assembly joint poses, WebGPU part thermal/emissive heatmaps, and face-pinned sparklines.
 * - Revision-resilient TNP anchor resolution (`resolveTwinAnchor`) preserving sensor pins
 *   across CAD geometry revisions via exact ID, semantic key, or geometric face signature.
 * - `DIGITAL_TWIN_OVERLAY_WGSL` & `packTwinOverlayUniforms`: WebGPU fragment shader and packed
 *   uniform buffer (32 bytes / channel) for 60fps thermal ramps & Fresnel amber/red anomaly glow.
 * - `DigitalTwinRuntime`: high-throughput 100Hz joint + 50-channel ring buffer with live
 *   anomaly detection and synchronized Time-Travel Replay interpolation.
 */

export type TwinVec3 = readonly [number, number, number];
export type TwinTransportProtocol = 'mqtt' | 'websocket' | 'opcua';
export type TwinBindingTargetKind = 'joint' | 'thermal' | 'emissive' | 'sparkline';
export type TwinAnomalySeverity = 'normal' | 'warning' | 'critical';

/** Revision-resilient topological anchor descriptor (compatible with TNP v3 entity resolution). */
export interface TwinTnpAnchor {
  readonly entityId: string;
  readonly semanticKey: string;
  readonly partId: string;
  readonly fallbackCentroid: TwinVec3;
  readonly fallbackNormal: TwinVec3;
  readonly fallbackAreaMM2?: number;
}

export interface TwinRevisionFaceCandidate {
  readonly entityId: string;
  readonly semanticKey?: string;
  readonly partId: string;
  readonly centroid: TwinVec3;
  readonly normal: TwinVec3;
  readonly areaMM2?: number;
}

export interface TwinAnchorResolution {
  readonly matched: boolean;
  readonly strategy: 'exact-id' | 'semantic-key' | 'geometric-signature' | 'unresolved';
  readonly resolvedEntityId: string | null;
  readonly partId: string;
  readonly confidence: number;
  readonly anchorPoint: TwinVec3;
  readonly anchorNormal: TwinVec3;
}

export interface TwinTelemetryBinding {
  readonly channelId: string;
  readonly label: string;
  readonly protocol: TwinTransportProtocol;
  readonly topic: string;
  readonly unit: string;
  readonly targetKind: TwinBindingTargetKind;
  readonly targetId: string;
  readonly anchor?: TwinTnpAnchor;
  /** Physical value range `[minValue, maxValue]` mapped to normalized `[0, 1]` heat or joint sweep. */
  readonly minValue: number;
  readonly maxValue: number;
  /** Optional linear transform (`output = raw * scale + offset`). Defaults: `scale = 1`, `offset = 0`. */
  readonly scale?: number;
  readonly offset?: number;
  /** Thresholds triggering amber warning or pulsing red critical anomaly glow. */
  readonly warningThreshold?: number;
  readonly criticalThreshold?: number;
}

export interface TwinTelemetryPacket {
  readonly topic: string;
  readonly timestampMs: number;
  readonly value: number;
  readonly quality?: 'good' | 'uncertain' | 'bad';
}

export interface TwinChannelSnapshot {
  readonly channelId: string;
  readonly label: string;
  readonly topic: string;
  readonly unit: string;
  readonly targetKind: TwinBindingTargetKind;
  readonly targetId: string;
  readonly value: number;
  readonly normalized: number;
  readonly severity: TwinAnomalySeverity;
  readonly timestampMs: number;
  readonly sampleCount: number;
}

export interface TwinAnomalyEvent {
  readonly channelId: string;
  readonly label: string;
  readonly targetId: string;
  readonly severity: 'warning' | 'critical';
  readonly value: number;
  readonly threshold: number;
  readonly unit: string;
  readonly timestampMs: number;
}

export interface TwinReplayFrame {
  readonly timestampMs: number;
  readonly jointValues: Record<string, number>;
  readonly channels: readonly TwinChannelSnapshot[];
  readonly activeAnomalies: readonly TwinAnomalyEvent[];
  readonly maxSeverity: TwinAnomalySeverity;
}

export interface TwinSparklineSample {
  readonly timestampMs: number;
  readonly value: number;
  readonly severity: TwinAnomalySeverity;
}

export interface TwinPackedUniforms {
  /** 8 float32 values (32 bytes) per channel: [heatNorm, severityCode, pulsePhase, gain, r, g, b, alpha]. */
  readonly data: Float32Array;
  readonly channelCount: number;
  readonly byteLength: number;
}

export interface TwinRuntimeOptions {
  /** Maximum ring-buffer samples retained per channel for Time-Travel Replay. Default: 2048. */
  readonly historyCapacity?: number;
  /** Anomaly pulse frequency in Hz for WebGPU critical strobe. Default: 2.2. */
  readonly anomalyPulseHz?: number;
}

export interface TwinThroughputBenchmarkResult {
  readonly packetsIngested: number;
  readonly channelCount: number;
  readonly durationMs: number;
  readonly avgBatchLatencyMs: number;
  readonly maxFrameLatencyMs: number;
  readonly uniformPackMs: number;
  readonly meetsLatencyBudget50ms: boolean;
  readonly anomalyCount: number;
}

// ---------------------------------------------------------------------------
// Real-Time WebGPU Digital Twin Sensor Overlay & Anomaly Glow Shader (WGSL)
// ---------------------------------------------------------------------------

export const TWIN_OVERLAY_FLOATS_PER_CHANNEL = 8;
export const TWIN_OVERLAY_BYTES_PER_CHANNEL = TWIN_OVERLAY_FLOATS_PER_CHANNEL * 4;

export const DIGITAL_TWIN_OVERLAY_WGSL = /* wgsl */ `
struct TwinChannelOverlay {
  heatNorm: f32,      // [0, 1] normalized thermal / load intensity
  severityCode: f32,  // 0 = normal, 1 = warning (amber), 2 = critical (red pulse)
  pulsePhase: f32,    // [0, 1] synchronized animation pulse
  emissiveGain: f32,  // blend intensity into PBR base color
  tintRgb: vec3<f32>, // pre-evaluated thermal or alert RGB color
  alpha: f32,         // overlay coverage weight
};

struct TwinSceneParams {
  cameraPos: vec3<f32>,
  timeSec: f32,
  fresnelPower: f32,
  heatmapOpacity: f32,
  pad0: vec2<f32>,
};

@group(0) @binding(0) var<uniform> twinParams: TwinSceneParams;
@group(0) @binding(1) var<storage, read> twinChannels: array<TwinChannelOverlay>;

struct TwinFragInput {
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) basePbrRgb: vec3<f32>,
  @location(3) @interpolate(flat) channelIndex: u32,
};

@fragment
fn fs_digital_twin_overlay(in: TwinFragInput) -> @location(0) vec4<f32> {
  let ch = twinChannels[in.channelIndex];
  let n = normalize(in.worldNormal);
  let v = normalize(twinParams.cameraPos - in.worldPos);
  let fresnel = pow(1.0 - max(dot(n, v), 0.0), max(1.0, twinParams.fresnelPower));

  // Blend thermal heatmap into CAD PBR surface
  let heatBlend = clamp(ch.alpha * twinParams.heatmapOpacity, 0.0, 0.88);
  var col = mix(in.basePbrRgb, ch.tintRgb, heatBlend);

  // Highlight warning (amber) and critical (pulsing crimson) anomalies with Fresnel rim glow
  if (ch.severityCode >= 0.5) {
    let isCrit = ch.severityCode >= 1.5;
    let glowColor = select(vec3<f32>(0.98, 0.72, 0.14), vec3<f32>(0.98, 0.22, 0.28), isCrit);
    let pulse = select(0.75 + 0.25 * ch.pulsePhase, 0.55 + 0.45 * ch.pulsePhase, isCrit);
    let rim = (0.32 + 0.95 * fresnel) * ch.emissiveGain * pulse;
    col = clamp(col + glowColor * rim, vec3<f32>(0.0), vec3<f32>(1.0));
  }

  return vec4<f32>(col, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Thermal Color Ramp & TNP v3 Revision-Resilient Anchor Resolution
// ---------------------------------------------------------------------------

const MAX_TWIN_HISTORY_CAPACITY = 1_000_000;
const MAX_TWIN_ANOMALY_LOG = 4096;
const MAX_TWIN_BENCHMARK_DURATION_SEC = 60;

function isFiniteVec3(v: TwinVec3 | null | undefined): v is TwinVec3 {
  return (
    Boolean(v) &&
    typeof v!.length === 'number' &&
    v!.length === 3 &&
    Number.isFinite(v![0]) &&
    Number.isFinite(v![1]) &&
    Number.isFinite(v![2])
  );
}

/** Evaluates an engineering thermal/sensor heatmap RGB `[0..1]³` matching `DIGITAL_TWIN_OVERLAY_WGSL`. */
export function evaluateTwinThermalRgb(
  normalizedHeat: number,
  severity: TwinAnomalySeverity = 'normal',
): readonly [number, number, number] {
  if (severity === 'critical') return [0.97, 0.21, 0.28];
  if (severity === 'warning') return [0.96, 0.65, 0.14];
  const t = Number.isFinite(normalizedHeat) ? Math.max(0, Math.min(1, normalizedHeat)) : 0;
  // Deep steel blue -> cyan -> emerald -> amber -> crimson
  if (t < 0.35) {
    const k = t / 0.35;
    return [0.11 + 0.04 * k, 0.38 + 0.36 * k, 0.78 + 0.12 * k];
  }
  if (t < 0.7) {
    const k = (t - 0.35) / 0.35;
    return [0.15 + 0.78 * k, 0.74 - 0.04 * k, 0.90 - 0.72 * k];
  }
  const k = (t - 0.7) / 0.3;
  return [0.93 + 0.05 * k, 0.70 - 0.50 * k, 0.18 + 0.06 * k];
}

function dist3(a: TwinVec3, b: TwinVec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function dot3(a: TwinVec3, b: TwinVec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function norm3(a: TwinVec3): TwinVec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
}

/**
 * Resolves a Digital Twin TNP v3 sensor anchor against a potentially updated CAD revision.
 * Priority: exact `entityId` -> `semanticKey` -> geometric centroid/normal/area signature match.
 */
export function resolveTwinAnchor(
  anchor: TwinTnpAnchor,
  revisionCandidates: readonly TwinRevisionFaceCandidate[],
  maxDistanceMM = 25,
): TwinAnchorResolution {
  if (!anchor || !isFiniteVec3(anchor.fallbackCentroid) || !isFiniteVec3(anchor.fallbackNormal)) {
    throw new RangeError('resolveTwinAnchor: anchor fallbackCentroid and fallbackNormal must be finite 3-tuples');
  }
  if (!Number.isFinite(maxDistanceMM) || maxDistanceMM <= 0) {
    throw new RangeError('resolveTwinAnchor: maxDistanceMM must be a finite number > 0');
  }

  // 1. Exact TNP entityId match
  for (const c of revisionCandidates) {
    if (c.entityId === anchor.entityId && isFiniteVec3(c.centroid) && isFiniteVec3(c.normal)) {
      return {
        matched: true,
        strategy: 'exact-id',
        resolvedEntityId: c.entityId,
        partId: c.partId,
        confidence: 1.0,
        anchorPoint: c.centroid,
        anchorNormal: norm3(c.normal),
      };
    }
  }

  // 2. Semantic TNP v3 key match (survives B-rep re-indexing across revisions)
  for (const c of revisionCandidates) {
    if (
      c.semanticKey &&
      c.semanticKey === anchor.semanticKey &&
      c.partId === anchor.partId &&
      isFiniteVec3(c.centroid) &&
      isFiniteVec3(c.normal)
    ) {
      return {
        matched: true,
        strategy: 'semantic-key',
        resolvedEntityId: c.entityId,
        partId: c.partId,
        confidence: 0.96,
        anchorPoint: c.centroid,
        anchorNormal: norm3(c.normal),
      };
    }
  }

  // 3. Geometric signature fallback (centroid distance + normal alignment + optional area ratio)
  const targetN = norm3(anchor.fallbackNormal);
  let bestCandidate: TwinRevisionFaceCandidate | null = null;
  let bestScore = 0;

  for (const c of revisionCandidates) {
    if (c.partId !== anchor.partId) continue;
    if (!isFiniteVec3(c.centroid) || !isFiniteVec3(c.normal)) continue;
    const d = dist3(anchor.fallbackCentroid, c.centroid);
    if (!Number.isFinite(d) || d > maxDistanceMM) continue;
    const nDot = Math.max(0, dot3(targetN, norm3(c.normal)));
    if (nDot < 0.7) continue;

    const posScore = Math.max(0, 1 - d / Math.max(1e-6, maxDistanceMM));
    let areaScore = 1;
    if (
      anchor.fallbackAreaMM2 !== undefined &&
      c.areaMM2 !== undefined &&
      Number.isFinite(anchor.fallbackAreaMM2) &&
      anchor.fallbackAreaMM2 > 0 &&
      Number.isFinite(c.areaMM2) &&
      c.areaMM2 > 0
    ) {
      const ratio = Math.min(anchor.fallbackAreaMM2, c.areaMM2) / Math.max(anchor.fallbackAreaMM2, c.areaMM2);
      areaScore = ratio;
    }
    const score = posScore * 0.55 + nDot * 0.30 + areaScore * 0.15;
    if (score > bestScore) {
      bestScore = score;
      bestCandidate = c;
    }
  }

  if (bestCandidate && bestScore >= 0.5) {
    return {
      matched: true,
      strategy: 'geometric-signature',
      resolvedEntityId: bestCandidate.entityId,
      partId: bestCandidate.partId,
      confidence: Number(bestScore.toFixed(4)),
      anchorPoint: bestCandidate.centroid,
      anchorNormal: norm3(bestCandidate.normal),
    };
  }

  return {
    matched: false,
    strategy: 'unresolved',
    resolvedEntityId: null,
    partId: anchor.partId,
    confidence: 0,
    anchorPoint: anchor.fallbackCentroid,
    anchorNormal: targetN,
  };
}

/**
 * Packs live or replayed channel snapshots into a WebGPU storage/uniform Float32Array
 * matching `array<TwinChannelOverlay>` in `DIGITAL_TWIN_OVERLAY_WGSL`.
 */
export function packTwinOverlayUniforms(
  channels: readonly TwinChannelSnapshot[],
  timestampMs: number,
  anomalyPulseHz = 2.2,
  targetBuffer?: Float32Array,
): TwinPackedUniforms {
  if (!Number.isFinite(timestampMs)) {
    throw new RangeError('packTwinOverlayUniforms: timestampMs must be finite');
  }
  if (!Number.isFinite(anomalyPulseHz) || anomalyPulseHz < 0) {
    throw new RangeError('packTwinOverlayUniforms: anomalyPulseHz must be a finite number >= 0');
  }
  const needed = channels.length * TWIN_OVERLAY_FLOATS_PER_CHANNEL;
  const data = targetBuffer && targetBuffer.length >= needed ? targetBuffer : new Float32Array(needed);
  const pulse = 0.5 + 0.5 * Math.sin((timestampMs / 1000) * Math.PI * 2 * anomalyPulseHz);

  for (let i = 0; i < channels.length; i++) {
    const ch = channels[i];
    const base = i * TWIN_OVERLAY_FLOATS_PER_CHANNEL;
    const normalized = Number.isFinite(ch.normalized) ? Math.max(0, Math.min(1, ch.normalized)) : 0;
    const sevCode = ch.severity === 'critical' ? 2 : ch.severity === 'warning' ? 1 : 0;
    const [r, g, b] = evaluateTwinThermalRgb(normalized, ch.severity);
    const gain = ch.severity === 'critical' ? 0.95 : ch.severity === 'warning' ? 0.65 : 0.25;
    const alpha =
      ch.targetKind === 'thermal' || ch.targetKind === 'emissive'
        ? Math.max(0.18, normalized * 0.85)
        : ch.severity !== 'normal'
          ? 0.72
          : 0.0;

    data[base + 0] = normalized;
    data[base + 1] = sevCode;
    data[base + 2] = pulse;
    data[base + 3] = gain;
    data[base + 4] = r;
    data[base + 5] = g;
    data[base + 6] = b;
    data[base + 7] = alpha;
  }

  return {
    data,
    channelCount: channels.length,
    byteLength: needed * 4,
  };
}

// ---------------------------------------------------------------------------
// High-Throughput Digital Twin Runtime (100Hz + Ring Buffer + Time-Travel Replay)
// ---------------------------------------------------------------------------

interface ChannelRingBuffer {
  readonly binding: TwinTelemetryBinding;
  readonly timestamps: Float64Array;
  readonly values: Float64Array;
  readonly capacity: number;
  head: number;
  count: number;
  latestValue: number;
  latestTimestampMs: number;
  latestSeverity: TwinAnomalySeverity;
}

function classifySeverity(binding: TwinTelemetryBinding, value: number): TwinAnomalySeverity {
  if (binding.criticalThreshold !== undefined && value >= binding.criticalThreshold) {
    return 'critical';
  }
  if (binding.warningThreshold !== undefined && value >= binding.warningThreshold) {
    return 'warning';
  }
  return 'normal';
}

function normalizeValue(binding: TwinTelemetryBinding, value: number): number {
  const span = binding.maxValue - binding.minValue;
  if (Math.abs(span) < 1e-12) return 0;
  return Math.max(0, Math.min(1, (value - binding.minValue) / span));
}

export class DigitalTwinRuntime {
  private readonly channelsById = new Map<string, ChannelRingBuffer>();
  private readonly channelsByTopic = new Map<string, ChannelRingBuffer[]>();
  private readonly orderedChannels: ChannelRingBuffer[] = [];
  private readonly historyCapacity: number;
  private readonly anomalyPulseHz: number;
  private readonly anomalyLog: TwinAnomalyEvent[] = [];
  private latestTimestampMs = 0;
  private earliestTimestampMs = Infinity;
  private totalPacketsIngested = 0;

  constructor(bindings: readonly TwinTelemetryBinding[], options: TwinRuntimeOptions = {}) {
    const rawCap = options.historyCapacity ?? 2048;
    if (
      !Number.isFinite(rawCap) ||
      !Number.isInteger(rawCap) ||
      rawCap < 16 ||
      rawCap > MAX_TWIN_HISTORY_CAPACITY
    ) {
      throw new RangeError(`DigitalTwinRuntime: historyCapacity must be a finite integer in [16, ${MAX_TWIN_HISTORY_CAPACITY}]`);
    }
    const rawPulse = options.anomalyPulseHz ?? 2.2;
    if (!Number.isFinite(rawPulse) || rawPulse < 0) {
      throw new RangeError('DigitalTwinRuntime: anomalyPulseHz must be a finite number >= 0');
    }
    this.historyCapacity = rawCap;
    this.anomalyPulseHz = rawPulse;

    for (const binding of bindings) {
      if (this.channelsById.has(binding.channelId)) {
        throw new RangeError(`DigitalTwinRuntime: duplicate binding channelId "${binding.channelId}"`);
      }
      if (!Number.isFinite(binding.minValue) || !Number.isFinite(binding.maxValue)) {
        throw new RangeError(`DigitalTwinRuntime: binding "${binding.channelId}" minValue and maxValue must be finite`);
      }
      if (binding.scale !== undefined && !Number.isFinite(binding.scale)) {
        throw new RangeError(`DigitalTwinRuntime: binding "${binding.channelId}" scale must be finite`);
      }
      if (binding.offset !== undefined && !Number.isFinite(binding.offset)) {
        throw new RangeError(`DigitalTwinRuntime: binding "${binding.channelId}" offset must be finite`);
      }
      if (binding.warningThreshold !== undefined && !Number.isFinite(binding.warningThreshold)) {
        throw new RangeError(`DigitalTwinRuntime: binding "${binding.channelId}" warningThreshold must be finite`);
      }
      if (binding.criticalThreshold !== undefined && !Number.isFinite(binding.criticalThreshold)) {
        throw new RangeError(`DigitalTwinRuntime: binding "${binding.channelId}" criticalThreshold must be finite`);
      }
      const buf: ChannelRingBuffer = {
        binding,
        timestamps: new Float64Array(this.historyCapacity),
        values: new Float64Array(this.historyCapacity),
        capacity: this.historyCapacity,
        head: 0,
        count: 0,
        latestValue: binding.minValue,
        latestTimestampMs: 0,
        latestSeverity: 'normal',
      };
      this.channelsById.set(binding.channelId, buf);
      this.orderedChannels.push(buf);
      const list = this.channelsByTopic.get(binding.topic) ?? [];
      list.push(buf);
      this.channelsByTopic.set(binding.topic, list);
    }
  }

  /** Ingests a single live IoT telemetry packet (MQTT / WebSocket / OPC-UA). */
  ingest(packet: TwinTelemetryPacket): number {
    if (
      !packet ||
      packet.quality === 'bad' ||
      !Number.isFinite(packet.value) ||
      !Number.isFinite(packet.timestampMs)
    ) {
      return 0;
    }
    const targets = this.channelsByTopic.get(packet.topic);
    if (!targets || targets.length === 0) return 0;

    let updated = 0;
    for (let i = 0; i < targets.length; i++) {
      const ch = targets[i];
      if (ch.count > 0 && packet.timestampMs < ch.latestTimestampMs) {
        // Reject out-of-order stale samples to preserve monotonic ring order for binary search replay.
        continue;
      }
      const scale = ch.binding.scale ?? 1;
      const offset = ch.binding.offset ?? 0;
      const val = packet.value * scale + offset;
      if (!Number.isFinite(val)) continue;

      const idx = ch.head;
      ch.timestamps[idx] = packet.timestampMs;
      ch.values[idx] = val;
      ch.head = (idx + 1) % ch.capacity;
      if (ch.count < ch.capacity) ch.count++;

      const prevSeverity = ch.latestSeverity;
      const sev = classifySeverity(ch.binding, val);
      ch.latestValue = val;
      ch.latestTimestampMs = packet.timestampMs;
      ch.latestSeverity = sev;

      if (sev !== 'normal' && sev !== prevSeverity) {
        const threshold =
          sev === 'critical'
            ? (ch.binding.criticalThreshold ?? ch.binding.maxValue)
            : (ch.binding.warningThreshold ?? ch.binding.maxValue);
        if (this.anomalyLog.length >= MAX_TWIN_ANOMALY_LOG) {
          this.anomalyLog.shift();
        }
        this.anomalyLog.push({
          channelId: ch.binding.channelId,
          label: ch.binding.label,
          targetId: ch.binding.targetId,
          severity: sev,
          value: val,
          threshold,
          unit: ch.binding.unit,
          timestampMs: packet.timestampMs,
        });
      }
      updated++;
    }

    if (updated > 0) {
      if (packet.timestampMs > this.latestTimestampMs) this.latestTimestampMs = packet.timestampMs;
      if (packet.timestampMs < this.earliestTimestampMs) this.earliestTimestampMs = packet.timestampMs;
      this.totalPacketsIngested++;
    }
    return updated;
  }

  /** Ingests a batch of packets in one tight loop (zero intermediate array allocations). */
  ingestBatch(packets: readonly TwinTelemetryPacket[]): number {
    let total = 0;
    for (let i = 0; i < packets.length; i++) {
      total += this.ingest(packets[i]);
    }
    return total;
  }

  /** Returns the latest live state snapshot across all bound channels. */
  getLiveFrame(): TwinReplayFrame {
    return this.sampleAtTimestamp(this.latestTimestampMs);
  }

  /**
   * Synchronized Time-Travel Replay: linearly interpolates all joint poses and sensor values
   * at any historical timestamp `timestampMs`, reconstructing exact 3D pose + anomaly highlights.
   */
  sampleAtTimestamp(timestampMs: number): TwinReplayFrame {
    if (!Number.isFinite(timestampMs)) {
      throw new RangeError('DigitalTwinRuntime.sampleAtTimestamp: timestampMs must be finite');
    }
    const jointValues: Record<string, number> = {};
    const channels: TwinChannelSnapshot[] = [];
    const activeAnomalies: TwinAnomalyEvent[] = [];
    let maxSeverity: TwinAnomalySeverity = 'normal';

    for (let c = 0; c < this.orderedChannels.length; c++) {
      const ch = this.orderedChannels[c];
      const val = this.interpolateChannelValue(ch, timestampMs);
      const sev = classifySeverity(ch.binding, val);
      const norm = normalizeValue(ch.binding, val);

      if (ch.binding.targetKind === 'joint') {
        jointValues[ch.binding.targetId] = val;
      }

      if (sev === 'critical') maxSeverity = 'critical';
      else if (sev === 'warning' && maxSeverity === 'normal') maxSeverity = 'warning';

      if (sev !== 'normal') {
        const threshold =
          sev === 'critical'
            ? (ch.binding.criticalThreshold ?? ch.binding.maxValue)
            : (ch.binding.warningThreshold ?? ch.binding.maxValue);
        activeAnomalies.push({
          channelId: ch.binding.channelId,
          label: ch.binding.label,
          targetId: ch.binding.targetId,
          severity: sev,
          value: val,
          threshold,
          unit: ch.binding.unit,
          timestampMs,
        });
      }

      channels.push({
        channelId: ch.binding.channelId,
        label: ch.binding.label,
        topic: ch.binding.topic,
        unit: ch.binding.unit,
        targetKind: ch.binding.targetKind,
        targetId: ch.binding.targetId,
        value: val,
        normalized: norm,
        severity: sev,
        timestampMs,
        sampleCount: ch.count,
      });
    }

    return {
      timestampMs,
      jointValues,
      channels,
      activeAnomalies,
      maxSeverity,
    };
  }

  /** Returns chronological sparkline samples for a bound channel within `[endMs - windowMs, endMs]`. */
  getSparkline(channelId: string, windowMs = 5000, endMs = this.latestTimestampMs): readonly TwinSparklineSample[] {
    if (!Number.isFinite(windowMs) || windowMs <= 0) {
      throw new RangeError('DigitalTwinRuntime.getSparkline: windowMs must be a finite number > 0');
    }
    if (!Number.isFinite(endMs)) {
      throw new RangeError('DigitalTwinRuntime.getSparkline: endMs must be finite');
    }
    const ch = this.channelsById.get(channelId);
    if (!ch || ch.count === 0) return [];

    const startMs = endMs - Math.max(1, windowMs);
    const out: TwinSparklineSample[] = [];
    const oldest = ch.count < ch.capacity ? 0 : ch.head;

    for (let k = 0; k < ch.count; k++) {
      const idx = (oldest + k) % ch.capacity;
      const ts = ch.timestamps[idx];
      if (ts < startMs || ts > endMs) continue;
      const val = ch.values[idx];
      out.push({
        timestampMs: ts,
        value: val,
        severity: classifySeverity(ch.binding, val),
      });
    }
    return out;
  }

  /** Packs the frame at `timestampMs` (defaults to live) directly into WebGPU overlay uniforms. */
  packOverlayUniforms(timestampMs = this.latestTimestampMs, targetBuffer?: Float32Array): TwinPackedUniforms {
    const frame = this.sampleAtTimestamp(timestampMs);
    return packTwinOverlayUniforms(frame.channels, timestampMs, this.anomalyPulseHz, targetBuffer);
  }

  getTimeRange(): { readonly startMs: number; readonly endMs: number } {
    return {
      startMs: Number.isFinite(this.earliestTimestampMs) ? this.earliestTimestampMs : 0,
      endMs: this.latestTimestampMs,
    };
  }

  getAnomalyHistory(): readonly TwinAnomalyEvent[] {
    return this.anomalyLog;
  }

  getTotalPacketsIngested(): number {
    return this.totalPacketsIngested;
  }

  private interpolateChannelValue(ch: ChannelRingBuffer, targetMs: number): number {
    if (ch.count === 0) return ch.binding.minValue;
    if (ch.count === 1) return ch.values[(ch.head - 1 + ch.capacity) % ch.capacity];

    const oldest = ch.count < ch.capacity ? 0 : ch.head;
    const newest = (ch.head - 1 + ch.capacity) % ch.capacity;

    if (targetMs <= ch.timestamps[oldest]) return ch.values[oldest];
    if (targetMs >= ch.timestamps[newest]) return ch.values[newest];

    // Binary search in ring-ordered chronological indices [0 .. ch.count - 1]
    let lo = 0;
    let hi = ch.count - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      const ts = ch.timestamps[(oldest + mid) % ch.capacity];
      if (ts <= targetMs) lo = mid;
      else hi = mid;
    }

    const i0 = (oldest + lo) % ch.capacity;
    const i1 = (oldest + hi) % ch.capacity;
    const t0 = ch.timestamps[i0];
    const t1 = ch.timestamps[i1];
    const span = t1 - t0;
    if (span <= 1e-9) return ch.values[i1];
    const alpha = (targetMs - t0) / span;
    return ch.values[i0] + (ch.values[i1] - ch.values[i0]) * alpha;
  }
}

/**
 * Verification benchmark: streams 100Hz 6-axis joint encoders + 50 industrial sensor channels
 * for `durationSec` seconds while packing 60fps WebGPU overlay uniforms and measuring latency.
 */
export function benchmarkDigitalTwinThroughput(durationSec = 2.0): TwinThroughputBenchmarkResult {
  if (!Number.isFinite(durationSec) || durationSec <= 0 || durationSec > MAX_TWIN_BENCHMARK_DURATION_SEC) {
    throw new RangeError(`benchmarkDigitalTwinThroughput: durationSec must be finite in (0, ${MAX_TWIN_BENCHMARK_DURATION_SEC}]`);
  }
  const bindings: TwinTelemetryBinding[] = [];
  for (let j = 0; j < 6; j++) {
    bindings.push({
      channelId: `joint-${j + 1}`,
      label: `Axis J${j + 1} Encoder`,
      protocol: 'opcua',
      topic: `factory/cell01/robot/j${j + 1}`,
      unit: 'deg',
      targetKind: 'joint',
      targetId: `joint_j${j + 1}`,
      minValue: -180,
      maxValue: 180,
    });
  }
  for (let s = 0; s < 50; s++) {
    bindings.push({
      channelId: `sensor-${s + 1}`,
      label: `Bearing Thermal #${s + 1}`,
      protocol: s % 2 === 0 ? 'mqtt' : 'websocket',
      topic: `factory/cell01/sensors/ch${s + 1}`,
      unit: '°C',
      targetKind: s < 30 ? 'thermal' : 'sparkline',
      targetId: `part_housing_${(s % 12) + 1}`,
      minValue: 25,
      maxValue: 110,
      warningThreshold: 78,
      criticalThreshold: 92,
    });
  }

  const runtime = new DigitalTwinRuntime(bindings, { historyCapacity: 512 });
  const totalTicks = Math.max(10, Math.round(durationSec * 100)); // 100Hz
  const scratchUniform = new Float32Array(bindings.length * TWIN_OVERLAY_FLOATS_PER_CHANNEL);

  let packetsIngested = 0;
  let maxFrameLatencyMs = 0;
  let totalUniformPackMs = 0;
  const tStart = performance.now();

  for (let tick = 0; tick < totalTicks; tick++) {
    const tsMs = tick * 10; // 10ms = 100Hz
    const tFrame0 = performance.now();
    const batch: TwinTelemetryPacket[] = [];

    for (let j = 0; j < 6; j++) {
      batch.push({
        topic: `factory/cell01/robot/j${j + 1}`,
        timestampMs: tsMs,
        value: Math.sin(tsMs * 0.002 + j) * 45,
      });
    }
    for (let s = 0; s < 50; s++) {
      const anomalySpike = s === 3 && tick > totalTicks * 0.6 ? 34 : 0;
      batch.push({
        topic: `factory/cell01/sensors/ch${s + 1}`,
        timestampMs: tsMs,
        value: 42 + (s % 10) * 2.4 + Math.sin(tsMs * 0.005 + s) * 4 + anomalySpike,
      });
    }

    runtime.ingestBatch(batch);
    packetsIngested += batch.length;

    // Pack WebGPU overlay uniforms every ~16.6ms (60fps)
    if (tick % 2 === 0) {
      const u0 = performance.now();
      runtime.packOverlayUniforms(tsMs, scratchUniform);
      totalUniformPackMs += performance.now() - u0;
    }

    const frameDt = performance.now() - tFrame0;
    if (frameDt > maxFrameLatencyMs) maxFrameLatencyMs = frameDt;
  }

  const durationMs = performance.now() - tStart;
  return {
    packetsIngested,
    channelCount: bindings.length,
    durationMs: Number(durationMs.toFixed(3)),
    avgBatchLatencyMs: Number((durationMs / totalTicks).toFixed(4)),
    maxFrameLatencyMs: Number(maxFrameLatencyMs.toFixed(4)),
    uniformPackMs: Number(totalUniformPackMs.toFixed(3)),
    meetsLatencyBudget50ms: maxFrameLatencyMs < 50,
    anomalyCount: runtime.getAnomalyHistory().length,
  };
}
