import { BarocssError, DEFAULT_REPAIR, inspectStepFlatnessPmi, isAbortError, meshBrepError, type StepPmiInspectionReport, type StepPresentationLossSummary } from '@barocss/cad';
import { importKicadPcbDocumentAsync } from '@barocss/cad-model/assembly';
import { emptyDoc, withNode, type Side, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { DirectGeometry } from '@barocss/cad-model/engine/direct';
import type { StudioNotice } from '../app/studioNotice';
import { loadDirect } from '@barocss/cad-model/engine/directModule';
import { stepLengthUnit } from '@barocss/cad-model/engine/stepUnits';
import { readMeshFile } from '@barocss/cad-model/engine/meshImport';
import { importPointCloudFile } from '@barocss/cad-model/engine';
import { DWG_ROUTES, dwgRefusal } from '@barocss/cad-model/sketch/dxfRead';
import { parseDxfImportSource } from './dxfImportModel';
import type { DxfImportQuestion } from './DxfImportDialog';
import { emptyDirect } from '../app/directGeometry';
import { bodyTopologyCounts } from '../ui/bodyTopologyLabel';
import { quantityText } from '../ui/quantityText';
import type { EngineClient } from '../engine/client';
import type { MeshImportController } from './useMeshImport';
import { isImportedFile, isPointCloudFile } from './importedFilePredicates';
export { isImportedFile, isPointCloudFile };
export interface ImportOwner { isCurrent(): boolean }
interface ImportedFileOptions {
  doc: StudioDoc;
  ownership: ImportOwner;
  worker: { engine: EngineClient; nextRevision(): number };
  mesh: Pick<MeshImportController, 'setStage' | 'setRepairAsk' | 'setMeshAsk'> & Partial<Pick<MeshImportController, 'beginStageAbort'>>;
  dxf?: { setDxfAsk(ask: DxfImportQuestion | null): void };
  changes: { onOpened(doc: StudioDoc, name: string, onAccepted: () => void): void; commitDoc?(next: StudioDoc): boolean; commitDirect(next: DirectGeometry, selection?: string[]): boolean; fitLater(): void };
  onNotice(notice: StudioNotice): void;
}
function stepPresentationNotice(loss: StepPresentationLossSummary): string {
  const counts = [[loss.layers, 'presentation-layer'], [loss.semanticPmi, 'semantic PMI']] as const;
  const named = counts.filter(([count]) => count > 0).map(([count, name]) => `${count} ${name} record${count === 1 ? '' : 's'}`);
  return named.length ? ` ${named.join(' and ')} ${loss.layers + loss.semanticPmi === 1 ? 'was' : 'were'} not applied.` : '';
}
function stepFlatnessPmiNotice(pmi: StepPmiInspectionReport | null): string {
  if (!pmi) return '';
  const parts: string[] = [];
  if (pmi.flatness.length > 0) {
    const items = pmi.flatness.map(r => `${r.toleranceMM} mm on ${r.targetFaceNames.filter(Boolean).join('/') || `#${r.targetStepFaceEntityIds.join(',')}`}`);
    parts.push(`${pmi.flatness.length} AP242 flatness PMI record${pmi.flatness.length === 1 ? '' : 's'} verified (${items.join('; ')}).`);
  }
  if (pmi.invalidFlatness.length > 0) {
    parts.push(`${pmi.invalidFlatness.length} malformed flatness PMI record${pmi.invalidFlatness.length === 1 ? '' : 's'} rejected.`);
  }
  if (pmi.unsupportedPmi.length > 0) {
    parts.push(`${pmi.unsupportedPmi.length} unsupported PMI record${pmi.unsupportedPmi.length === 1 ? '' : 's'} omitted.`);
  }
  return parts.length ? ` ${parts.join(' ')}` : '';
}
/** Format-specific import routes, valid only while their Open intent still owns the document. */
export async function openImportedFile(file: File, { doc, ownership, worker, mesh, dxf, changes, onNotice: setToast }: ImportedFileOptions): Promise<void> {
  if (!ownership.isCurrent()) return;
  const { engine, nextRevision } = worker;
  const { setStage, setRepairAsk, setMeshAsk, beginStageAbort } = mesh;
  const { onOpened, commitDoc, commitDirect, fitLater } = changes;
  let signal: AbortSignal | undefined;
  try {
      // A DWG is not read (O61): its routes named, the part unchanged.
      if (/\.dwg$/i.test(file.name)) { const bytes = await file.slice(0, 6).arrayBuffer(); if (!ownership.isCurrent()) return; const e = dwgRefusal(new TextDecoder('latin1').decode(new Uint8Array(bytes)));  setToast({ title: 'DWG files are not read', hint: e ? e.message.replace(/^\[[A-Z_]+\] /, '') : `This is not a DWG file the studio knows. ${DWG_ROUTES}`, detail: '' }); return; }
      // An ASCII DXF file parses its 2D entities and opens the interactive Sketch/Extrude import dialog.
      if (/\.dxf$/i.test(file.name)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!ownership.isCurrent()) return;
        const name = file.name.replace(/\.dxf$/i, '').trim() || 'dxf-import';
        const source = parseDxfImportSource(bytes, name);
        dxf?.setDxfAsk({ name, source, hasExistingNodes: doc.nodes.length > 0 });
        return;
      }
      // A KiCad PCB file builds a linked parametric board substrate with copper layers, castellations, and 3D components.
      if (/\.kicad_pcb$/i.test(file.name)) {
        const source = await file.text();
        if (!ownership.isCurrent()) return;
        const name = file.name.replace(/\.kicad_pcb$/i, '');
        setStage('importing KiCad PCB');
        const built = await importKicadPcbDocumentAsync(source, { fileName: file.name });
        if (!ownership.isCurrent()) return;
        setStage(null);
        const pcb = built.doc.pcb!;
        const castCount = pcb.holes.filter(h => h.castellated).length;
        onOpened(built.doc, pcb.titleBlock.title || name, () => {
          setToast({
            title: 'KiCad PCB imported',
            hint: `${pcb.thicknessMM} mm board · ${pcb.layers.length} layers · ${pcb.holes.filter(h => h.selected).length} drills (${castCount} castellated) · ${pcb.components.length} components`,
            detail: '',
            documentOpen: true,
          });
        });
        return;
      }
      // A STEP file starts a new part from its solids.
      if (/\.(step|stp)$/i.test(file.name)) {
        const name = file.name.replace(/\.(step|stp)$/i, ''), step = await file.text();
        if (!ownership.isCurrent()) return;
        const unit = stepLengthUnit(step);
        signal = beginStageAbort?.();
        // A file of meshes only (AP242 tessellated: scans, other systems' exports) is checked like an STL: closed and
        // clean it imports as it is (its faces' names kept), else through the repair gate as a mesh (R3.5, D48).
        setStage('reading the file');
        const meshes = await engine.stepMeshes(step, { signal, onProgress: p => { if (ownership.isCurrent()) setStage(p.stage, p); } });
        if (!ownership.isCurrent() || signal?.aborted) return;
        setStage(null);
        if (meshes && 'error' in meshes) { if (meshes.error !== 'stopped') setToast({ title: 'Could not open this file', hint: `${meshes.error[0].toUpperCase()}${meshes.error.slice(1)}. Your part is unchanged.`, detail: meshes.error }); return; }
        if (meshes) {
          // (Typed arrays, not number lists: posted to the worker by copying bytes, not element by element; PERF3 B13.)
          const k = unit.to, positions = new Float64Array(meshes.reduce((n, m) => n + m.positions.length, 0)), indices = new Uint32Array(meshes.reduce((n, m) => n + m.indices.length, 0));
          let pv = 0, pi = 0;
          for (const m of meshes) { const base = pv / 3; for (let i = 0; i < m.positions.length; i++) positions[pv++] = m.positions[i] * k; for (let i = 0; i < m.indices.length; i++) indices[pi++] = base + m.indices[i]; }
          setStage('checking the mesh');
          const d = await engine.diagnose(positions, indices);
          if (!ownership.isCurrent() || signal?.aborted) return;
          setStage(null);
          if ('error' in d) { if (d.error !== 'stopped') setToast({ title: 'Could not read this mesh', hint: d.error, detail: '' }); return; }
          if (!d.closed || d.degenerate || d.duplicates || d.selfIntersections) { setRepairAsk({ owner: ownership, mode: 'import', name, format: 'STEP', unit: 'mm', positions, indices, diagnosis: d, steps: DEFAULT_REPAIR, result: null }); return; }
        }
        // Preserve multi-level STEP assembly definitions, instances and placements without flattening (#805).
        setStage('reading the assembly');
        let presentationNotice = '';
        const assembly = await engine.stepAssembly(step, name, {
          signal, onProgress: p => { if (ownership.isCurrent()) setStage(p.stage, p); },
          onPresentationLosses: losses => { presentationNotice = stepPresentationNotice(losses); },
        });
        if (!ownership.isCurrent() || signal?.aborted) return;
        setStage(null);
        if (assembly && 'error' in assembly) {
          if (assembly.error !== 'stopped') setToast({ title: 'Could not open this file', hint: `The kernel can’t read it as STEP: ${assembly.error}. Your part is unchanged.`, detail: assembly.error });
          return;
        }
        if (assembly) {
          onOpened(assembly.doc, name, () => {
            const placedCount = assembly.leafOccurrenceCount || assembly.solidCount;
            const defCount = assembly.partDefinitionCount;
            setToast({
              title: 'STEP assembly opened',
              hint: `${placedCount} placed part${placedCount === 1 ? '' : 's'} (${defCount} definition${defCount === 1 ? '' : 's'}), ${assembly.schema}, ${unit.declared ? `in ${unit.name}` : 'no length unit declared (read as millimetres)'}${unit.to !== 1 ? `, scaled ×${unit.to} to millimetres` : ''}; ${quantityText(assembly.volume, Math.round(assembly.volume).toLocaleString('en-US'))} mm³ in all. Assembly hierarchy, shared definitions and placements preserved; colours and body labels omitted. Missing or DNP components: unknown without a manifest.${presentationNotice}`,
              detail: '',
              documentOpen: true,
            });
          });
          return;
        }
        // Read it before replacing the current part: a file the kernel cannot read keeps the part. Read
        // solid by solid, so that a file holding several opens as that many bodies.
        setStage('reading the solids');
        const read = await engine.part(withNode(emptyDoc(), { kind: 'import', name, step, solids: 2 }), nextRevision(), 'read', undefined, { signal, onProgress: p => { if (ownership.isCurrent()) setStage(p.stage, p); } });
        if (!ownership.isCurrent() || signal?.aborted) return;
        setStage(null);
        if (!read.ok) { setToast({ title: 'Could not open this file', hint: `The kernel can’t read it as STEP: ${read.error.detail}. Your part is unchanged.`, detail: read.error.detail }); return; }
        let next = withNode(emptyDoc(), { kind: 'import', name, step, ...(read.bodies.length > 1 ? { solids: read.bodies.length } : {}) });
        // In other units than millimetres: each solid scaled about the origin to its true size.
        const n = read.bodies.length;
        const bodies = Object.fromEntries(read.bodies.flatMap(b => b.importedLook ? [[n === 1 ? 'b0' : b.key, b.importedLook]] : []));
        const hasColours = Object.keys(bodies).length > 0;
        if (hasColours) next = { ...next, bodies };
        if (unit.to !== 1) for (let k = 0; k < n; k++) next = withNode(next, { kind: 'scale', parent: { node: 0, side: n > 1 ? `part${k}` as Side : 'solid' }, factor: unit.to, pivot: [0, 0, 0] });
        let flatnessNotice = '';
        if (/\bFLATNESS_TOLERANCE\b/i.test(step)) {
          try { flatnessNotice = stepFlatnessPmiNotice(inspectStepFlatnessPmi(step)); } catch { /* ignore malformed non-PMI STEP */ }
        }
        onOpened(next, name, () => {
          const vol = read.bodies.reduce((t, b) => t + (b.volume ?? 0), 0) * unit.to ** 3;
          setToast({ title: 'STEP opened', hint: `${bodyTopologyCounts(read.bodies)}, ${unit.declared ? `in ${unit.name}` : 'no length unit declared (read as millimetres)'}${unit.to !== 1 ? `, scaled ×${unit.to} to millimetres` : ''}; ${quantityText(vol, Math.round(vol).toLocaleString('en-US'))} mm³ in all. ${hasColours ? 'Surface colours restored. Product and body labels and assembly structure are omitted.' : 'Product and body labels, colours and assembly structure are omitted.'}${flatnessNotice}${presentationNotice}`, detail: '', documentOpen: true });
        });
        return;
      }
      // An STL or OBJ file starts a new part from its closed mesh, once its unit is chosen (the files say none).
      if (/\.(stl|obj)$/i.test(file.name)) {
        const name = file.name.replace(/\.(stl|obj)$/i, ''), format = /\.obj$/i.test(file.name) ? 'OBJ' : 'STL';
        try {
          const bytes = await file.arrayBuffer();
          if (!ownership.isCurrent()) return;
          const mesh = readMeshFile(file.name, new Uint8Array(bytes));
          if (mesh.positions.length < 9 || (mesh.indices && mesh.indices.length < 3)) {
            throw meshBrepError(`the ${format} file has no triangles`);
          }
          setMeshAsk({ owner: ownership, name, format, mesh, unit: 'mm' });
        } catch (e) {
          if (!ownership.isCurrent()) return;
          const raw = e instanceof Error ? e.message : String(e);
          const clean = raw.replace(/^\[[A-Z_]+\] /, '');
          const detail = e instanceof BarocssError && e.code ? `[${e.code}] ${clean}` : raw;
          setToast({ title: 'Could not open this file', hint: `${clean}. Your part is unchanged.`, detail });
        }
        return;
      }
      // An IGES file adds its curves, surfaces, trimmed faces, and MSBO solid shells as direct geometry (mm).
      if (/\.(igs|iges)$/i.test(file.name)) {
        const module = await loadDirect(); if (!ownership.isCurrent()) return;
        const source = await file.text(); if (!ownership.isCurrent()) return;
        const r = module.importIGESFile(doc.direct ?? emptyDirect(), source, file.name.replace(/\.(igs|iges)$/i, ''));
        if (!commitDirect(r.direct, r.direct.objects.slice((doc.direct?.objects.length ?? 0)).map(o => o.id))) return;
        const gen = r.generalReport;
        let hint: string;
        if (gen) {
          const extras: string[] = [];
          if (gen.trimmedFaces.length > 0) extras.push(`${gen.trimmedFaces.length} trimmed face${gen.trimmedFaces.length === 1 ? '' : 's'}`);
          if (gen.solids.length > 0) extras.push(`${gen.solids.length} MSBO solid${gen.solids.length === 1 ? '' : 's'}`);
          const skipped = Object.entries(gen.skippedEntities);
          const skippedNote = skipped.length
            ? ` Skipped unsupported types: ${skipped.map(([t, n]) => `Type ${t} (×${n})`).join(', ')}.`
            : '';
          const unitNote = gen.units !== 'mm' ? `scaled from ${gen.units} to mm` : 'in mm';
          hint = `${r.curves} curve${r.curves === 1 ? '' : 's'} and ${r.surfaces} surface${r.surfaces === 1 ? '' : 's'}${extras.length ? ` (${extras.join(', ')})` : ''} added as Direct geometry, ${unitNote}.${skippedNote}`;
        } else {
          hint = `${r.curves} curve${r.curves === 1 ? '' : 's'} and ${r.surfaces} surface${r.surfaces === 1 ? '' : 's'} added as curves and surfaces (Direct), in mm.`;
        }
        setToast({ title: 'IGES opened', hint, detail: '', documentOpen: true });
        fitLater();
        return;
      }
      // A point cloud file (.ply, .xyz/.csv, .pts, .e57) imports as a dedicated point-cloud body.
      if (isPointCloudFile(file.name)) {
        const baseName = file.name.replace(/\.(ply|xyz|csv|pts|e57)$/i, '').trim() || 'Scan';
        setStage('importing point cloud');
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!ownership.isCurrent()) return;
        const imported = await importPointCloudFile(bytes, { filename: file.name, name: baseName });
        if (!ownership.isCurrent()) return;
        setStage(null);
        const nextDoc: StudioDoc = withNode(doc, imported.node);
        const notify = () => {
          const modeLabel = imported.node.display?.colorMode ?? 'elevation';
          const warn = imported.warnings.length ? ` ${imported.warnings[0]}` : '';
          setToast({
            title: 'Point cloud opened',
            hint: `${imported.pointCount.toLocaleString()} points (${imported.node.format.toUpperCase()}, ${imported.node.unit} -> mm, color: ${modeLabel}).${warn}`,
            detail: '',
            documentOpen: true,
          });
        };
        if (doc.nodes.length === 0 || !commitDoc) {
          onOpened(withNode(emptyDoc(), imported.node), baseName, () => { notify(); fitLater(); });
        } else if (commitDoc(nextDoc)) {
          notify();
          fitLater();
        }
        return;
      }
      // A .barocad source adds its curves and surfaces to the part as direct geometry. (Only .barocad: `.cad` is other
      // programs' extension, owner 2026-10-24.)
      if (/\.barocad$/i.test(file.name)) {
        const module = await loadDirect(); if (!ownership.isCurrent()) return;
        const source = await file.text(); if (!ownership.isCurrent()) return;
        const next = module.importSource(doc.direct ?? emptyDirect(), source, file.name.replace(/\.barocad$/i, ''));
        if (!commitDirect(next, next.objects.slice((doc.direct?.objects.length ?? 0)).map(o => o.id))) return;
        fitLater();
        return;
      }
  } catch (error) {
    if (!ownership.isCurrent() || isAbortError(error)) return;
    setStage(null);
    const raw = error instanceof Error ? error.message : String(error);
    const clean = raw.replace(/^\[[A-Z_]+\] /, '');
    const hint = /Your part is unchanged\.?$/i.test(clean)
      ? clean
      : `${clean}${/[.!?]$/.test(clean) ? '' : '.'} Your part is unchanged.`;
    const detail = error instanceof BarocssError && error.code ? `[${error.code}] ${clean}` : '';
    setToast({ title: 'Could not open this file', hint, detail });
  }
}
