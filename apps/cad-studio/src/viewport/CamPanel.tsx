import type { ToolShape } from '@barocss/cad-model/machining/camPackage';
import type { CamOptions } from './camDisplay';
import { camOmissionsOf, camStatusOmissionSuffix, formatCamRefusal } from './camOmissions';
import type { CamState } from './camPreview';
import { CAM_TOOL_NOSE_RINGS, CAM_TOOL_SECTORS } from './camToolGeometry';

import { NativeSelect } from '@/components/ui/native-select';

import { Button } from '@/components/ui/button';
// G23 CNC (G-R3): the material-removal preview's controls. Session only: nothing here is saved; the program comes from
// the document's machining stock and geometry, so Save and Open give the same preview. NOT FOR PRODUCTION stays shown.

const KINDS: ToolShape['kind'][] = ['flat', 'ball', 'bull'];
const MAX_INLINE_OMISSIONS = 3;
const mm = (v: number, d = 3) => `${+v.toFixed(d)} mm`;

export function CamPanel({ options, onOptions, state, reason }: {
  options: CamOptions; onOptions(patch: Partial<CamOptions>): void; state: CamState; reason?: string;
}) {
  const pkg = reason ? undefined : state.package, d = reason ? null : state.display, count = state.count ?? 0, setups = pkg?.setups ?? [];
  const activeSetup = d?.setup ?? (setups.length > 0 ? setups[Math.min(options.setup, setups.length - 1)] : undefined);
  const omissions = camOmissionsOf(pkg, activeSetup);
  const statusSuffix = camStatusOmissionSuffix(omissions, activeSetup?.setup);
  const move = d && d.setup.moves[Math.min(Math.floor(d.progress), d.setup.moves.length - 1)];
  const tool = options.tool, setTool = (patch: Partial<NonNullable<CamOptions['tool']>> | null) => onOptions({ tool: patch ? { ...tool, ...patch } : undefined });
  return <div className="card" aria-label="CNC preview" style={{ padding: '6px 10px', maxWidth: 420 }}>
    {/* (G12d / #63: state the production limit and material legend once; keep metrics, path colors, omissions, and additional limits in Details.) */}
    <div role="note"><span className="nfp-chip">NOT FOR PRODUCTION</span> display estimate, no G-code</div>
    <div role="status">{reason ?? state.error ?? (state.stage !== 'ready' ? 'Pending · the current program is not ready' : `Move ${Math.min(count, Math.floor(d!.progress) + 1)} of ${count} · ${move?.kind ?? ''}${statusSuffix}`)}</div>
    {omissions.hasActiveOmissions && <div className="cam-omissions" role="alert" data-cam-omissions>
      {omissions.activeRefusals.length > 0 && <>
        <div className="cam-omissions-title">
          {omissions.activeRefusals.length} operation{omissions.activeRefusals.length === 1 ? '' : 's'}{' '}
          {activeSetup ? `skipped in ${activeSetup.setup}` : 'refused'}
        </div>
        <ul className="cam-omissions-list">
          {omissions.activeRefusals.slice(0, MAX_INLINE_OMISSIONS).map((r, i) => (
            <li key={`${r.setup}:${r.feature}:${r.code}:${i}`}>{formatCamRefusal(r)}</li>
          ))}
        </ul>
        {omissions.activeRefusals.length > MAX_INLINE_OMISSIONS && (
          <div className="cam-omissions-more">+{omissions.activeRefusals.length - MAX_INLINE_OMISSIONS} more in Details</div>
        )}
      </>}
      {omissions.skipped.length > 0 && <>
        <div className="cam-omissions-title">
          {omissions.skipped.length} feature{omissions.skipped.length === 1 ? '' : 's'} not machined
        </div>
        <ul className="cam-omissions-list">
          {omissions.skipped.slice(0, MAX_INLINE_OMISSIONS).map((s, i) => (
            <li key={`${s.feature}:${i}`}>{s.feature}: {s.why}</li>
          ))}
        </ul>
        {omissions.skipped.length > MAX_INLINE_OMISSIONS && (
          <div className="cam-omissions-more">+{omissions.skipped.length - MAX_INLINE_OMISSIONS} more in Details</div>
        )}
      </>}
    </div>}
    {setups.length > 0 && <label>Setup <NativeSelect aria-label="CNC setup" value={Math.min(options.setup, setups.length - 1)} onChange={e => onOptions({ setup: Number(e.target.value), progress: 0 })}>
      {setups.map((s, i) => <option key={s.setup} value={i}>{s.setup} · {s.moves.length} moves</option>)}</NativeSelect></label>}
    <div><label>Progress <input aria-label="CNC progress" type="range" min={0} max={count} step={0.05} value={Math.min(options.progress, count)} disabled={!count || !!reason}
      onChange={e => onOptions({ progress: e.target.valueAsNumber })} /></label>
      <Button variant="outline" size="xs" aria-label="CNC progress to the end" disabled={!count || !!reason} onClick={() => onOptions({ progress: count })}>End</Button></div>
    <label>Grid <input aria-label="CNC grid pitch (mm)" type="number" min="0.05" step="0.1" value={options.cellPitch} style={{ width: 64 }}
      onChange={e => { const n = e.target.valueAsNumber; if (Number.isFinite(n) && n > 0) onOptions({ cellPitch: n }); }} /> mm asked</label>
    <div>
      <label><input type="checkbox" aria-label="Set the CNC tool" checked={!!tool} onChange={e => setTool(e.target.checked ? { kind: pkg?.tool.kind ?? 'flat', diameter: pkg?.tool.diameter ?? 6 } : null)} /> Set tool</label>
      {tool && <>
        <NativeSelect aria-label="CNC tool shape" value={tool.kind ?? 'flat'} onChange={e => setTool({ kind: e.target.value as ToolShape['kind'], cornerRadius: undefined })}>{KINDS.map(k => <option key={k} value={k}>{k}</option>)}</NativeSelect>
        <input aria-label="CNC tool diameter (mm)" type="number" min="0.1" step="0.5" value={tool.diameter ?? pkg?.tool.diameter ?? 6} style={{ width: 56 }}
          onChange={e => { const n = e.target.valueAsNumber; if (Number.isFinite(n) && n > 0) setTool({ diameter: n }); }} /> Ø mm
        {tool.kind === 'bull' && <><input aria-label="CNC tool corner radius (mm)" type="number" min="0.05" step="0.25" value={tool.cornerRadius ?? (tool.diameter ?? 6) / 4} style={{ width: 56 }}
          onChange={e => { const n = e.target.valueAsNumber; if (Number.isFinite(n) && n > 0) setTool({ cornerRadius: n }); }} /> r mm</>}
      </>}
    </div>
    {d && <div role={d.removal.overcutCells ? 'alert' : undefined}>{d.removal.overcutCells
      ? `Overcut on computed paths: ${d.removal.overcutCells} cells, ${d.removal.overcutVolume.toFixed(1)} mm³ cut from the part (red)`
      : omissions.hasActiveOmissions
        ? 'No overcut on computed paths (skipped operations not machined; to the field\'s resolution)'
        : 'No overcut on computed paths (to the field\'s resolution)'}</div>}
    {/* (G12c: compact — the colours as chips; the tool, the removal's terms and the limits behind Details.) */}
    <div className="legend-chips"><span className="legend-chip"><i style={{ background: '#e0a030' }} />stock left</span><span className="legend-chip"><i style={{ background: '#f02120' }} />cut below the part</span><span className="legend-chip"><i style={{ background: '#9aa0a8' }} />the part</span></div>
    <details className="panel-details"><summary>Details</summary>
    {pkg && <div>Tool {pkg.tool.kind} Ø{+pkg.tool.diameter.toFixed(3)} · corner {+pkg.tool.cornerRadius.toFixed(3)} · flute {+pkg.tool.fluteLength.toFixed(3)} · shank Ø{+pkg.tool.shankDiameter.toFixed(3)} ({pkg.tool.basis.shape === 'given' ? 'given' : 'estimated'}; shank shown as one diameter, estimated; no holder)</div>}
    {d && <div>Removed {d.removal.removedVolume.toFixed(1)} mm³ (grid estimate) · grid {d.removal.nx} × {d.removal.ny} at {mm(d.removal.cellPitch)} · samples every {mm(d.removal.sampleSpacing)} · ±{mm(d.removal.lateralUncertainty)} across
      {'kind' in pkg!.stock && <> · stock {pkg!.stock.kind}</>} · safe Z {mm(d.setup.safeZ.value, 2)} (estimated)</div>}
    {omissions.allRefusals.length > 0 && <div className="cam-details-list" data-cam-refusals-detail>
      <div>Refused operations ({omissions.allRefusals.length})</div>
      <ul>{omissions.allRefusals.map((r, i) => <li key={`${r.setup}:${r.feature}:${r.code}:${i}`}>{formatCamRefusal(r)}</li>)}</ul>
    </div>}
    {omissions.skipped.length > 0 && <div className="cam-details-list" data-cam-skipped-detail>
      <div>Features not machined ({omissions.skipped.length})</div>
      <ul>{omissions.skipped.map((s, i) => <li key={`${s.feature}:${i}`}>{s.feature}: {s.why}</li>)}</ul>
    </div>}
    {omissions.setupNotes.length > 0 && <div className="cam-details-list" data-cam-notes-detail>
      <div>Setup notes ({omissions.setupNotes.length})</div>
      <ul>{omissions.setupNotes.map((note, i) => <li key={i}>{note}</li>)}</ul>
    </div>}
    <div className="muted" style={{ fontSize: 11 }}>Cells cut where the tool reaches them whole; overcut flagged &gt;0.01 mm below the part. Paths: rapid blue, feed green, plunge red, ramp yellow, retract violet (done bright). Tool mesh {CAM_TOOL_SECTORS} sectors, {CAM_TOOL_NOSE_RINGS} nose rings. One setup at a time from the whole stock; no undercuts, holder collision, speeds, or feeds.</div>
    </details>
  </div>;
}
