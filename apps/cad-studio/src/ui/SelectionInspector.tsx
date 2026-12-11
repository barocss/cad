import { selectedFaceGeometry } from './selectedFaceGeometry';
import { bodyTopologyLabel, nativeBoundaryLabel } from './bodyTopologyLabel';
import { useId, type ReactNode, type Dispatch, type SetStateAction, type MouseEventHandler } from 'react';
import { fmt, type StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  assessDocumentPrintFacePlacement,
  bodyPrintFace,
  formatPrintMm,
  isPlanarPrintFaceCandidate,
  type PrintFaceGroupAssessment,
} from '@barocss/cad-model/mfg';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { selectedBodies, refOf, type Selection } from '@barocss/cad-model/app/commands';
import { BODY_COLOURS, bodyMaterialOf, bodyName, lookOf, withLook } from '@barocss/cad-model/app/bodies';
import { bodyIdentityProvenance, bodyUnitProvenance, inertiaGmm2ToKgM2, massGToKg } from '@barocss/cad-model/app';
import { inertiaAbout, sig3 } from '@barocss/cad-model/app/mass';
import { measureItem } from '@barocss/cad-model/app/measure';
import { bodyBounds, nativeBoundsOf } from '@barocss/cad-model/engine/bounds';
import { MATERIALS } from '@barocss/cad-model/library/materials';
import { briefMaterial } from '@barocss/cad-model/chat/brief';
import { fastenerName, fastenerThread } from '@barocss/cad-model/app/fasteners';
import { fastenerSizesOf } from '@barocss/cad-model/engine/fastenerSizeRows';
import { emptySel } from '../app/studioConstants';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { PointCloudInspector } from './PointCloudInspector';
import { PointTest } from './PointTest';
import { Icon } from './atoms';
import { InfoTip } from './InfoTip';
import { cadContractAttrs } from './cadContract';
import { classifyBodyMass, summarizeGroupMass } from './massSummary';
import { MassSummarySection, massSummaryBadge } from './MassSummarySection';
import { quantityText } from './quantityText';
interface SelectionInspectorProps {
  model: { doc: StudioDoc; evaluated: StudioDoc; bodies: BodyResult[]; fresh: boolean; busy: boolean; massReady: boolean };
  selection: Selection;
  materialSettings: { material: string; setMaterial: Dispatch<SetStateAction<string>> };
  display: { showBox: boolean; setShowBox: Dispatch<SetStateAction<boolean>>; inertiaAt: 'centre' | 'origin'; setInertiaAt: Dispatch<SetStateAction<'centre' | 'origin'>> };
  changes: { commit(next: StudioDoc): boolean; setSelection: Dispatch<SetStateAction<Selection>>; edgesToCurves(): void; loadBendTable(body: BodyResult, file?: File): Promise<void>; setFlatView(key: string): void; setCutListView(open: boolean): void; separate(body: BodyResult): void; printFace?: { apply(body: BodyResult, faceIndex: number): void; reset(body: BodyResult): void }; fitBounds?(bounds?: BodyResult['mesh']['bounds']): void; vertexExtrude?: { disabled: boolean; open: MouseEventHandler<HTMLButtonElement> }; matchBoxDimensions?: { width?: () => void; depth?: () => void; height?: () => void } };
  /** 3MF / print placement grouping mode; defaults to component group when omitted. */
  printObjectsMode?: 'body' | 'component';
  children: ReactNode;
}
interface PrintFaceUiStatus {
  readonly seated: boolean;
  readonly conflict: boolean;
  readonly badgeText: string;
  readonly buttonText: string;
  readonly bodySummary: string;
  readonly warningDetail?: string;
}

function describePrintFaceStatus(
  placement: PrintFaceGroupAssessment | null,
  bodyKey: string,
  faceName: string,
  pending = false,
): PrintFaceUiStatus {
  if (pending) {
    return {
      seated: false,
      conflict: false,
      badgeText: 'Pending…',
      buttonText: 'Pending…',
      bodySummary: `${faceName} (pending recalculation)`,
    };
  }
  if (!placement || placement.status === 'seated' || placement.status === 'none') {
    return {
      seated: true,
      conflict: false,
      badgeText: 'Z=0 bed',
      buttonText: 'Bed Z=0',
      bodySummary: `${faceName} (Z=0)`,
    };
  }
  const entry = placement.faces.find(f => f.bodyKey === bodyKey);
  if (placement.status === 'conflict') {
    return {
      seated: false,
      conflict: true,
      badgeText: 'Group conflict',
      buttonText: 'Conflict',
      bodySummary: `${faceName} (conflict — not seated)`,
      warningDetail: placement.message,
    };
  }
  if (placement.status === 'invalid') {
    return {
      seated: false,
      conflict: false,
      badgeText: 'Invalid',
      buttonText: 'Invalid',
      bodySummary: `${faceName} (invalid — not seated)`,
      warningDetail: placement.message,
    };
  }
  if (entry && !entry.seated) {
    const gap = formatPrintMm(entry.faceBedZ);
    const blockers = entry.obstructions
      .map(o => `${o.selfObstruction ? `${o.bodyName} (self)` : o.bodyName} (${formatPrintMm(o.protrusionMm)} mm)`)
      .join(', ');
    return {
      seated: false,
      conflict: false,
      badgeText: `Obstructed (+${gap} mm)`,
      buttonText: 'Obstructed',
      bodySummary: `${faceName} (group dir only; +${gap} mm above Z=0)`,
      warningDetail: `Group oriented, but ${faceName} cannot contact Z=0 bed: obstructed by ${blockers}.`,
    };
  }
  return {
    seated: true,
    conflict: false,
    badgeText: 'Z=0 bed',
    buttonText: 'Bed Z=0',
    bodySummary: `${faceName} (Z=0)`,
  };
}

/** Properties of the accepted selection; document adoption and feature editing stay in App. */
export function SelectionInspector({ model, selection, materialSettings, display, changes, printObjectsMode, children }: SelectionInspectorProps) {
  const faceScopeId = useId();
  const { doc, evaluated, bodies, fresh, busy, massReady } = model;
  const printPending = !fresh || busy;
  const printFacePlacement = !printPending && bodies.some(b => bodyPrintFace(doc, b))
    ? assessDocumentPrintFacePlacement(doc, bodies, printObjectsMode ? { objects: printObjectsMode } : undefined)
    : null;
  const { material, setMaterial } = materialSettings;
  const { showBox, setShowBox, inertiaAt, setInertiaAt } = display;
  const { commit, setSelection, edgesToCurves, loadBendTable, setFlatView, setCutListView, separate, fitBounds, vertexExtrude, matchBoxDimensions } = changes;
  const density = MATERIALS.find(m => m.id === material) ?? MATERIALS[0];
  const selectBodyIndex = (bodyIndex: number) => {
    setSelection({ faces: [], edges: [], bodies: [bodyIndex] });
  };
  const sel1 = selection.faces[0] ? { kind: 'face' as const, body: bodies[selection.faces[0].body], face: bodies[selection.faces[0].body]?.mesh.faces[selection.faces[0].face] }
    : selection.edges[0] ? { kind: 'edge' as const, body: bodies[selection.edges[0].body], edge: bodies[selection.edges[0].body]?.mesh.edges[selection.edges[0].edge] } : null;
  const faceGeometry = sel1?.kind === 'face' && sel1.face ? selectedFaceGeometry(sel1.face, fresh) : null;
  const { length: faces } = selection.faces;
  const { length: edges } = selection.edges;
  const selBodies = selectedBodies(selection).map(i => bodies[i]).filter(Boolean);
  const vertexBody = selection.vertices?.[0] ? bodies[selection.vertices[0].body] : undefined;
  const scanCloudBody = vertexBody?.family === 'point-cloud' ? vertexBody : undefined;
  const singlePointCloud = bodies.length === 1 && bodies[0].family === 'point-cloud' ? bodies[0] : undefined;
  const selMass = fresh && selBodies.length > 1 ? summarizeGroupMass(doc, selBodies, density.density) : null;
  const selBadge = selBodies.length > 1 ? massSummaryBadge(selMass, { fresh, busy }) : null;
  const partMass = !sel1 && !selBodies.length && bodies.length > 0 && fresh
    ? summarizeGroupMass(doc, bodies, density.density, { pending: !massReady })
    : null;
  const partBadge = !sel1 && !selBodies.length && bodies.length > 0
    ? massSummaryBadge(partMass, { fresh, busy })
    : null;
  return <aside className="card props" aria-label="Selection">
        {selection.vertices?.length ? (<>
          <div className="card-title">SELECTION · {selection.vertices.length === 1 ? 'POINT' : `${selection.vertices.length} POINTS`}</div>
          {selection.vertices.map((v, k) => <div key={k} className="kv">{selection.vertices!.length > 1 ? `Point ${k + 1}` : 'X Y Z'} <b>{v.at.map(x => fmt(Math.round(x * 1000) / 1000)).join(', ')}</b></div>)}
          {vertexExtrude && <Button variant="outline" size="xs" disabled={vertexExtrude.disabled} onClick={vertexExtrude.open}>Edit Extrude</Button>}
          {matchBoxDimensions?.width && <Button variant="outline" size="xs" onClick={matchBoxDimensions.width}>Match Box Width</Button>}
          {matchBoxDimensions?.depth && <Button variant="outline" size="xs" onClick={matchBoxDimensions.depth}>Match Box Depth</Button>}
          {matchBoxDimensions?.height && <Button variant="outline" size="xs" onClick={matchBoxDimensions.height}>Match Box Height</Button>}
          {selection.vertices.length === 2 && (() => { const [a, b] = selection.vertices!.map(v => v.at), d = [0, 1, 2].map(k => b[k] - a[k]); return <><div className="kv">Distance <b>{fmt(Math.round(Math.hypot(d[0], d[1], d[2]) * 1000) / 1000)} mm</b></div><div className="kv">ΔX ΔY ΔZ <b>{d.map(x => fmt(Math.round(x * 1000) / 1000)).join(', ')}</b></div></>; })()}
          {scanCloudBody && !selBodies.length && <PointCloudInspector doc={doc} body={scanCloudBody} commit={commit} onFit={fitBounds} />}
        </>) : sel1?.kind === 'face' && sel1.face ? (<>
          <div className="card-title">SELECTION · {edges ? `${faces} FACE${faces === 1 ? '' : 'S'}, ${edges} EDGE${edges === 1 ? '' : 'S'}` : `${faces} FACE${faces === 1 ? '' : 'S'}`}</div>
          <div id={faceScopeId} className="muted small" style={{ overflowWrap: 'anywhere' }} aria-label="Face property and colour target">Target: {bodyName(doc, sel1.body)} ({sel1.body.key}) · {(sel1.face.nativePlaneName ?? sel1.face.name).replace(/#(\d+)/g, ' · part $1')}{faces > 1 ? ' — first selected face only' : ''}</div>
          <div className="kv">Type <b>{faceGeometry?.label}</b></div>
          {faceGeometry?.normal && <div className="kv">Normal <b>{faceGeometry.normal.map(v => String(Math.round(v * 1000) / 1000)).join(', ')}</b></div>}
          {(() => {
            const faceMeasured = measureItem(sel1.body.mesh, { body: selection.faces[0].body, face: selection.faces[0].face });
            const faceArea = faceMeasured.area ?? sel1.face.area;
            return <div className="kv" aria-label="Face area" title={faceMeasured.areaBasis === 'display mesh' ? 'Curved display mesh triangle sum' : faceMeasured.areaBasis === 'native' ? 'Exact native B-rep surface area' : undefined}>Area <b>{quantityText(faceArea, fmt(Math.round(faceArea * 100) / 100))} mm²{faceMeasured.areaBasis === 'display mesh' ? ' (mesh)' : ''}</b></div>;
          })()}
          {sel1.face.radius !== undefined && <div className="kv">Radius <b>{fmt(Math.round(sel1.face.radius * 1000) / 1000)} mm</b></div>}
          {(() => { const b = bodies[selection.faces[0]?.body], name = sel1.face.name, faces = b ? lookOf(doc, b).faces ?? {} : {}, cur = faces[name];
            const set = (c?: string) => { if (!b) return; const next = { ...faces }; if (c) next[name] = c; else delete next[name]; commit(withLook(doc, b, { faces: Object.keys(next).length ? next : undefined })); };
            return b ? <div className="kv">Face colour <span className="swatches" role="group" aria-label="Face colour" aria-describedby={faceScopeId}>
              <button className={'swatch none' + (cur ? '' : ' on')} aria-label="No face colour" aria-describedby={faceScopeId} data-tip="The body's colour" onClick={() => set()} />
              {BODY_COLOURS.map(c => <button key={c} className={'swatch' + (cur === c ? ' on' : '')} style={{ background: c }} aria-label={'Face colour ' + c} aria-describedby={faceScopeId} onClick={() => set(c)} />)}
            </span></div> : null; })()}
          {changes.printFace && sel1.body && (() => {
            const planar = isPlanarPrintFaceCandidate(sel1.face);
            const activePf = bodyPrintFace(doc, sel1.body);
            const isCurrent = activePf?.face === sel1.face.name;
            const pfStatus = isCurrent ? describePrintFaceStatus(printFacePlacement, sel1.body.key, sel1.face.name, printPending) : null;
            return (
              <>
                <div className="kv">
                  <span>Print Face {pfStatus && <b className={pfStatus.seated ? 'accent' : 'warn'}>{pfStatus.badgeText}</b>}</span>
                  <span style={{ display: 'inline-flex', gap: 4 }}>
                    <Button
                      type="button"
                      variant="outline" size="xs"
                      aria-label="Set face as Print Face"
                      disabled={!planar || !fresh || busy}
                      data-tip="Print Face (Ctrl+B)"
                      data-tip-desc={planar ? 'Orient this planar face flat onto Z=0 print bed' : 'Requires a planar face'}
                      onClick={() => changes.printFace!.apply(sel1.body!, selection.faces[0].face)}
                    >
                      {pfStatus ? pfStatus.buttonText : 'Set Z=0 (Ctrl+B)'}
                    </Button>
                    {activePf && (
                      <Button
                        type="button"
                        variant="outline" size="xs"
                        aria-label="Reset body Print Face"
                        disabled={!fresh || busy}
                        onClick={() => changes.printFace!.reset(sel1.body!)}
                      >
                        Reset
                      </Button>
                    )}
                  </span>
                </div>
                {pfStatus?.warningDetail && (
                  <div className="hint warn" role="alert" aria-label="Print Face Placement Warning">{pfStatus.warningDetail}</div>
                )}
              </>
            );
          })()}
        </>) : sel1?.kind === 'edge' && sel1.edge ? (<>
          <div className="card-title">SELECTION · EDGE</div>
          {(() => { const it = measureItem(sel1.body.mesh, { body: selection.edges[0].body, edge: selection.edges[0].edge }); return <>
            <div className="kv">Type <b>{it.label}</b></div>
            {it.label === 'Arc' && <div className="hint">Selected arc segment · values describe this edge, not the whole source curve.</div>}
            {it.length !== undefined && <div className="kv" aria-label="Edge length" title={it.lengthBasis === 'display mesh' ? 'Display polyline chord sum' : it.lengthBasis === 'native' ? 'Exact native B-rep curve length' : undefined}>Length <b>{quantityText(it.length, fmt(Math.round(it.length * 100) / 100))} mm{it.lengthBasis === 'display mesh' ? ' (mesh)' : ''}</b></div>}
            {it.radius !== undefined && <div className="kv">Radius <b>{quantityText(it.radius, fmt(Math.round(it.radius * 1000) / 1000))} mm</b></div>}
          </>; })()}
          {sel1.edge.axis && <div className="kv">Direction <b>{sel1.edge.axis.toUpperCase()}</b></div>}
          <div className="kv">
            <span className="cad-scope-row">
              <Button variant="outline" size="xs" aria-label="Edge as a curve" disabled={!fresh || busy || (!sel1.edge.nativeJoint && !sel1.edge.straight && !sel1.edge.nativeCircle)} data-tip="As a curve" data-tip-desc="Copy selected edge as an independent curve" onClick={() => edgesToCurves()}>As a curve</Button>
              <InfoTip
                title="Edge copy scope"
                desc={!fresh || busy
                  ? 'Wait for evaluation to finish before copying.'
                  : sel1.edge.nativeJoint
                    ? 'Copies this native edge only (not the full sketch).'
                    : sel1.edge.straight
                      ? 'Copies this straight displayed edge between endpoints.'
                      : sel1.edge.nativeCircle
                        ? 'Copied from display samples (merged circular approximation).'
                        : 'Native edge copy unavailable for this edge.'}
                auditId="native-edge-copy-scope"
              />
            </span>
          </div>
        </>) : null}
        {selBodies.length > 0 && !fresh && <>
          <div className="card-title" style={{ marginTop: sel1 ? 10 : 0 }}>
            <span>BODY{selBodies.length > 1 ? ` · ${selBodies.length} selected` : ''}</span>
            <span className={`mass-badge ${busy ? 'muted' : 'warn'}`}>{busy ? 'UPDATING' : 'STALE'}</span>
          </div>
          <div className="empty" aria-busy={busy || undefined} {...cadContractAttrs({ status: busy ? 'busy' : 'stale', scope: 'selection-mass' })}>{busy ? 'Updating…' : 'Model failed — fix or undo to inspect.'}</div>
        </>}
        {selBodies.length > 0 && fresh && <>
          <div className="card-title" style={{ marginTop: sel1 ? 10 : 0 }}>
            <span>BODY{selBodies.length > 1 ? ` · ${selBodies.length} selected` : ''}</span>
            {selBadge && <span className={`mass-badge ${selBadge.tone}`}>{selBadge.label}</span>}
          </div>
          {selMass && (() => {
            const box = nativeBoundsOf(selBodies);
            return <div className="selection-mass-summary">
              <MassSummarySection scope="selection" summary={selMass} bodies={bodies} onSelectBody={selectBodyIndex} />
              {selMass.kind !== 'pending' && <div className="kv" title={box.basis === 'native' ? 'Exact native B-rep enclosing bounds' : 'Display mesh bounding box'}>Bounds <b>{[0, 1, 2].map(k => quantityText(box.max[k] - box.min[k], fmt(Math.round((box.max[k] - box.min[k]) * 100) / 100))).join(' × ')} mm{box.basis === 'display mesh' ? ' (mesh)' : ''}</b></div>}
            </div>;
          })()}
          {selBodies.slice(0, 1).map(b => {
            const bb = bodyBounds(b), { min, max } = bb, look = lookOf(doc, b), area = b.area ?? b.mesh.faces.reduce((t, f) => t + f.area, 0);
            if (b.family === 'point-cloud') {
              const opacityPct = Math.round((look.opacity ?? 1) * 100);
              const pcUnits = bodyUnitProvenance(doc, b), pcRef = b.ref ? `n${b.ref.node}.${b.ref.side}` : b.key;
              return <div key={b.key}>
                <label className="kv">Name <input className="kv-input" aria-label="Name" key={b.key + bodyName(doc, b)} defaultValue={bodyName(doc, b)}
                  onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); e.stopPropagation(); }}
                  onBlur={e => { const v = e.currentTarget.value.trim(); if (v !== bodyName(doc, b)) commit(withLook(doc, b, { name: v })); }} /></label>
                <label className="kv">Visible <input type="checkbox" checked={!look.hidden} onChange={e => { if (!commit(withLook(doc, b, { hidden: !e.target.checked }))) return; if (!e.target.checked) setSelection(emptySel); }} /></label>
                <label className="kv" title="Translucent pass-through">Ghost <input type="checkbox" aria-label="Ghost pass-through" checked={!!look.ghost} onChange={e => commit(withLook(doc, b, { ghost: e.target.checked }))} /></label>
                <label className="kv">Opacity <span className="kv-opacity">
                  <input type="range" aria-label="Body opacity" min={10} max={100} step={1} value={opacityPct}
                    onChange={e => { const pct = Number(e.currentTarget.value); commit(withLook(doc, b, { opacity: pct >= 100 ? undefined : pct / 100 })); }} />
                  <span className="mono">{opacityPct}%</span>
                </span></label>
                <label className="kv"><span>Bounds <b>{quantityText(max[0] - min[0])} × {quantityText(max[1] - min[1])} × {quantityText(max[2] - min[2])} mm{bb.basis === 'display mesh' ? ' (mesh)' : ''}</b></span><span className="kv-check"><input type="checkbox" aria-label="Show the bounding box" checked={showBox} onChange={e => setShowBox(e.target.checked)} /> box</span></label>
                <div className="kv" aria-label="Body topology">Type <b>{bodyTopologyLabel(b)}</b></div>
                <div className="kv" aria-label="Body identity">Identity <b>{b.key} · {pcRef}</b></div>
                <div className="kv" aria-label="Body units">Units <b>{pcUnits.summary}</b></div>
                <PointCloudInspector doc={doc} body={b} commit={commit} onFit={fitBounds} />
              </div>;
            }
            const mat = bodyMaterialOf(doc, b), own = mat.assumed ? density : mat.material;
            const unresolved = mat.unresolved !== undefined || mat.invalid;
            const massState = classifyBodyMass(doc, b, density.density);
            const idProv = bodyIdentityProvenance(doc, b, material);
            const opacityPct = Math.round((look.opacity ?? 1) * 100);
            const boundsStr = `${quantityText(max[0] - min[0])} × ${quantityText(max[1] - min[1])} × ${quantityText(max[2] - min[2])} mm${bb.basis === 'display mesh' ? ' (mesh)' : ''}`;
            const massVal = massState.status === 'pending'
              ? '…'
              : massState.status === 'included'
                ? `${quantityText(massState.properties.mass, fmt(Math.round(massState.properties.mass * 10) / 10))} g`
                : massState.status === 'excluded'
                  ? 'Excluded'
                  : unresolved ? 'Unknown' : 'Unavailable';
            const volVal = b.volume !== null
              ? `${quantityText(b.volume, fmt(Math.round(b.volume)))} mm³`
              : b.massRef !== undefined ? '…' : '—';
            const comVal = b.centroid
              ? b.centroid.map(v => fmt(Math.round(v * 100) / 100)).join(', ')
              : b.massRef !== undefined ? '…' : '—';
            const topNode = evaluated.nodes[refOf(b).node];
            const made = topNode && 'made' in topNode ? topNode.made : undefined;
            const fastenerSizes = fastenerSizesOf(doc);
            const threadInfo = made?.command === 'fastener' ? fastenerThread(made.values, fastenerSizes) : null;
            const bodyPf = bodyPrintFace(doc, b);
            const pfStatus = bodyPf ? describePrintFaceStatus(printFacePlacement, b.key, bodyPf.face, printPending) : null;

            return (
              <div key={b.key} className="insp-body">
                {/* Identity & Quick Visibility */}
                <div className="insp-group">
                  <div className="insp-row-head">
                    <span className="insp-label">Name</span>
                    <span className="insp-pill" aria-label="Body topology">{bodyTopologyLabel(b)}</span>
                  </div>
                  <Input
                    aria-label="Name"
                    className="w-full"
                    key={b.key + bodyName(doc, b)}
                    defaultValue={bodyName(doc, b)}
                    onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); e.stopPropagation(); }}
                    onBlur={e => { const v = e.currentTarget.value.trim(); if (v !== bodyName(doc, b)) commit(withLook(doc, b, { name: v })); }}
                  />
                  <div className="insp-toggle-bar" role="group" aria-label="Body visibility toggles">
                    <label className={'insp-toggle-pill' + (!look.hidden ? ' on' : '')}>
                      <input
                        type="checkbox"
                        checked={!look.hidden}
                        aria-label="Visible"
                        onChange={e => { if (!commit(withLook(doc, b, { hidden: !e.target.checked }))) return; if (!e.target.checked) setSelection(emptySel); }}
                      />
                      <span>Visible</span>
                    </label>
                    <label className={'insp-toggle-pill' + (look.ghost ? ' on' : '')} title="Translucent pass-through; stays in mass, BOM and mates">
                      <input
                        type="checkbox"
                        aria-label="Ghost pass-through"
                        checked={!!look.ghost}
                        onChange={e => commit(withLook(doc, b, { ghost: e.target.checked }))}
                      />
                      <span>Ghost</span>
                    </label>
                    <label className={'insp-toggle-pill' + (showBox ? ' on' : '')} title="Show enclosing bounding box">
                      <input
                        type="checkbox"
                        aria-label="Show the bounding box"
                        checked={showBox}
                        onChange={e => setShowBox(e.target.checked)}
                      />
                      <span>Box</span>
                    </label>
                  </div>
                </div>

                {/* Appearance */}
                <div className="insp-group">
                  <span className="insp-group-title">Appearance</span>
                  <div className="insp-swatch-row">
                    <span className="insp-label">Colour</span>
                    <span className="swatches" role="group" aria-label="Colour">
                      <button className={'swatch none' + (look.color ? '' : ' on')} aria-label="No colour" data-tip="Default grey" onClick={() => commit(withLook(doc, b, { color: undefined }))} />
                      {BODY_COLOURS.map(c => <button key={c} className={'swatch' + (look.color === c ? ' on' : '')} style={{ background: c }} aria-label={'Colour ' + c} onClick={() => commit(withLook(doc, b, { color: c }))} />)}
                      <label className="swatch pick" data-tip="Any colour" style={look.color && !(BODY_COLOURS as readonly string[]).includes(look.color) ? { background: look.color } : undefined}>
                        <input type="color" aria-label="Any colour" value={look.color ?? '#bcc0c7'} onChange={e => commit(withLook(doc, b, { color: e.target.value }))} />
                      </label>
                    </span>
                  </div>
                  <label className="insp-slider-row">
                    <span className="insp-label">Opacity</span>
                    <span className="kv-opacity">
                      <input
                        type="range"
                        aria-label="Body opacity"
                        min={10}
                        max={100}
                        step={1}
                        value={opacityPct}
                        onChange={e => { const pct = Number(e.target.value); commit(withLook(doc, b, { opacity: pct >= 100 ? undefined : pct / 100 })); }}
                      />
                      <span className="mono">{opacityPct}%</span>
                    </span>
                  </label>
                </div>

                {/* Material & Physical Properties */}
                <div className="insp-group">
                  <div className="insp-row-head">
                    <span className="insp-group-title">Material &amp; Mass</span>
                    <span
                      className="insp-density-tag"
                      aria-label="Material density"
                      title={idProv.material.densitySource ? `Source: ${idProv.material.densitySource}${idProv.material.estimate ? ' (catalog estimate)' : ''}` : undefined}
                    >
                      {idProv.material.densityGPerCm3 !== null ? `${idProv.material.densityGPerCm3} g/cm³` : 'Unknown'}
                    </span>
                  </div>
                  <div className="insp-material-row">
                    <NativeSelect
                      aria-label="Material"
                      value={unresolved ? mat.unresolved ?? '' : own.id}
                      onChange={e => {
                        const id = e.target.value;
                        commit(withLook(doc, b, { material: id }));
                      }}
                    >
                      {unresolved && <option disabled value={mat.unresolved ?? ''}>Unresolved · {mat.unresolved ?? 'Invalid ID'}</option>}
                      {MATERIALS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                    </NativeSelect>
                    {!unresolved && own.id !== material && (
                      <Button type="button" size="xs" variant="secondary" onClick={() => setMaterial(own.id)} data-tip="Default material" data-tip-desc="Bodies without a material of their own use it">
                        Default
                      </Button>
                    )}
                  </div>

                  <div className="insp-metrics">
                    <div className="insp-metric" aria-label="Body mass status">
                      <span className="insp-metric-label">Mass</span>
                      <b className="insp-metric-val" aria-label={massState.status === 'pending' ? 'Mass pending' : undefined}>{massVal}</b>
                    </div>
                    <div className="insp-metric">
                      <span className="insp-metric-label">Volume</span>
                      <b className="insp-metric-val" aria-label={b.volume === null && b.massRef !== undefined ? 'Mass pending' : undefined}>{volVal}</b>
                    </div>
                    <div className="insp-metric" title={b.areaBasis === 'display mesh' ? 'From the display mesh: the kernel could not integrate this body' : 'Over the exact surfaces'}>
                      <span className="insp-metric-label">Surface</span>
                      <b className="insp-metric-val">{quantityText(area, fmt(Math.round(area)))} mm²</b>
                    </div>
                    <div className="insp-metric">
                      <span className="insp-metric-label">COM (mm)</span>
                      <b className="insp-metric-val">{comVal}</b>
                    </div>
                    <div className="insp-metric insp-metric-wide" title={bb.basis === 'native' ? 'Exact native B-rep enclosing bounds (mm)' : 'Display mesh bounding box (mm)'}>
                      <span className="insp-metric-label">Bounds</span>
                      <b className="insp-metric-val">{boundsStr}</b>
                    </div>
                  </div>

                  {b.volume !== null && b.volumeBasis && (
                    <div className="kv warn" aria-label="Volume basis" title="From display mesh (kernel could not integrate body)">
                      From the mesh <b>± {b.volumeBasis.bound === null ? '?' : quantityText(b.volumeBasis.bound, fmt(Math.round(b.volumeBasis.bound * 10) / 10))} mm³</b>
                    </div>
                  )}
                  {b.sweepFit && <div className="kv" aria-label="Sweep sampled deviation">Sweep fit <b>{sig3(b.sweepFit.sampledDeviationMM)} / {sig3(b.sweepFit.fitTargetMM)} mm</b></div>}
                  {b.filletFit && <div className="kv" aria-label="Fillet setback G1 fit" title={`Corner patches (${b.filletFit.poleGrid[0]}×${b.filletFit.poleGrid[1]} poles), boundary gap ${sig3(b.filletFit.maxEdgeGapMM)} mm`}>Fillet G1 <b>{sig3(b.filletFit.maxNormalDevDeg)}° / {sig3(b.filletFit.angularBoundDeg)}°</b></div>}
                  {threadInfo && (
                    <>
                      <div className="kv">Part <b>{fastenerName(made!.values, fastenerSizes)}</b></div>
                      <div className="kv">Thread <b>M{threadInfo.d}×{threadInfo.pitch} {threadInfo.hand} · {threadInfo.internal ? 'internal' : 'external'}</b></div>
                      <div className="kv muted cad-scope-row"><span>Cosmetic thread</span><InfoTip title="Cosmetic thread" desc="No helical geometry; nominal sizes only. Verify before manufacture." auditId="cosmetic-thread-note" auditKind="disclaimer" /></div>
                    </>
                  )}
                  {bodyPf && pfStatus && (
                    <>
                      <div className="kv" aria-label="Body Print Face">
                        <span>Print Face <b className={pfStatus.seated ? undefined : 'warn'}>{pfStatus.bodySummary}</b></span>
                        {changes.printFace && (
                          <Button type="button" size="xs" variant="secondary" aria-label="Reset body Print Face" onClick={() => changes.printFace!.reset(b)}>Reset</Button>
                        )}
                      </div>
                      {pfStatus.warningDetail && <div className="hint warn" role="alert" aria-label="Body Print Face Warning">{pfStatus.warningDetail}</div>}
                    </>
                  )}
                  {b.notes && b.notes.length > 0 && (!b.sheet || b.notes.length <= 1) && b.notes.map((n, k) => <div key={k} className={'hint' + (n.warning ? ' warn' : ' muted')} aria-label="Generator note">{n.warning && <Icon name="warning" small />} {n.text}</div>)}
                  {b.sheet && <div className="kv"><span>K <b>{b.sheet.bendTable ? `bend table ${b.sheet.bendTable}` : b.sheet.kFactor}</b></span><label className="ghost small" data-tip="Bend table" data-tip-desc="Load shop bend table (JSON) for sheet bends">Bend table…<input type="file" accept=".json,application/json" aria-label="Bend table file" style={{ display: 'none' }} onChange={e => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; void loadBendTable(b, file); }} /></label></div>}
                  {b.flat && <div className="kv"><span>Flat pattern <b>{fmt(Math.round(b.flat.box.max[0] * 100) / 100)} × {fmt(Math.round(b.flat.box.max[1] * 100) / 100)}</b></span><Button type="button" size="xs" variant="secondary" aria-label="Show the flat pattern" data-tip="Flat pattern" data-tip-desc="Unfolded sheet with bend lines; export DXF" onClick={() => setFlatView(b.key)}>Flat</Button></div>}
                  {b.cutPiece && <div className="kv"><span>Cut list <b>{fmt(Math.round(b.cutPiece.axisLength * 100) / 100)} mm</b></span><Button type="button" size="xs" variant="secondary" aria-label="Show the cut list" data-tip="Cut list" data-tip-desc="Grouped frame lengths, cuts, and CSV export" onClick={() => setCutListView(true)}>Cut list</Button></div>}
                  {b.pieces && <div className="kv"><span>Pieces <b>{b.pieces}</b></span><Button type="button" size="xs" variant="secondary" aria-label="Separate the pieces" data-tip="Separate" data-tip-desc="Split disconnected pieces into own bodies" onClick={() => separate(b)}>Separate</Button></div>}
                </div>

                {/* Advanced Engineering & Diagnostics Accordions */}
                <div className="insp-disclosures">
                  {massState.status === 'included' && (() => {
                    const mp = massState.properties;
                    const I = inertiaAt === 'origin' ? inertiaAbout(mp.inertia, mp.mass, mp.centroid, [0, 0, 0]) : mp.inertia;
                    const Isi = inertiaGmm2ToKgM2(I);
                    return (
                      <details className="insp-accordion body-inertia" onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}>
                        <summary>Inertia details</summary>
                        <div className="insp-accordion-body">
                          {b.massMethod && <div className="kv" aria-label="Mass method">Mass method <b>{b.massMethod}</b></div>}
                          {idProv.material.densityKgPerM3 !== null && <div className="kv muted" aria-label="Density SI">Density SI <b>{idProv.material.densityKgPerM3} kg/m³</b></div>}
                          <label className="kv"><span>Inertia</span><NativeSelect aria-label="Inertia about" className="w-[150px]" value={inertiaAt} onChange={e => setInertiaAt(e.target.value as 'centre' | 'origin')}><option value="centre">about centre of mass</option><option value="origin">about origin</option></NativeSelect></label>
                          <div className="kv inertia" aria-label="Moments of inertia">Ixx Iyy Izz <b>{[0, 1, 2].map(k => sig3(I[k][k])).join(' · ')} g·mm²</b></div>
                          <div className="kv inertia muted">Ixy Iyz Ixz <b>{[[0, 1], [1, 2], [0, 2]].map(([i, j]) => sig3(I[i][j], Math.max(I[0][0], I[1][1], I[2][2]))).join(' · ')}</b></div>
                          <div className="kv inertia muted" aria-label="Mass in SI">Mass SI <b>{sig3(massGToKg(mp.mass))} kg</b></div>
                          <div className="kv inertia muted" aria-label="Inertia in SI">Ixx..Izz SI <b>{[0, 1, 2].map(k => Isi[k][k].toExponential(2)).join(' · ')} kg·m²</b></div>
                        </div>
                      </details>
                    );
                  })()}
                  {b.sheet && b.notes && b.notes.length > 1 && (
                    <details className="insp-accordion body-inertia" data-sheet-notes onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}>
                      <summary>Sheet &amp; bend notes ({b.notes.length})</summary>
                      <div className="insp-accordion-body">
                        {b.notes.map((n, k) => <div key={k} className={'hint' + (n.warning ? ' warn' : ' muted')} aria-label="Generator note">{n.warning && <Icon name="warning" small />} {n.text}</div>)}
                      </div>
                    </details>
                  )}
                  <details className="insp-accordion body-inertia" onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}>
                    <summary>Diagnostics</summary>
                    <div className="insp-accordion-body">
                      <div className="kv" aria-label="Body identity" title={`Body key ${idProv.bodyKey}, feature ref ${idProv.featureRef}, look key ${idProv.lookKey}`}>Identity <b>{idProv.bodyKey} · {idProv.featureRef}</b></div>
                      <div className="kv" aria-label="Body units" title={`Applied system: ${idProv.units.appliedSystem}; source unit: ${idProv.units.sourceUnit}`}>Units <b>{idProv.units.summary}</b></div>
                      <div className="kv muted" aria-label="Native boundaries">{nativeBoundaryLabel(b)}</div>
                      <div className="kv">Mesh faces <b>{b.mesh.faces.length}</b></div>
                      <PointTest mesh={b.mesh} />
                    </div>
                  </details>
                </div>
              </div>
            ); })}
        </>}
        {!sel1 && !selBodies.length && bodies.length > 0 && !fresh && (
          <div className="part-summary" {...cadContractAttrs({ status: busy ? 'busy' : 'stale', scope: 'part-mass' })}>
            <div className="card-title">
              <span>PART · {bodies.length} {bodies.length === 1 ? 'body' : 'bodies'}</span>
              {partBadge && <span className={`mass-badge ${partBadge.tone}`}>{partBadge.label}</span>}
            </div>
            <div className="empty" aria-busy={busy || undefined}>{busy ? 'Updating…' : 'Model failed — fix or undo to inspect.'}</div>
          </div>
        )}
        {!sel1 && !selBodies.length && !selection.vertices?.length && bodies.length > 0 && fresh && singlePointCloud && (
          <PointCloudInspector doc={doc} body={singlePointCloud} commit={commit} onFit={fitBounds} />
        )}
        {!sel1 && !selBodies.length && bodies.length > 0 && fresh && partMass && !singlePointCloud && (() => {
          const box = nativeBoundsOf(bodies);
          const partBoundsStr = `${[0, 1, 2].map(k => quantityText(box.max[k] - box.min[k], fmt(Math.round((box.max[k] - box.min[k]) * 100) / 100))).join(' × ')} mm${box.basis === 'display mesh' ? ' (mesh)' : ''}`;
          return (
            <div className="insp-body part-summary">
              <div className="insp-row-head">
                <span className="insp-group-title">Part Overview</span>
                <span className="insp-pill">{bodies.length} {bodies.length === 1 ? 'body' : 'bodies'}</span>
              </div>
              {partBadge && <span className={`mass-badge ${partBadge.tone}`}>{partBadge.label}</span>}
              {partMass.kind === 'complete' && partMass.properties ? (
                <div className="insp-metrics">
                  <div className="insp-metric">
                    <span className="insp-metric-label">Mass</span>
                    <b className="insp-metric-val">{quantityText(partMass.properties.mass, fmt(Math.round(partMass.properties.mass * 10) / 10))} g</b>
                  </div>
                  <div className="insp-metric">
                    <span className="insp-metric-label">COM (mm)</span>
                    <b className="insp-metric-val">{partMass.properties.centroid.map(v => fmt(Math.round(v * 100) / 100)).join(', ')}</b>
                  </div>
                  <div className="insp-metric insp-metric-wide" title={box.basis === 'native' ? 'Exact native B-rep enclosing bounds' : 'Display mesh bounding box'}>
                    <div className="min-w-0">
                      <span className="insp-metric-label block">Bounds</span>
                      <b className="insp-metric-val">{partBoundsStr}</b>
                    </div>
                    <label className={'insp-toggle-pill insp-toggle-pill-sm' + (showBox ? ' on' : '')}>
                      <input type="checkbox" aria-label="Show the bounding box" checked={showBox} onChange={e => setShowBox(e.target.checked)} />
                      <span>Box</span>
                    </label>
                  </div>
                </div>
              ) : (
                <>
                  <MassSummarySection scope="part" summary={partMass} bodies={bodies} onSelectBody={selectBodyIndex} />
                  {partMass.kind !== 'pending' && (
                    <div className="insp-metric insp-metric-wide" title={box.basis === 'native' ? 'Exact native B-rep enclosing bounds' : 'Display mesh bounding box'}>
                      <div className="min-w-0">
                        <span className="insp-metric-label block">Bounds</span>
                        <b className="insp-metric-val">{partBoundsStr}</b>
                      </div>
                      <label className={'insp-toggle-pill insp-toggle-pill-sm' + (showBox ? ' on' : '')}>
                        <input type="checkbox" aria-label="Show the bounding box" checked={showBox} onChange={e => setShowBox(e.target.checked)} />
                        <span>Box</span>
                      </label>
                    </div>
                  )}
                </>
              )}
              <EmptyState
                compact
                description="Select a body, face, or edge in the viewport or tree to inspect appearance, material, and geometry."
              />
            </div>
          );
        })()}
        {children}
      </aside>;
}
