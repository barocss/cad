import { useState } from 'react';
import { FEA_MATERIALS } from '@barocss/cad';
import type {
  SimulationDisplayField,
  SimulationFaceTarget,
  SimulationForceLoad,
  SimulationLoadDirection,
  SimulationMaterialId,
  SimulationStudyDoc,
  StudioDoc,
} from '@barocss/cad-model/doc';
import { defaultSimulationStudy, type BodyResult } from '@barocss/cad-model/engine';
import type { FaceRef } from '../viewport/renderer';
import {
  buildAutoCantileverStudy,
  type StudioSimulationOutcome,
} from '../viewport/simulationFea';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { CONTROL, FIELD, NUM, TICK } from './panelStyles';

export interface SimulateWorkspacePanelProps {
  doc: StudioDoc;
  bodies: readonly BodyResult[];
  selectedFaces: readonly FaceRef[];
  outcome: StudioSimulationOutcome | null;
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
  outcome,
  overlayEnabled,
  onOverlayEnabled,
  onCommitStudy,
  onSolve,
  onClearResults,
}: SimulateWorkspacePanelProps) {
  const study: SimulationStudyDoc = doc.simulation ?? defaultSimulationStudy();
  const [draftForceN, setDraftForceN] = useState(250);
  const [draftDirection, setDraftDirection] = useState<SimulationLoadDirection>('-z');

  const picked = faceTargetFromPick(bodies, selectedFaces[0]);
  const matSpec = FEA_MATERIALS[study.material];
  const activeField: SimulationDisplayField = study.displayField ?? 'vonMises';
  const canSolve = bodies.some(b => b.mesh.indices.length > 0)
    && study.fixedFaces.length > 0
    && (study.loads.length > 0 || !!study.gravity);

  const updateStudy = (patch: Partial<SimulationStudyDoc>, autoSolve = false) => {
    const next: SimulationStudyDoc = { ...study, ...patch, version: 1 };
    onCommitStudy(next);
    if (autoSolve) onSolve(next);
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
    if (!picked || !(draftForceN > 0)) return;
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

  const statusBadge = outcome?.ok
    ? outcome.passesTargetSf ? 'PASS' : 'BELOW TARGET'
    : canSolve ? 'READY' : 'SETUP';

  return (
    <aside className="card props" aria-label="Simulate" data-simulate-workspace-panel="true">
      <div className="card-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span>SIMULATE · STRUCTURAL FEA</span>
        <span
          className="mono"
          data-simulate-status={statusBadge}
          style={{
            fontSize: 10,
            padding: '1px 6px',
            borderRadius: 99,
            background: outcome?.ok
              ? outcome.passesTargetSf ? 'rgba(34,197,94,0.18)' : 'rgba(239,68,68,0.2)'
              : 'rgba(148,163,184,0.16)',
            color: outcome?.ok
              ? outcome.passesTargetSf ? '#4ade80' : '#f87171'
              : '#cbd5e1',
          }}
        >
          {statusBadge}
        </span>
      </div>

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
        <div className="block-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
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
            padding: '5px 7px',
            borderRadius: 6,
            background: 'rgba(255,255,255,0.03)',
            border: '1px solid var(--border-subtle, rgba(255,255,255,0.08))',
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
            disabled={!picked}
            onClick={addForceLoad}
          >
            + Force Load
          </Button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginTop: 6 }}>
          <label className="muted small" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span>Force (N)</span>
            <Input
              type="number"
              aria-label="Force magnitude Newtons"
              min={1}
              step={10}
              value={draftForceN}
              onChange={e => { const v = Number(e.target.value); if (Number.isFinite(v) && v > 0) setDraftForceN(v); }}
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
                  style={{ width: 64, height: 22, fontSize: 11 }}
                  min={1}
                  step={10}
                  value={load.magnitudeN}
                  onChange={e => updateLoadMagnitude(load.id, Number(e.target.value))}
                  onKeyDown={e => e.stopPropagation()}
                />
                <span className="mono" style={{ fontSize: 10 }}>N</span>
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
            <div className="kv">
              <span>Max Von Mises</span>
              <span className="mono">{outcome.fea.maxVonMisesMPa.toFixed(2)} MPa / {outcome.material.yieldStrengthMPa} MPa</span>
            </div>
            <div className="kv">
              <span>Min Safety Factor</span>
              <span className="mono" style={{ color: outcome.passesTargetSf ? '#4ade80' : '#f87171' }}>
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
          </div>
        )}
      </div>
    </aside>
  );
}
