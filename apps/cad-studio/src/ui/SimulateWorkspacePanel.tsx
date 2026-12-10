import { useState } from 'react';
import { FEA_MATERIALS } from '@barocss/cad-cae';
import type {
  SimulationDisplayField,
  SimulationFaceTarget,
  SimulationForceLoad,
  SimulationLoadDirection,
  SimulationMaterialId,
  SimulationStudyDoc,
  SimulationTelemetryBindingDoc,
  SimulationTelemetryProtocol,
  StudioDoc,
} from '@barocss/cad-model/doc';
import { defaultSimulationStudy, type BodyResult } from '@barocss/cad-model/engine';
import type { FaceRef } from '../viewport/renderer';
import {
  buildAutoCantileverStudy,
  type StudioSimulationOutcome,
} from '../viewport/simulationFea';
import {
  buildAutoTelemetryBindings,
  type StudioDigitalTwinSession,
} from '../viewport/simulationDigitalTwin';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { CONTROL, FIELD, NUM, TICK } from './panelStyles';
import {
  formatWorkspaceReportCsv,
  WorkspaceKpiGrid,
  WorkspaceReportExportBar,
} from './WorkspaceKpiCard';

export interface SimulateWorkspacePanelProps {
  doc: StudioDoc;
  bodies: readonly BodyResult[];
  selectedFaces: readonly FaceRef[];
  mode: 'fea' | 'twin';
  onMode(mode: 'fea' | 'twin'): void;
  outcome: StudioSimulationOutcome | null;
  digitalTwinSession: StudioDigitalTwinSession | null;
  twinReplayIndex: number;
  onTwinReplayIndex(index: number): void;
  overlayEnabled: boolean;
  onOverlayEnabled(enabled: boolean): void;
  onCommitStudy(nextStudy: SimulationStudyDoc): void;
  onSolve(studyOverride?: SimulationStudyDoc): void;
  onClearResults(): void;
}

const MATERIAL_OPTIONS: readonly { id: SimulationMaterialId; label: string }[] = [
  { id: 'aluminum-6061', label: 'Aluminum 6061-T6' },
  { id: 'steel-a36', label: 'Structural Steel A36' },
  { id: 'stainless-304', label: 'Stainless Steel 304' },
  { id: 'titanium-ti6al4v', label: 'Titanium Ti-6Al-4V' },
  { id: 'abs', label: 'ABS Thermoplastic' },
];

const DIRECTION_OPTIONS: readonly { id: SimulationLoadDirection; label: string }[] = [
  { id: 'normal', label: 'Face Normal (Inward)' },
  { id: '-z', label: '-Z (Down)' },
  { id: '+z', label: '+Z (Up)' },
  { id: '-y', label: '-Y' },
  { id: '+y', label: '+Y' },
  { id: '-x', label: '-X' },
  { id: '+x', label: '+X' },
];

const DISPLAY_FIELDS: readonly { id: SimulationDisplayField; label: string }[] = [
  { id: 'vonMises', label: 'Von Mises' },
  { id: 'safetyFactor', label: 'Safety Factor' },
  { id: 'displacement', label: 'Displacement' },
];

function faceTargetFromPick(bodies: readonly BodyResult[], ref: FaceRef | undefined): {
  target: SimulationFaceTarget;
  areaMM2: number;
} | null {
  if (!ref) return null;
  const body = bodies[ref.body];
  const face = body?.mesh.faces[ref.face];
  if (!body || !face) return null;
  return {
    target: {
      bodyKey: body.key,
      face: face.name,
      centroid: [
        Number(face.centroid[0].toFixed(3)),
        Number(face.centroid[1].toFixed(3)),
        Number(face.centroid[2].toFixed(3)),
      ],
      normal: [
        Number(face.normal[0].toFixed(4)),
        Number(face.normal[1].toFixed(4)),
        Number(face.normal[2].toFixed(4)),
      ],
    },
    areaMM2: face.area,
  };
}

export function SimulateWorkspacePanel({
  doc,
  bodies,
  selectedFaces,
  mode,
  onMode,
  outcome,
  digitalTwinSession,
  twinReplayIndex,
  onTwinReplayIndex,
  overlayEnabled,
  onOverlayEnabled,
  onCommitStudy,
  onSolve,
  onClearResults,
}: SimulateWorkspacePanelProps) {
  const study: SimulationStudyDoc = doc.simulation ?? defaultSimulationStudy();
  const [draftForceText, setDraftForceText] = useState('250');
  const draftForceN = Number(draftForceText);
  const validDraftForce = draftForceText.trim() !== '' && Number.isFinite(draftForceN) && draftForceN > 0;
  const [draftDirection, setDraftDirection] = useState<SimulationLoadDirection>('-z');
  const [draftSensorLabel, setDraftSensorLabel] = useState('Bearing Temp');
  const [draftSensorProtocol, setDraftSensorProtocol] = useState<SimulationTelemetryProtocol>('mqtt');
  const [draftSensorTopic, setDraftSensorTopic] = useState('factory/cell1/sensor/temp_c');

  const picked = faceTargetFromPick(bodies, selectedFaces[0]);
  const matSpec = FEA_MATERIALS[study.material];
  const activeField: SimulationDisplayField = study.displayField ?? 'vonMises';
  const canSolve = bodies.some(b => b.mesh.indices.length > 0)
    && study.fixedFaces.length > 0
    && (study.loads.length > 0 || !!study.gravity);
  const telemetryBindings = study.telemetryBindings ?? [];
  const activeTwinFrame = digitalTwinSession
    ? digitalTwinSession.frames[Math.max(0, Math.min(digitalTwinSession.frames.length - 1, twinReplayIndex))]
    : null;

  const updateStudy = (patch: Partial<SimulationStudyDoc>, autoSolve = false) => {
    const next: SimulationStudyDoc = { ...study, ...patch, version: 1 };
    onCommitStudy(next);
    if (autoSolve) onSolve(next);
  };

  const addTelemetrySensor = () => {
    if (!picked || !draftSensorLabel.trim() || !draftSensorTopic.trim()) return;
    const nextBinding: SimulationTelemetryBindingDoc = {
      id: `twin-${telemetryBindings.length + 1}-${Date.now().toString(36).slice(-4)}`,
      label: draftSensorLabel.trim(),
      protocol: draftSensorProtocol,
      topic: draftSensorTopic.trim(),
      unit: '°C',
      target: picked.target,
      minValue: 25,
      maxValue: 95,
      warningThreshold: 70,
      criticalThreshold: 84,
    };
    updateStudy({ telemetryBindings: [...telemetryBindings, nextBinding] });
    onOverlayEnabled(true);
  };

  const removeTelemetrySensor = (id: string) => {
    updateStudy({ telemetryBindings: telemetryBindings.filter(b => b.id !== id) });
  };

  const runAutoTwinBind = () => {
    const auto = buildAutoTelemetryBindings(bodies);
    if (!auto.length) return;
    updateStudy({ telemetryBindings: auto });
    onOverlayEnabled(true);
    onTwinReplayIndex(12);
  };

  const addFixedFace = () => {
    if (!picked) return;
    if (study.fixedFaces.some(f => f.bodyKey === picked.target.bodyKey && f.face === picked.target.face)) return;
    updateStudy({ fixedFaces: [...study.fixedFaces, picked.target] });
  };

  const removeFixedFace = (index: number) => {
    updateStudy({ fixedFaces: study.fixedFaces.filter((_, i) => i !== index) });
  };

  const addForceLoad = () => {
    if (!picked || !validDraftForce) return;
    const nextId = `load-${study.loads.length + 1}-${Date.now().toString(36).slice(-4)}`;
    const nextLoad: SimulationForceLoad = {
      id: nextId,
      target: picked.target,
      magnitudeN: draftForceN,
      direction: draftDirection,
    };
    updateStudy({ loads: [...study.loads, nextLoad] });
  };

  const removeLoad = (id: string) => {
    updateStudy({ loads: study.loads.filter(l => l.id !== id) });
  };

  const updateLoadMagnitude = (id: string, magnitudeN: number) => {
    if (!(magnitudeN > 0) || !Number.isFinite(magnitudeN)) return;
    updateStudy({
      loads: study.loads.map(l => (l.id === id ? { ...l, magnitudeN } : l)),
    });
  };

  const runAutoCantilever = () => {
    const next = buildAutoCantileverStudy(bodies, study);
    if (!next) return;
    onCommitStudy(next);
    onOverlayEnabled(true);
    onSolve(next);
  };

  const feaConverged = !!outcome?.ok && outcome.fea.converged;
  const statusBadge = mode === 'twin'
    ? activeTwinFrame
      ? activeTwinFrame.hasAnomaly ? 'ALERT' : 'LIVE'
      : 'SETUP'
    : outcome?.ok
      ? !feaConverged ? 'UNCONVERGED' : outcome.passesTargetSf ? 'PASS' : 'BELOW TARGET'
      : canSolve ? 'READY' : 'SETUP';

  const badgeGood = mode === 'twin'
    ? !!activeTwinFrame && !activeTwinFrame.hasAnomaly
    : feaConverged && outcome.passesTargetSf;
  const badgeWarn = mode === 'twin'
    ? !!activeTwinFrame?.hasAnomaly
    : !!outcome?.ok && (!feaConverged || !outcome.passesTargetSf);

  return (
    <aside className="card props" aria-label="Simulate" data-simulate-workspace-panel="true">
      <div className="card-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <span>{mode === 'twin' ? 'SIMULATE · DIGITAL TWIN' : 'SIMULATE · STRUCTURAL FEA'}</span>
        <span
          className="mono"
          data-simulate-status={statusBadge}
          style={{
            fontSize: 11,
            fontWeight: 600,
            padding: '2px 7px',
            borderRadius: 99,
            border: badgeGood
              ? '1px solid color-mix(in srgb, var(--ok) 35%, transparent)'
              : badgeWarn
                ? '1px solid color-mix(in srgb, var(--studio-danger) 35%, transparent)'
                : '1px solid var(--line-soft)',
            background: badgeGood
              ? 'color-mix(in srgb, var(--ok) 14%, transparent)'
              : badgeWarn
                ? 'color-mix(in srgb, var(--studio-danger) 14%, transparent)'
                : 'var(--studio-field)',
            color: badgeGood ? 'var(--ok)' : badgeWarn ? 'var(--studio-danger)' : 'var(--text-2)',
          }}
        >
          {statusBadge}
        </span>
      </div>

      <div role="tablist" aria-label="Simulate mode" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, marginTop: 6, marginBottom: 4 }}>
        <Button
          type="button"
          role="tab"
          aria-selected={mode === 'fea'}
          size="xs"
          variant={mode === 'fea' ? 'secondary' : 'outline'}
          data-simulate-mode="fea"
          onClick={() => onMode('fea')}
        >
          Structural FEA
        </Button>
        <Button
          type="button"
          role="tab"
          aria-selected={mode === 'twin'}
          size="xs"
          variant={mode === 'twin' ? 'secondary' : 'outline'}
          data-simulate-mode="twin"
          onClick={() => onMode('twin')}
        >
          Digital Twin
        </Button>
      </div>

      {mode === 'twin' && (
        <div data-simulate-twin-panel="true">
          <div className="block" style={{ marginTop: 6 }}>
            <div className="block-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span>B-REP SENSOR BINDING (.bcad)</span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-simulate-twin-autobind="true"
                disabled={!bodies.some(b => b.mesh.indices.length > 0)}
                onClick={runAutoTwinBind}
              >
                Auto-Bind &amp; Stream
              </Button>
            </div>
            <div
              className="muted small"
              style={{
                marginTop: 4,
                padding: '6px 8px',
                borderRadius: 6,
                background: 'var(--studio-field)',
                border: '1px solid var(--line-soft)',
              }}
              data-simulate-picked-face={picked ? picked.target.face : ''}
            >
              {picked ? (
                <>
                  Picked Face: <span className="mono">{picked.target.face}</span> ({picked.areaMM2.toFixed(1)} mm²)
                </>
              ) : (
                'Click any B-Rep face in the 3D viewport to bind an IoT telemetry sensor.'
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 96px', gap: 6, marginTop: 6 }}>
              <label className="muted small" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span>Sensor Label</span>
                <Input
                  type="text"
                  aria-label="Telemetry sensor label"
                  value={draftSensorLabel}
                  onChange={e => setDraftSensorLabel(e.target.value)}
                  onKeyDown={e => e.stopPropagation()}
                />
              </label>
              <label className="muted small" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span>Protocol</span>
                <NativeSelect
                  className="w-full max-w-full"
                  aria-label="Telemetry protocol"
                  value={draftSensorProtocol}
                  onChange={e => setDraftSensorProtocol(e.target.value as SimulationTelemetryProtocol)}
                >
                  <option value="mqtt">MQTT</option>
                  <option value="opcua">OPC-UA</option>
                  <option value="websocket">WebSocket</option>
                </NativeSelect>
              </label>
            </div>
            <label className="muted small" style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 4 }}>
              <span>Topic / Node</span>
              <Input
                type="text"
                aria-label="Telemetry topic"
                value={draftSensorTopic}
                onChange={e => setDraftSensorTopic(e.target.value)}
                onKeyDown={e => e.stopPropagation()}
              />
            </label>
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <Button
                type="button"
                size="xs"
                variant="secondary"
                data-simulate-twin-add="true"
                disabled={!picked}
                onClick={addTelemetrySensor}
              >
                + Bind Sensor to Face
              </Button>
              {digitalTwinSession && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => onOverlayEnabled(!overlayEnabled)}
                >
                  {overlayEnabled ? 'Hide 3D Thermal' : 'Show 3D Thermal'}
                </Button>
              )}
            </div>
          </div>

          <div className="block" style={{ marginTop: 8 }}>
            <div className="block-title">BOUND SENSORS ({telemetryBindings.length})</div>
            {telemetryBindings.length === 0 && (
              <div className="muted small">No sensors bound yet. Click Auto-Bind &amp; Stream or pick a face.</div>
            )}
            {telemetryBindings.map(b => {
              const ch = activeTwinFrame?.channels.find(c => c.channelId === b.id);
              const anc = digitalTwinSession?.anchorResolutions.find(a => a.id === b.id);
              return (
                <div key={b.id} className="kv" style={{ alignItems: 'center', marginTop: 4, gap: 4 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 99, background: ch?.colorHex ?? '#38bdf8', display: 'inline-block' }} />
                    <span>{b.label}</span>
                    <span className="muted">({b.target.face})</span>
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {ch && (
                      <span className="mono" style={{ fontSize: 11, color: ch.severity === 'critical' ? 'var(--studio-danger)' : ch.severity === 'warning' ? 'var(--warn)' : 'var(--ok)' }}>
                        {ch.value}{ch.unit}
                      </span>
                    )}
                    {anc && <span className="muted mono whitespace-nowrap shrink-0" style={{ fontSize: 11 }}>{anc.strategy}</span>}
                    <Button type="button" size="xs" variant="ghost" aria-label={`Remove sensor ${b.label}`} onClick={() => removeTelemetrySensor(b.id)}>
                      ×
                    </Button>
                  </span>
                </div>
              );
            })}
          </div>

          {digitalTwinSession && activeTwinFrame && (
            <div className="block" style={{ marginTop: 8 }} data-simulate-twin-replay="true">
              <div className="block-title">TIME-TRAVEL REPLAY &amp; 3D THERMAL MAP</div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
                <span className="muted small">Time</span>
                <input
                  type="range"
                  aria-label="Digital twin 3D replay scrubber"
                  min={0}
                  max={Math.max(0, digitalTwinSession.frames.length - 1)}
                  step={1}
                  value={twinReplayIndex}
                  onChange={e => onTwinReplayIndex(Number(e.target.value))}
                  style={{ flex: 1 }}
                />
                <span className="mono" style={{ fontSize: 11 }}>{activeTwinFrame.elapsedSec.toFixed(2)} s</span>
              </label>
              <div className="kv" style={{ marginTop: 4 }}>
                <span>Peak Surface Temp</span>
                <span className="mono" style={{ color: activeTwinFrame.hasAnomaly ? 'var(--studio-danger)' : 'var(--ok)' }}>
                  {activeTwinFrame.maxTempC.toFixed(1)} °C · {digitalTwinSession.anomalyCount} alerts
                </span>
              </div>
              <div className="kv">
                <span>Ring Buffer</span>
                <span className="mono">{digitalTwinSession.packetsIngested} pkts · TNP v3 anchored</span>
              </div>
              <div style={{ marginTop: 6, background: 'var(--studio-field)', borderRadius: 6, padding: 6, border: '1px solid var(--line-soft)' }}>
                <svg viewBox="0 0 300 58" width="100%" height="58" aria-label="Digital twin thermal replay sparkline">
                  <text x="8" y="10" fill="var(--text-2)" fontFamily="ui-monospace, monospace" fontSize="8.5">
                    Primary Sensor Thermal History (°C) · 2.0s Duty Cycle
                  </text>
                  <polyline fill="none" stroke="var(--warn)" strokeWidth="1.8" points={digitalTwinSession.sparklinePoints} />
                  {(() => {
                    const px = 8 + (twinReplayIndex / Math.max(1, digitalTwinSession.frames.length - 1)) * 284;
                    return <line x1={px.toFixed(1)} y1="14" x2={px.toFixed(1)} y2="52" stroke="var(--accent)" strokeWidth="1.4" strokeDasharray="3,2" />;
                  })()}
                </svg>
              </div>
            </div>
          )}
        </div>
      )}

      {mode === 'fea' && <>
      <div className="block" style={{ marginTop: 6 }}>
        <div className="block-title">MATERIAL &amp; STUDY (.bcad)</div>
        <label className={FIELD}>
          <span>Material</span>
          <NativeSelect
            className={CONTROL}
            aria-label="Simulation material"
            value={study.material}
            onChange={e => updateStudy({ material: e.target.value as SimulationMaterialId }, !!outcome?.ok)}
          >
            {MATERIAL_OPTIONS.map(m => (
              <option key={m.id} value={m.id}>{m.label}</option>
            ))}
          </NativeSelect>
        </label>
        <div className="muted small" style={{ marginTop: 2 }}>
          E = {(matSpec.youngsModulusMPa / 1000).toFixed(1)} GPa · ν = {matSpec.poissonsRatio} · Yield = {matSpec.yieldStrengthMPa} MPa
        </div>
        <label className={FIELD} style={{ marginTop: 4 }}>
          <span>Target SF</span>
          <span className={NUM}>
            <Input
              type="number"
              aria-label="Target safety factor"
              min={1}
              max={10}
              step={0.1}
              value={study.targetSafetyFactor ?? 2.0}
              onChange={e => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v > 0) updateStudy({ targetSafetyFactor: v }, !!outcome?.ok);
              }}
              onKeyDown={e => e.stopPropagation()}
            />
            <em>×</em>
          </span>
        </label>
        <label className={FIELD}>
          <span>Mesh Grid</span>
          <NativeSelect
            className={CONTROL}
            aria-label="FEA mesh resolution"
            value={String(study.meshDivisions ?? 10)}
            onChange={e => updateStudy({ meshDivisions: Number(e.target.value) }, !!outcome?.ok)}
          >
            <option value="8">Coarse (8 div · Fast)</option>
            <option value="10">Medium (10 div · Balanced)</option>
            <option value="14">Fine (14 div · High detail)</option>
          </NativeSelect>
        </label>
        <label className={FIELD}>
          <span>Gravity (-Z)</span>
          <input
            type="checkbox"
            className={TICK}
            aria-label="Enable self-weight gravity"
            checked={!!study.gravity}
            onChange={e => updateStudy({ gravity: e.target.checked }, !!outcome?.ok)}
          />
        </label>
      </div>

      <div className="block" style={{ marginTop: 8 }}>
        <div className="block-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span>B-REP BOUNDARY CONDITIONS</span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-simulate-auto-cantilever="true"
            disabled={!bodies.some(b => b.mesh.indices.length > 0)}
            onClick={runAutoCantilever}
          >
            Auto-Setup &amp; Solve
          </Button>
        </div>

        <div
          className="muted small"
          style={{
            marginTop: 4,
            padding: '6px 8px',
            borderRadius: 6,
            background: 'var(--studio-field)',
            border: '1px solid var(--line-soft)',
          }}
          data-simulate-picked-face={picked ? picked.target.face : ''}
        >
          {picked ? (
            <>
              Picked Face: <span className="mono">{picked.target.face}</span> ({picked.areaMM2.toFixed(1)} mm²)
            </>
          ) : (
            'Click any B-Rep face in the 3D viewport to assign a Fixed Support or Force Load.'
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            data-simulate-add-fixed="true"
            disabled={!picked}
            onClick={addFixedFace}
          >
            + Fixed Support
          </Button>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            data-simulate-add-load="true"
            disabled={!picked || !validDraftForce}
            onClick={addForceLoad}
          >
            + Force Load
          </Button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 6, marginTop: 6 }}>
          <label className="muted small" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span>Force (N)</span>
            <Input
              type="number"
              aria-label="Force magnitude Newtons"
              min={1}
              step={10}
              value={draftForceText}
              onChange={e => setDraftForceText(e.target.value)}
              onBlur={() => { if (validDraftForce) setDraftForceText(String(draftForceN)); }}
              onKeyDown={e => e.stopPropagation()}
            />
          </label>
          <label className="muted small" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span>Direction</span>
            <NativeSelect
              className={CONTROL}
              aria-label="Force load direction"
              value={draftDirection}
              onChange={e => setDraftDirection(e.target.value as SimulationLoadDirection)}
            >
              {DIRECTION_OPTIONS.map(d => (
                <option key={d.id} value={d.id}>{d.label}</option>
              ))}
            </NativeSelect>
          </label>
        </div>

        <div style={{ marginTop: 8 }}>
          <div className="muted small" style={{ fontWeight: 600 }}>Fixed Supports ({study.fixedFaces.length})</div>
          {study.fixedFaces.length === 0 && <div className="muted small">None assigned yet.</div>}
          {study.fixedFaces.map((f, idx) => (
            <div key={`${f.bodyKey}:${f.face}`} className="kv" style={{ alignItems: 'center', marginTop: 2 }}>
              <span className="mono" style={{ fontSize: 11 }}>{f.face}</span>
              <Button type="button" size="xs" variant="ghost" aria-label={`Remove fixed support ${f.face}`} onClick={() => removeFixedFace(idx)}>
                Remove
              </Button>
            </div>
          ))}
        </div>

        <div style={{ marginTop: 8 }}>
          <div className="muted small" style={{ fontWeight: 600 }}>Force Loads ({study.loads.length})</div>
          {study.loads.length === 0 && <div className="muted small">None assigned yet.</div>}
          {study.loads.map(load => (
            <div key={load.id} className="kv" style={{ alignItems: 'center', gap: 4, marginTop: 2 }}>
              <span className="mono" style={{ fontSize: 11 }}>
                {load.target.face} · {load.direction}
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Input
                  type="number"
                  aria-label={`Load magnitude for ${load.target.face}`}
                  className="w-16 text-right"
                  min={1}
                  step={10}
                  value={load.magnitudeN}
                  onChange={e => updateLoadMagnitude(load.id, Number(e.target.value))}
                  onKeyDown={e => e.stopPropagation()}
                />
                <span className="mono" style={{ fontSize: 11 }}>N</span>
                <Button type="button" size="xs" variant="ghost" aria-label={`Remove load ${load.id}`} onClick={() => removeLoad(load.id)}>
                  ×
                </Button>
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="block" style={{ marginTop: 10 }}>
        <div className="block-title">SOLVER &amp; 3D WEBGPU OVERLAY</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
          <Button
            type="button"
            size="sm"
            variant="default"
            data-simulate-solve-btn="true"
            disabled={!canSolve}
            onClick={() => { onOverlayEnabled(true); onSolve(); }}
          >
            Solve FEA
          </Button>
          {outcome?.ok && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onOverlayEnabled(!overlayEnabled)}
            >
              {overlayEnabled ? 'Hide 3D Map' : 'Show 3D Map'}
            </Button>
          )}
          {outcome && (
            <Button type="button" size="sm" variant="ghost" onClick={onClearResults}>
              Clear
            </Button>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 8 }}>
          {DISPLAY_FIELDS.map(f => (
            <Button
              key={f.id}
              type="button"
              size="xs"
              variant={activeField === f.id ? 'secondary' : 'outline'}
              data-simulate-field={f.id}
              onClick={() => updateStudy({ displayField: f.id }, !!outcome?.ok)}
            >
              {f.label}
            </Button>
          ))}
        </div>

        {outcome && !outcome.ok && (
          <div role="alert" className="diag" style={{ marginTop: 8 }}>{outcome.message}</div>
        )}

        {outcome?.ok && (
          <div style={{ marginTop: 8 }} data-simulate-results="true">
            {!outcome.fea.converged && (
              <div role="status" className="diag" style={{ marginBottom: 6 }} data-simulate-unconverged="true">
                PCG solver reached max iterations — try a finer Mesh Grid or assign larger planar faces for Fixed Support and Force Load.
              </div>
            )}
            <WorkspaceKpiGrid
              workspace="simulate"
              metrics={[
                {
                  id: 'von-mises',
                  label: 'Von Mises',
                  value: `${outcome.fea.maxVonMisesMPa >= 10000 ? outcome.fea.maxVonMisesMPa.toExponential(1) : outcome.fea.maxVonMisesMPa.toFixed(1)} MPa`,
                  sub: `Yield ${outcome.material.yieldStrengthMPa} MPa`,
                  tone: outcome.fea.converged && outcome.fea.maxVonMisesMPa <= outcome.material.yieldStrengthMPa ? 'neutral' : 'error',
                },
                {
                  id: 'safety-factor',
                  label: 'Safety',
                  value: `${outcome.fea.minSafetyFactor.toFixed(2)}×`,
                  sub: `Target ${outcome.targetSafetyFactor.toFixed(1)}×`,
                  badge: !outcome.fea.converged ? 'WARN' : outcome.passesTargetSf ? 'PASS' : 'LOW',
                  tone: outcome.fea.converged && outcome.passesTargetSf ? 'ok' : 'error',
                },
                {
                  id: 'displacement',
                  label: 'Disp.',
                  value: `${outcome.fea.maxDisplacementMM >= 1000 ? outcome.fea.maxDisplacementMM.toExponential(1) : outcome.fea.maxDisplacementMM.toFixed(3)} mm`,
                  sub: `${outcome.solveTimeMs} ms`,
                  tone: 'neutral',
                },
              ]}
            />
            <div className="kv" style={{ marginTop: 6 }}>
              <span>Max Von Mises</span>
              <span className="mono">{outcome.fea.maxVonMisesMPa.toFixed(2)} MPa / {outcome.material.yieldStrengthMPa} MPa</span>
            </div>
            <div className="kv">
              <span>Min Safety Factor</span>
              <span className="mono" style={{ color: outcome.passesTargetSf ? 'var(--ok)' : 'var(--studio-danger)' }}>
                {outcome.fea.minSafetyFactor.toFixed(2)}× (target {outcome.targetSafetyFactor.toFixed(1)}×)
              </span>
            </div>
            <div className="kv">
              <span>Max Displacement</span>
              <span className="mono">{outcome.fea.maxDisplacementMM.toFixed(4)} mm</span>
            </div>
            <div className="kv">
              <span>Mesh &amp; PCG</span>
              <span className="mono">{outcome.elementCount} H8 · {outcome.fea.dofCount.toLocaleString()} DOF · {outcome.fea.iterations} it ({outcome.solveTimeMs} ms)</span>
            </div>
            <div className="kv">
              <span>Equilibrium</span>
              <span className="mono">
                {outcome.fea.converged ? 'CONVERGED' : 'MAX ITER'} · |ΣF| {outcome.reactionBalanceErrN} N · {outcome.fixedNodeCount} fix / {outcome.loadedNodeCount} load
              </span>
            </div>
            <WorkspaceReportExportBar
              workspace="simulate"
              jsonFilename="barocss-simulate-fea-report.json"
              csvFilename="barocss-simulate-fea-report.csv"
              buildJson={() => ({
                workspace: 'simulate',
                mode: 'fea',
                material: study.material,
                yieldStrengthMPa: outcome.material.yieldStrengthMPa,
                targetSafetyFactor: outcome.targetSafetyFactor,
                passesTargetSf: outcome.passesTargetSf,
                maxVonMisesMPa: outcome.fea.maxVonMisesMPa,
                minSafetyFactor: outcome.fea.minSafetyFactor,
                maxDisplacementMM: outcome.fea.maxDisplacementMM,
                elementCount: outcome.elementCount,
                dofCount: outcome.fea.dofCount,
                iterations: outcome.fea.iterations,
                converged: outcome.fea.converged,
                solveTimeMs: outcome.solveTimeMs,
                reactionBalanceErrN: outcome.reactionBalanceErrN,
              })}
              buildCsv={() => formatWorkspaceReportCsv([
                {
                  metric: 'Max Von Mises Stress',
                  value: outcome.fea.maxVonMisesMPa.toFixed(4),
                  unit: 'MPa',
                  status: outcome.fea.maxVonMisesMPa <= outcome.material.yieldStrengthMPa ? 'OK' : 'EXCEEDS_YIELD',
                },
                {
                  metric: 'Min Safety Factor',
                  value: outcome.fea.minSafetyFactor.toFixed(4),
                  unit: 'x',
                  status: outcome.passesTargetSf ? 'PASS' : 'FAIL',
                },
                {
                  metric: 'Max Displacement',
                  value: outcome.fea.maxDisplacementMM.toFixed(6),
                  unit: 'mm',
                  status: 'INFO',
                },
                {
                  metric: 'Solver Convergence',
                  value: outcome.fea.iterations,
                  unit: 'iterations',
                  status: outcome.fea.converged ? 'CONVERGED' : 'MAX_ITER',
                },
              ])}
            />
          </div>
        )}
      </div>
      </>}
    </aside>
  );
}
