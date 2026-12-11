import { stepContinuityNotice } from '../ui/continuityRecovery';
import { AuditDisclosure } from '../ui/AuditDisclosure';
import { InfoTip } from '../ui/InfoTip';
import { cadContractAttrs } from '../ui/cadContract';
import type { StepFaceAssociation } from '@barocss/cad-model/engine/editableStepEvidence';
import type { ModelExportController } from './useModelExports';

import { NativeSelect } from '@/components/ui/native-select';

import { Button } from '@/components/ui/button';
const bodyCount = (count: number, label: string) => `${count} ${label} ${count === 1 ? 'body' : 'bodies'}`;
const roleLabels: Record<StepFaceAssociation['role'], string> = {
  'x-min': '−X side', 'x-max': '+X side', 'y-min': '−Y side', 'y-max': '+Y side',
  bottom: 'Bottom cap', top: 'Top cap', bore: 'Through bore',
  'first-end': 'First end', 'first-seat': 'First seat', shoulder: 'Shoulder',
  'second-seat': 'Second seat', 'second-end': 'Second end',
};
const featureLabels: Record<StepFaceAssociation['feature']['kind'], string> = { extrude: 'Extrude', hole: 'Hole', shaft: 'Shaft' };

function EditableStepCopyPanel({ controller, preview }: { controller: ModelExportController; preview: NonNullable<ModelExportController['editablePreview']> }) {
  const { clearStepAsk, saveEditableCopy } = controller;
  const sourceFaceCount = preview.stage === 'ready'
    ? preview.evidence.regions.reduce((count, region) => count + region.sourceFaces.length, 0)
    : 0;
  return <section className="card" aria-label="Editable STEP copy" onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); clearStepAsk(); } }}>
    <div className="card-title">EDITABLE STEP COPY</div>
    <div className="kv"><span>File</span><b>{preview.name}</b></div>
    {preview.stage === 'checking' && <p role="status" {...cadContractAttrs({ status: 'busy' })}>Checking STEP geometry…</p>}
    {preview.stage === 'error' && <p role="alert" {...cadContractAttrs({ status: 'invalid' })}>{preview.error}</p>}
    <form onSubmit={event => {
      event.preventDefault();
      saveEditableCopy(new FormData(event.currentTarget).has('named'));
    }}>
      {preview.stage === 'ready' && <>
        <div className="kv"><span>New features</span><b className="cad-scope-row">{preview.features}<InfoTip title="Geometry only" desc="Rebuilt from STEP geometry; original feature history is unavailable." auditId="editable-step-scope" /></b></div>
        <AuditDisclosure auditId="editable-step-faces" kind="evidence" summary={`${sourceFaceCount} source faces mapped`} count={sourceFaceCount || undefined}>
          {preview.evidence.regions.map(region => <div className="kv" key={region.role}>
            <span>{roleLabels[region.role]}</span>
            <b>{featureLabels[region.feature.kind]}{region.trimmedBy ? ' · Hole trim' : ''}</b>
          </div>)}
        </AuditDisclosure>
        {preview.parameterNames.length > 0 && <label className="kv">
          <span>Named thickness and hole centre</span> <input type="checkbox" name="named" />
        </label>}
      </>}
      <div className="row-actions">
        <Button type="submit" variant="default" size="sm" className="primary" disabled={preview.stage !== 'ready'}>Save copy</Button>
        <Button type="button" variant="outline" size="sm" onClick={clearStepAsk}>Cancel</Button>
      </div>
    </form>
  </section>;
}

/** One preparation panel in the existing right dock; only Export downloads. */
export function StepExportPanel({ controller }: { controller: ModelExportController }) {
  const { editablePreview, stepPreview: step, clearStepAsk, exportStepFile, downloadStep } = controller;
  if (editablePreview) return <EditableStepCopyPanel controller={controller} preview={editablePreview} />;
  if (!step) return null;
  const scope = step.scope;
  const excluded = scope?.excludedHiddenRootBodies ?? 0;
  const summary = scope && (step.rootScope === 'visible'
    ? `${bodyCount(scope.rootBodies + scope.placedBodies, 'output')} · ${bodyCount(scope.rootBodies, 'visible root')} · ${excluded} hidden ${excluded === 1 ? 'root' : 'roots'} excluded · ${bodyCount(scope.placedBodies, 'placed')}`
    : `${scope.rootBodies + scope.placedBodies} output bodies: ${scope.rootBodies} root bodies, including ${scope.hiddenRootBodies} hidden; ${scope.placedBodies} placed bodies from ${scope.occurrences} visible occurrences.`);
  const omittedCount = step.omittedRootDatums?.length ?? 0;
  const compatIds = [
    ...(step.losses.length ? ['has-losses'] : []),
    ...(omittedCount ? ['omitted-root-datums'] : []),
    ...(step.hasMeshes ? ['mesh-bodies'] : []),
  ];
  return <section className="card" aria-label="STEP export" {...cadContractAttrs({ status: step.stage === 'ready' ? 'ready' : step.stage === 'error' ? 'invalid' : 'busy', scope: step.rootScope, compatIds })} onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); clearStepAsk(); } }}>
    <div className="card-title">STEP EXPORT {step.stage === 'ready' && <span className="muted">{step.profile}</span>} <Button variant="outline" size="xs" aria-label="Close STEP export" onClick={clearStepAsk}>Close</Button></div>
    <div className="kv"><span>File</span><b>{step.name}.step</b></div>
    <div className="kv"><span>Units</span><b>mm · embedded (ISO 10303-21)</b></div>
    <label className="kv"><span>Root bodies</span><NativeSelect aria-label="STEP root body scope" value={step.rootScope} onChange={e => void exportStepFile(step.meshes, e.target.value as typeof step.rootScope)}>
      <option value="all">All root bodies</option><option value="visible">Visible root bodies</option>
    </NativeSelect></label>
    {step.hasMeshes && <label className="kv"><span className="cad-scope-row">Mesh bodies <InfoTip title="Mesh export" desc="Auto uses planar faces for small closed meshes, tessellation otherwise." auditId="step-mesh-auto-help" /></span><NativeSelect aria-label="STEP mesh representation" value={step.meshes} onChange={e => void exportStepFile(e.target.value as typeof step.meshes, step.rootScope)}>
      <option value="auto">Auto</option><option value="tessellated">Tessellated</option><option value="planar">Planar faces</option>
    </NativeSelect></label>}
    {step.stage === 'preparing' && <p role="status">Preparing STEP…</p>}
    {step.stage === 'error' && <p role="alert">{step.error}</p>}
    {step.stage === 'ready' && <>
      {summary && <div className="muted small" aria-label="STEP included bodies">{summary}</div>}
      {step.losses.length > 0 && <>
        <div className="ol-head">Export caveats ({step.losses.length})</div>
        <ul aria-label="STEP loss report">{step.losses.map(loss => <li key={loss}>{loss}</li>)}</ul>
      </>}
      <AuditDisclosure
        auditId="step-export-notes"
        kind="compat"
        summary="Profile & continuity notes"
        count={omittedCount || undefined}
        compatIds={compatIds}
      >
        {omittedCount > 0 && <div className="cad-audit-item">
          <strong>Omitted root datums ({omittedCount}):</strong>
          <ul aria-label="Omitted root reference datums">
            {step.omittedRootDatums!.map(datum => <li key={datum.id}>{datum.name} · {datum.id} · {datum.kind}</li>)}
          </ul>
        </div>}
        {step.source && <p className="cad-audit-item" aria-label="STEP source revision">Source revision: {step.source} (embedded in FILE_DESCRIPTION).</p>}
        <p className="cad-audit-item">Geometry profile: no semantic PMI or named datum transfer. Generated face names are separate from user labels.</p>
        <p className="cad-audit-item" aria-label="STEP continuity inspection">{stepContinuityNotice}</p>
      </AuditDisclosure>
    </>}
    <div className="row-actions"><Button variant="default" size="sm" className="primary" disabled={step.stage !== 'ready'} onClick={downloadStep}>Export</Button><Button variant="outline" size="sm" onClick={clearStepAsk}>Cancel</Button></div>
  </section>;
}
