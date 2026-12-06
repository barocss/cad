import { useMemo, useState } from 'react';
import {
  NativeGeometryQueryController,
  buildAcceptedNativeGeometryModel,
  buildNativeQueryStudioDoc,
  runNativePointTangentQualification,
  type NativeGeometryObjectId,
  type NativePointTangentQualificationReport,
  type NativeQueryResult,
} from '@barocss/cad-model/app';
import type { SurfaceBoundary } from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

export interface NativePointTangentPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

const OBJECT_OPTIONS: readonly { id: NativeGeometryObjectId; label: string }[] = [
  { id: 'cyl_patch_q1', label: 'Quarter-Cylinder Surface' },
  { id: 'arc_xy_q1', label: 'XY Quarter-Arc Curve' },
  { id: 'asym_plane', label: 'Asymmetric Plane' },
  { id: 'c0_kink_curve', label: 'C0 Knot Curve' },
  { id: 'singular_pinch_surface', label: 'Singular Pinch Surface' },
];

const BOUNDARY_OPTIONS: readonly SurfaceBoundary[] = ['v-min', 'u-max', 'v-max', 'u-min'];

function fmtVec3(v: readonly [number, number, number]): string {
  return `(${v[0].toFixed(3)}, ${v[1].toFixed(3)}, ${v[2].toFixed(3)})`;
}

export function NativePointTangentPanel({ onCommit }: NativePointTangentPanelProps) {
  const controller = useMemo(
    () => new NativeGeometryQueryController(buildAcceptedNativeGeometryModel(), 'cyl_patch_q1', 'cyl_patch_q1'),
    [],
  );

  const [inspectedId, setInspectedId] = useState<NativeGeometryObjectId>('cyl_patch_q1');
  const [surfaceMode, setSurfaceMode] = useState<'uv' | 'boundary'>('boundary');
  const [boundary, setBoundary] = useState<SurfaceBoundary>('v-max');
  const [paramText, setParamText] = useState('11.4');
  const [vText, setVText] = useState('4.25');
  const [result, setResult] = useState<NativeQueryResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [report, setReport] = useState<NativePointTangentQualificationReport | null>(null);

  const isCurve = inspectedId === 'arc_xy_q1' || inspectedId === 'c0_kink_curve';

  const selectObject = (nextId: NativeGeometryObjectId) => {
    controller.setInspectedId(nextId);
    setInspectedId(nextId);
    setResult(null);
    setErrorMsg(null);
    if (nextId === 'arc_xy_q1') setParamText('3.5');
    else if (nextId === 'c0_kink_curve') setParamText('4.0');
    else if (nextId === 'cyl_patch_q1') {
      setParamText('11.4');
      setVText('4.25');
    } else if (nextId === 'asym_plane') {
      setParamText('1.5');
      setVText('6.5');
    } else if (nextId === 'singular_pinch_surface') {
      setParamText('3.0');
      setVText('2.0');
    }
  };

  const evaluateExplicit = () => {
    const p = Number(paramText);
    const v = Number(vText);
    const req = isCurve
      ? { parameter: p }
      : surfaceMode === 'boundary'
        ? { boundary, parameter: p }
        : { u: p, v };
    const out = controller.queryNative(req);
    const snap = controller.nativeQuery();
    setResult(snap.result);
    setErrorMsg(out.ok ? null : `[${out.errorCode ?? 'ERROR'}] ${out.errorMessage ?? 'Query failed.'}`);
  };

  const runSuite = () => {
    onCommit(buildNativeQueryStudioDoc(), true);
    const r = runNativePointTangentQualification();
    setReport(r);
    controller.setInspectedId('cyl_patch_q1');
    setInspectedId('cyl_patch_q1');
    setSurfaceMode('boundary');
    setBoundary('v-max');
    setParamText('11.4');
    const out = controller.queryNative({ boundary: 'v-max', parameter: 11.4 });
    setResult(out.result ?? null);
    setErrorMsg(null);
  };

  return (
    <div className="block" data-native-d1-panel="true">
      <div className="block-title">NATIVE EVALUATION (POINT &amp; D1)</div>
      <div className="kv">
        <span>Inspected / Shown</span>
        <span className="mono">{inspectedId} · cyl_patch_q1</span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        {OBJECT_OPTIONS.map(o => (
          <Button
            key={o.id}
            type="button"
            size="xs"
            variant={inspectedId === o.id ? 'secondary' : 'outline'}
            onClick={() => selectObject(o.id)}
          >
            {o.label}
          </Button>
        ))}
      </div>

      {!isCurve && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
          <Button
            type="button"
            size="xs"
            variant={surfaceMode === 'uv' ? 'secondary' : 'outline'}
            onClick={() => setSurfaceMode('uv')}
          >
            Surface (U, V)
          </Button>
          <Button
            type="button"
            size="xs"
            variant={surfaceMode === 'boundary' ? 'secondary' : 'outline'}
            onClick={() => setSurfaceMode('boundary')}
          >
            Oriented Boundary
          </Button>
          {surfaceMode === 'boundary' &&
            BOUNDARY_OPTIONS.map(b => (
              <Button
                key={b}
                type="button"
                size="xs"
                variant={boundary === b ? 'secondary' : 'outline'}
                onClick={() => setBoundary(b)}
              >
                {b}
              </Button>
            ))}
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 6 }}>
        <label style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span>{isCurve ? 't' : surfaceMode === 'boundary' ? 'param' : 'U'}</span>
          <input
            aria-label="Primary original parameter"
            value={paramText}
            onChange={e => setParamText(e.target.value)}
            style={{ width: 62, fontSize: 11, padding: '2px 4px', background: 'transparent', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 4, color: 'inherit' }}
          />
        </label>
        {!isCurve && surfaceMode === 'uv' && (
          <label style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span>V</span>
            <input
              aria-label="Surface V parameter"
              value={vText}
              onChange={e => setVText(e.target.value)}
              style={{ width: 62, fontSize: 11, padding: '2px 4px', background: 'transparent', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 4, color: 'inherit' }}
            />
          </label>
        )}
        <Button type="button" size="xs" variant="outline" onClick={evaluateExplicit}>
          Evaluate D1
        </Button>
        <Button type="button" size="xs" variant="default" onClick={runSuite}>
          Run Native D1 Suite
        </Button>
      </div>

      {result && (
        <div style={{ marginTop: 8 }} data-native-d1-result="true">
          <div className="kv">
            <span>Point (mm)</span>
            <span className="mono">{fmtVec3(result.pointMM)}</span>
          </div>
          {result.curveDerivativeMMPerParam && (
            <div className="kv">
              <span>Tangent dC/dt</span>
              <span className="mono">{fmtVec3(result.curveDerivativeMMPerParam)}</span>
            </div>
          )}
          {result.boundaryCurveDerivativeMMPerParam && 'boundary' in result.requestedParameters && (
            <div className="kv">
              <span>Boundary ({result.requestedParameters.orientation})</span>
              <span className="mono">{fmtVec3(result.boundaryCurveDerivativeMMPerParam)}</span>
            </div>
          )}
          {result.selectedNativeD1Direction && (
            <div className="kv">
              <span>Selected D1 Dir</span>
              <span className="mono">
                {result.selectedNativeD1Direction.available && result.selectedNativeD1Direction.vector
                  ? fmtVec3(result.selectedNativeD1Direction.vector)
                  : 'unavailable (singular)'}
              </span>
            </div>
          )}
        </div>
      )}

      {errorMsg && (
        <div className="kv" style={{ marginTop: 6 }} data-native-d1-error="true">
          <span>Error</span>
          <span className="mono">{errorMsg}</span>
        </div>
      )}

      {report && (
        <div className="kv" style={{ marginTop: 6 }} data-native-d1-report="true">
          <span>Qualification</span>
          <span className="mono">
            {report.qualified ? 'QUALIFIED' : 'FAILED'} · {report.summary}
          </span>
        </div>
      )}
    </div>
  );
}
