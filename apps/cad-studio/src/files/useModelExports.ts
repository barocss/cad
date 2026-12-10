import { emptyBodyExportHint } from '@barocss/cad-model/engine/emptyBodyExportHint';
import { hasExportTriangles, hasStlTriangles } from '@barocss/cad-model/engine/exportMeshAdmission';
import { printSourceScope } from '../viewport/printSettings';
import { bodyTopologyLabel, nativeBoundaryLabel } from '../ui/bodyTopologyLabel';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { editableStepSourceShape } from '@barocss/cad-model/engine/editableStepSource';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult, StudioStepRootScope } from '@barocss/cad-model/engine/evaluate';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import { bodyName, lookOf } from '@barocss/cad-model/app/bodies';
import { draftWarning } from '@barocss/cad-model/chat/drafts';
import { sourceBytes, sourceRecord } from '@barocss/cad-model/team/source';
import { withCutNodes } from '@barocss/cad-model/assembly/cuts';
import {
  assessDocumentPrintFacePlacement,
  bodyPrintDirection,
  printBedTransformOf,
  type ThreeMfLengthUnit,
  type ThreeMfObjectsMode,
  type PrinterProfile,
  type write3mf as Write3mfFn,
} from '@barocss/cad-model/mfg';
import { looksOnFold } from '@barocss/cad-model/assembly/looks';
import { revisionOf } from '@barocss/cad-model/engine';
import { placedLooksOf } from '../state/useInstanceLooks';
import type { EngineClient } from '../engine/client';
import { downloadBytes, lumpStls, meshToStl } from '../ui/files';
import { createStepPreparation, type StepPreview, type StepMeshes } from './stepExportPreparation';
import { createEditableStepPreparation, type EditableStepPreview } from './editableStepPreparation';
import {
  computeStlApproximation,
  rescaleBinaryStl,
  stlUnitScale,
  type StlExportFormat,
  type StlExportTargetScope,
  type StlExportUnit,
} from './stlApproximation';
import {
  buildSlicerHandoffUri,
  loadSlicerHandoffConfig,
  saveSlicerHandoffConfig,
  slicerPresetOf,
  triggerSlicerProtocolUri,
  type SlicerHandoffConfig,
  type SlicerHandoffRecord,
} from './slicerHandoff';
import { writeDocumentFile } from './documentFile';
import { formatByteSize, formatStepExportToast } from './exportToastFormat';

export interface ModelExportContext {
  doc: StudioDoc;
  evaluated: StudioDoc;
  shown: StudioDoc;
  bodies: BodyResult[];
  fresh: boolean;
  busy: boolean;
  massReady: boolean;
  instancesFresh: boolean;
  instanceBodies: ReadonlyMap<string, { bodies: BodyResult[] }>;
}

export interface ModelExportOptions {
  model: ModelExportContext;
  engine: EngineClient;
  fileName: string;
  /** App's synchronous accepted-document refs, not copies updated by an effect. */
  current: { doc: RefObject<StudioDoc>; evaluated: RefObject<StudioDoc>; shown: RefObject<StudioDoc>; name?: RefObject<string> };
  onNotice(notice: FriendlyError): void;
  /** Optional viewport capture returning PNG bytes for embedded 3MF thumbnails. */
  captureThumbnail?: () => Promise<Uint8Array | null>;
  /** Optional URI launcher override for tests (`triggerSlicerProtocolUri`). */
  slicerUriLauncher?: (uri: string) => void;
  /** Optional user-defined printers for bed centering in 3MF exports. */
  customPrinters?: readonly PrinterProfile[];
}

function currentStepOwner(s: { model: ModelExportContext; fileName: string; current: ModelExportOptions['current'] }) {
  const visible = (s.model.shown.instances ?? []).filter(i => !i.hidden);
  const placed = visible.flatMap(i => s.model.instanceBodies.get(i.id)?.bodies ?? []);
  const all = [...s.model.bodies, ...placed];
  const mesh = (body: BodyResult) => body.family === 'faceted' && body.role !== 'infill';
  return { doc: s.current.doc.current, shown: s.current.shown.current, evaluated: s.current.evaluated.current, name: s.current.name?.current ?? s.fileName,
    fresh: s.model.fresh && s.model.instancesFresh && !s.model.busy && s.current.doc.current === s.model.doc && s.current.evaluated.current === s.model.evaluated && s.current.shown.current === s.model.shown,
    hasBody: all.some(b => b.role !== 'infill' && !b.band), hasMeshes: all.some(mesh),
    hasVisibleMeshes: placed.some(mesh) || s.model.bodies.some(b => mesh(b) && !lookOf(s.model.shown, b).hidden) };
}
const stlMeshLoss = (unit: StlExportUnit, format: StlExportFormat = 'binary') => {
  const unitName = unit === 'm' ? 'metres' : unit === 'in' ? 'inches' : 'millimetres';
  if (format === 'ascii-named-faces') {
    return `ASCII named-face solids (\`solid <faceName>\`) for CFD meshers. Coordinates use ${unitName}. STL leaves out the unit setting, colours, and editable CAD data.`;
  }
  return `Triangles only. Coordinates use ${unitName}. STL leaves out the unit setting, colours, body names and editable CAD data.`;
};
const stlPlacedLoss = 'Visible placed parts are omitted. Automatic writes root bodies only.';
const asciiHasFacets = (bytes: Uint8Array) => /\bfacet\s+normal\b/i.test(new TextDecoder().decode(bytes));

function lastStepMeshes(): StepMeshes {
  try { const stored = localStorage.getItem('studio.stepMeshes'); if (stored === 'planar' || stored === 'tessellated') return stored; } catch { /* private mode */ }
  return 'auto';
}

/** STEP, STL, quote and 3MF actions for the current evaluated model. */
const STL_STOPPED_RESULT = { stopped: true } as const;
const THREE_MF_NOT_WRITTEN_ERROR: {
  readonly kind: 'error';
  readonly errorTitle: string;
  readonly errorHint: string;
  readonly current?: () => boolean;
} = {
  kind: 'error',
  errorTitle: 'Not written yet',
  errorHint: 'The part and every visible placed part must be up to date before 3MF export. Wait for evaluation, or fix a failed part.',
};
const THREE_MF_CANCELLED = { kind: 'cancelled' as const };

export function useModelExports({ model, engine, fileName, current, onNotice, captureThumbnail, slicerUriLauncher, customPrinters }: ModelExportOptions) {
  const { doc, evaluated, bodies, fresh, busy, massReady, instanceBodies } = model;
  const customPrintersRef = useRef(customPrinters);
  customPrintersRef.current = customPrinters;
  const { doc: docNow, evaluated: evaluatedRef, shown: shownRef } = current;
  /** Asked how mesh bodies go out when the part has any (R3.5, D48): its answer kept in this browser. */
  const [stepPreview, setStepPreview] = useState<StepPreview | null>(null);
  const stepLatest = useRef<ModelExportOptions>({ model, engine, fileName, current, onNotice, captureThumbnail, slicerUriLauncher });
  stepLatest.current = { model, engine, fileName, current, onNotice, captureThumbnail, slicerUriLauncher };
  const stepControl = useRef<ReturnType<typeof createStepPreparation> | null>(null);
  if (!stepControl.current) stepControl.current = createStepPreparation({
    current: () => currentStepOwner(stepLatest.current),
    step: (d, name, meshes, rootScope) => stepLatest.current.engine.step(d, name, meshes, rootScope), changed: setStepPreview,
    notice: hint => stepLatest.current.onNotice({ title: 'STEP not prepared', hint, detail: '' }),
    download: (bytes, name, captured) => {
      downloadBytes(bytes, name, 'model/step');
      const latest = stepLatest.current;
      const placedSolids = (latest.model.shown.instances ?? [])
        .filter(i => !i.hidden)
        .reduce((sum, i) => sum + (latest.model.instanceBodies.get(i.id)?.bodies.length ?? 0), 0);
      const solidCount = Math.max(latest.model.bodies.length + placedSolids, Object.keys(captured.outputs ?? {}).length);
      latest.onNotice(formatStepExportToast({
        fileName: name,
        bytes: bytes.byteLength,
        solidCount,
        draftWarning: draftWarning(captured),
      }));
    },
  });
  const [editablePreview, setEditablePreview] = useState<EditableStepPreview | null>(null);
  const copyControl = useRef<ReturnType<typeof createEditableStepPreparation> | null>(null);
  if (!copyControl.current) copyControl.current = createEditableStepPreparation({
    current: () => currentStepOwner(stepLatest.current),
    prepare: source => stepLatest.current.engine.editableStepCopy(source),
    changed: setEditablePreview,
    write: (candidate, name) => {
      const notice = stepLatest.current.onNotice;
      try {
        writeDocumentFile(candidate, name);
        notice({ title: 'Editable copy written', hint: 'Open the BCAD copy to edit its new features.', detail: '' });
      } catch (error) {
        notice({ title: 'Could not write the editable copy', hint: error instanceof Error ? error.message : String(error), detail: '' });
      }
    },
  });
  const clearStepAsk = () => { stepControl.current?.cancel(); copyControl.current?.cancel(); };
  useEffect(() => { stepControl.current?.reconcile(); copyControl.current?.reconcile(); },
    [doc, evaluated, model.shown, fileName, fresh, busy, instanceBodies, model.instancesFresh]);
  useEffect(() => () => { stepControl.current?.dispose(); copyControl.current?.dispose(); }, []);
  const reviewEditableCopy = () => { stepControl.current?.cancel(); return copyControl.current!.prepare(); };
  const [stlAsk, setStlAsk] = useState(false), [stlQuality, setStlQuality] = useState<'automatic' | '8' | '16' | '32'>('automatic'), [stlBusy, setStlBusy] = useState(false);
  const [stlTarget, setStlTarget] = useState<StlExportTargetScope>('all');
  const [stlFormat, setStlFormat] = useState<StlExportFormat>('binary');
  const [stlUnit, setStlUnit] = useState<StlExportUnit>('mm');
  const stlHasBedOrientation = Boolean(doc.print || bodies.some(b => !!lookOf(doc, b).printFace));
  const [stlOrientToBed, setStlOrientToBed] = useState<boolean>(() => stlHasBedOrientation);
  const [threeMfObjectsMode, setThreeMfObjectsMode] = useState<ThreeMfObjectsMode>('body');
  const [threeMfEmbedThumbnail, setThreeMfEmbedThumbnail] = useState<boolean>(true);
  const [slicerConfig, setSlicerConfig] = useState<SlicerHandoffConfig>(() => loadSlicerHandoffConfig());
  const [slicerBusy, setSlicerBusy] = useState(false);
  const [lastSlicerHandoff, setLastSlicerHandoff] = useState<SlicerHandoffRecord | null>(null);
  const updateSlicerConfig = (patch: Partial<SlicerHandoffConfig>) => {
    setSlicerConfig(prev => {
      const next: SlicerHandoffConfig = {
        ...prev,
        ...patch,
        ...(patch.slicer && !patch.format ? { format: slicerPresetOf(patch.slicer).recommendedFormat } : {}),
      };
      saveSlicerHandoffConfig(next);
      return next;
    });
  };
  const effectiveStlTarget: StlExportTargetScope = stlTarget.startsWith('body:') && !bodies.some(b => `body:${b.key}` === stlTarget) ? 'all' : stlTarget;
  const stlTargetOptions: readonly { readonly value: StlExportTargetScope; readonly label: string }[] = [
    { value: 'all', label: `All root bodies (${bodies.length})` },
    { value: 'visible', label: `Visible root bodies (${bodies.filter(body => !lookOf(doc, body).hidden).length})` },
    ...(bodies.length > 1
      ? bodies.map(body => ({
          value: `body:${body.key}` as StlExportTargetScope,
          label: `Body: ${bodyName(doc, body)}${lookOf(doc, body).hidden ? ' [hidden]' : ''}`,
        }))
      : []),
  ];
  const stlSelectedBodies = effectiveStlTarget === 'visible'
    ? bodies.filter(body => !lookOf(doc, body).hidden)
    : effectiveStlTarget.startsWith('body:')
      ? bodies.filter(body => `body:${body.key}` === effectiveStlTarget)
      : bodies;
  const stlOmittedHiddenCount = effectiveStlTarget === 'visible' ? bodies.filter(body => !!lookOf(doc, body).hidden).length : 0;
  const stlOmittedUnselectedCount = effectiveStlTarget.startsWith('body:') ? Math.max(0, bodies.length - stlSelectedBodies.length) : 0;
  const stlTargetLabel = stlTargetOptions.find(opt => opt.value === effectiveStlTarget)?.label ?? 'All root bodies';
  const stlHasPlacedParts = model.shown.instances?.some(i => !i.hidden) ?? false;
  const stlPlacedHint = stlQuality === 'automatic' ? stlPlacedLoss : 'Draft, Standard and Fine require no visible placed parts.';
  const stlTargets = stlSelectedBodies.map(body => ({ key: body.key, name: bodyName(doc, body), type: bodyTopologyLabel(body), boundaries: nativeBoundaryLabel(body), open: !!body.topology?.openShells, hidden: !!lookOf(doc, body).hidden }));
  const stlLossText = stlMeshLoss(stlUnit, stlFormat);
  const stlLossHint = stlHasPlacedParts ? `${stlPlacedHint} ${stlLossText}` : stlLossText;
  const stlApproximation = computeStlApproximation(stlSelectedBodies, stlQuality, stlHasPlacedParts, {
    unit: stlUnit,
    stlFormat,
    targetScope: effectiveStlTarget,
    targetLabel: stlTargetLabel,
    omittedHiddenCount: stlOmittedHiddenCount,
    omittedUnselectedCount: stlOmittedUnselectedCount,
    sourceRevision: revisionOf(doc),
  });
  const stlGeneration = useRef(0), stlPending = useRef(false), stlCancelButton = useRef<HTMLButtonElement>(null);
  const cancelStlExport = () => { stlGeneration.current++; stlPending.current = false; setStlBusy(false); setStlAsk(false); };
  const askStlExport = () => {
    stlGeneration.current++;
    stlPending.current = false;
    setStlBusy(false);
    setStlQuality('automatic');
    setStlFormat('binary');
    setStlTarget('all');
    setStlUnit('mm');
    setStlOrientToBed(Boolean(doc.print || bodies.some(b => !!lookOf(doc, b).printFace)));
    setStlAsk(true);
  };
  const exportStepFile = async (choice?: StepMeshes, rootScope: StudioStepRootScope = 'all') => {
    copyControl.current?.cancel();
    const meshes = choice ?? lastStepMeshes();
    try { localStorage.setItem('studio.stepMeshes', meshes); } catch { /* private mode */ }
    await stepControl.current!.prepare(meshes, rootScope);
  };
  const downloadStep = stepControl.current.download;
  const buildSingleBodyStl = async (
    captured: { doc: StudioDoc; evaluated: StudioDoc; unit: StlExportUnit; quality: 'automatic' | '8' | '16' | '32'; format: StlExportFormat; orientToBed: boolean },
    body: BodyResult,
    isCurrent: () => boolean,
  ): Promise<{ bytes: Uint8Array; fallback: boolean } | { stopped: true } | { error: string; detail?: string }> => {
    const unitScale = stlUnitScale(captured.unit);
    const direction = captured.orientToBed ? bodyPrintDirection(captured.doc, body) : undefined;
    const explicit = captured.quality !== 'automatic';
    const kernelOpts = {
      ...(explicit ? { segmentsPerQuarter: Number(captured.quality) } : {}),
      ...(captured.format === 'ascii-named-faces' ? { format: 'ascii-named-faces' as const, unitScale } : {}),
      ...(direction ? { orientToBed: true, direction } : {}),
    };
    const kernel = await engine.stl(captured.evaluated, body.key, Object.keys(kernelOpts).length ? kernelOpts : undefined);
    if (!isCurrent()) return STL_STOPPED_RESULT;
    if (kernel && 'error' in kernel) return { error: `STL export stopped for ${bodyName(captured.doc, body)}.`, detail: kernel.error };
    if (!kernel && explicit) return { error: `The kernel could not write ${bodyName(captured.doc, body)} at the selected STL quality. No files were downloaded.` };

    const transform = direction ? printBedTransformOf([body.mesh.positions], direction).affine12 : undefined;
    if (captured.format === 'ascii-named-faces') {
      const bytes: Uint8Array = kernel
        ? kernel
        : (await import('./exportRuntime')).meshToNamedFaceAsciiStl(body.mesh, { unitScale, ...(transform ? { transform } : {}) });
      if (!asciiHasFacets(bytes)) return { error: emptyBodyExportHint(captured.doc, body) };
      return { bytes, fallback: !kernel };
    }
    let rawBytes: Uint8Array;
    if (kernel) {
      rawBytes = kernel;
    } else if (transform) {
      const { encodeBinaryStl, transformStlPositions } = await import('./exportRuntime');
      rawBytes = encodeBinaryStl(transformStlPositions(body.mesh.positions, transform, 1), body.mesh.indices, `barocss studio mesh ${body.key}`);
    } else {
      rawBytes = meshToStl(body.mesh, body.key);
    }
    if (!hasStlTriangles(rawBytes)) return { error: emptyBodyExportHint(captured.doc, body) };
    const bytes = captured.unit === 'mm'
      ? rawBytes
      : rescaleBinaryStl(rawBytes, captured.unit, `barocss studio ${body.key} (${captured.unit})`);
    return { bytes, fallback: !kernel };
  };

  const exportStl = async () => {
    if (stlPending.current) return;
    if (!fresh) { setStlAsk(false); onNotice({ title: 'Not written yet', hint: busy ? 'The part is still evaluating: export once it is up to date.' : 'The part did not evaluate: fix it first.', detail: '' }); return; }
    const captured = {
      doc,
      shown: model.shown,
      evaluated,
      bodies: [...stlSelectedBodies],
      quality: stlQuality,
      format: stlFormat,
      orientToBed: stlOrientToBed,
      target: effectiveStlTarget,
      unit: stlUnit,
      name: fileName,
    }, explicit = captured.quality !== 'automatic';
    const refuse = (hint: string, detail = '') => { setStlAsk(false); onNotice({ title: 'Could not write STL', hint, detail }); };
    if (!captured.bodies.length) {
      refuse(captured.target === 'visible' ? 'There are no visible root bodies to export.' : 'There are no root bodies to export.');
      return;
    }
    for (const body of captured.bodies) if (!hasExportTriangles(body.mesh.positions, body.mesh.indices)) { refuse(emptyBodyExportHint(captured.doc, body)); return; }
    if (explicit && stlHasPlacedParts) { refuse('This STL quality cannot export a document with visible placed instances. Export the placed part from its own document.'); return; }
    if (explicit) for (const body of captured.bodies) {
      if (body.lumpTouch?.length) { refuse(`${bodyName(captured.doc, body)} needs a separate STL for each touching piece. That output uses the on-screen mesh; use Automatic.`); return; }
      if (body.family === 'faceted') { refuse(`${bodyName(captured.doc, body)} is a mesh body. The selected STL quality needs a BRep body; use Automatic.`); return; }
    }
    const generation = ++stlGeneration.current;
    stlPending.current = true; setStlBusy(true); stlCancelButton.current?.focus();
    const current = () => {
      if (stlGeneration.current !== generation) return false;
      if (docNow.current !== captured.doc || evaluatedRef.current !== captured.evaluated || shownRef.current !== captured.shown) { refuse('The design changed while the STL files were being prepared. Export the current design again.'); return false; }
      return true;
    };
    try {
      const fallback: string[] = [], prepared: { name: string; bytes: Uint8Array }[] = [];
      let split = 0;
      const scaleForUnit = (rawBytes: Uint8Array, label: string) =>
        captured.unit === 'mm' ? rawBytes : rescaleBinaryStl(rawBytes, captured.unit, `barocss studio ${label} (${captured.unit})`);
      for (const body of captured.bodies) {
        // Automatic keeps the existing display-mesh split for touching pieces in binary mode.
        const lumps = !explicit && captured.format === 'binary' && body.lumpTouch?.length ? lumpStls(body.mesh, body.key) : null;
        if (lumps) {
          if (!lumps.length || lumps.some(f => !hasStlTriangles(f.bytes))) { refuse(emptyBodyExportHint(captured.doc, body)); return; }
          split++;
          for (const f of lumps) {
            const bytes = scaleForUnit(f.bytes, `${body.key} lump ${f.lump + 1}`);
            prepared.push({ name: `${captured.name}-${body.key}-lump${f.lump + 1}.stl`, bytes });
          }
          continue;
        }
        const built = await buildSingleBodyStl(captured, body, current);
        if ('stopped' in built) return;
        if ('error' in built) { refuse(built.error, built.detail ?? ''); return; }
        if (built.fallback) fallback.push(bodyName(captured.doc, body));
        prepared.push({ name: `${captured.name}-${body.key}.stl`, bytes: built.bytes });
      }
      // Prepare the sidecar before any download: a failed body or stale request writes no files.
      const names = prepared.map(f => f.name);
      const source = { ...captured.shown, nodes: captured.evaluated.nodes, outputs: captured.evaluated.outputs };
      const sidecar = sourceBytes(sourceRecord(source, names));
      if (!current()) return;
      for (const file of prepared) downloadBytes(file.bytes, file.name, 'model/stl');
      downloadBytes(sidecar, `${captured.name}.source.json`, 'application/json');
      setStlAsk(false);
      const hiddenIncluded = captured.bodies.filter(body => lookOf(captured.doc, body).hidden).length;
      const scopeHint = captured.target === 'visible'
        ? `${captured.bodies.length} visible root ${captured.bodies.length === 1 ? 'body' : 'bodies'} (${stlOmittedHiddenCount} hidden excluded).`
        : captured.target.startsWith('body:')
          ? `Single body ${bodyName(captured.doc, captured.bodies[0])} (${captured.bodies[0].key}).`
          : `${captured.bodies.length} root bodies, including ${hiddenIncluded} hidden. Hidden root bodies are included.`;
      const totalStlBytes = prepared.reduce((sum, file) => sum + file.bytes.byteLength, 0);
      const primaryStlName = prepared.length === 1 ? prepared[0].name : `${prepared[0].name} (+${prepared.length - 1} more)`;
      const hints = [
        `${primaryStlName} (${formatByteSize(totalStlBytes)}).`,
        scopeHint,
        draftWarning(captured.doc),
        captured.orientToBed ? 'Oriented using Print Face / print direction onto the Z=0 bed.' : null,
        captured.bodies.some(body => !!body.topology?.openShells) ? 'Open surfaces were exported. STL may contain open mesh boundaries; this is not a watertightness or manufacturing certificate.' : null,
        stlHasPlacedParts ? stlPlacedLoss : null,
        stlMeshLoss(captured.unit, captured.format),
        fallback.length ? `${fallback.join(', ')} ${fallback.length === 1 ? 'was' : 'were'} written from the on-screen mesh (the kernel’s tessellation refused ${fallback.length === 1 ? 'it' : 'them'}).` : null,
        split ? 'A body whose pieces only touch along an edge or a point is written as one STL a piece; 3MF keeps them in one file as separate objects.' : null,
      ];
      onNotice({ title: `${captured.format === 'ascii-named-faces' ? 'ASCII Named-Face STL' : 'STL'} written: ${prepared.length} file${prepared.length === 1 ? '' : 's'} (${formatByteSize(totalStlBytes)})`, hint: hints.filter(Boolean).join(' '), detail: '' });
    } catch (error) {
      if (current()) refuse('STL export could not finish.', error instanceof Error ? error.message : String(error));
    } finally {
      if (stlGeneration.current === generation) { stlPending.current = false; setStlBusy(false); }
    }
  };

  /** The quote package (IM6, O82): the part as STEP, its moulding report and the request, one zip; what is open said. */
  const exportQuote = async () => {
    if (!fresh) { onNotice({ title: 'Not written yet', hint: busy ? 'The part is still evaluating: export once it is up to date.' : 'The part did not evaluate: fix it first.', detail: '' }); return; }
    if (!massReady) { onNotice({ title: 'Not written yet', hint: 'The part\'s masses are still being worked out: export in a moment.', detail: '' }); return; }
    const owner = { doc, shown: model.shown, evaluated, name: fileName };
    const owns = () => {
      const next = stepLatest.current, refs = next.current;
      return next.model.fresh && !next.model.busy && next.model.massReady
        && refs.doc.current === owner.doc && refs.shown.current === owner.shown && refs.evaluated.current === owner.evaluated
        && next.model.doc === owner.doc && next.model.shown === owner.shown && next.model.evaluated === owner.evaluated
        && (refs.name?.current ?? next.fileName) === owner.name;
    };
    if (!owns()) return;
    // Match the shown decoration and evaluated feature prefix that own these bodies.
    const captured = { ...model.shown, nodes: evaluated.nodes, outputs: evaluated.outputs };
    try {
      const { quotePackage, evaluateDoc } = await import('./exportRuntime');
      if (!owns()) return;
      const q = await quotePackage(captured, bodies, async d => evaluateDoc(d, 0), { name: owner.name });
      if (!owns()) return;
      if ('error' in q) { onNotice({ title: 'No quote package', hint: q.error, detail: '' }); return; }
      downloadBytes(q.zip, `${owner.name}-quote.zip`, 'application/zip');
      onNotice({ title: q.manifest.complete ? 'Quote package written' : `Quote package written: ${q.manifest.open.length} open`, hint: q.manifest.complete ? 'STEP, the moulding report and the request — no price: the moulder quotes it.' : q.manifest.open.join(' · '), detail: '' });
    } catch (error) {
      if (owns()) onNotice({ title: 'No quote package', hint: error instanceof Error ? error.message : String(error), detail: '' });
    }
  };

  /** 3MF (AM5, D76): every shown body and instance, its material and colours, turned the way it prints when chosen. */
  const buildThreeMfArtifact = async (options?: { unit?: ThreeMfLengthUnit; objects?: ThreeMfObjectsMode; thumbnail?: boolean }) => {
    const latest = stepLatest.current, owner = currentStepOwner(latest);
    const unit: ThreeMfLengthUnit = options?.unit ?? 'mm';
    const objectsMode: ThreeMfObjectsMode = options?.objects ?? threeMfObjectsMode;
    const includeThumb = options?.thumbnail ?? threeMfEmbedThumbnail;
    const visible = (latest.model.shown.instances ?? []).filter(i => !i.hidden);
    const complete = (m: ModelExportContext) => (m.shown.instances ?? []).every(i => i.hidden || m.instanceBodies.has(i.id));
    if (!owner.fresh || !complete(latest.model)) {
      return THREE_MF_NOT_WRITTEN_ERROR;
    }
    const current = () => {
      const next = currentStepOwner(stepLatest.current);
      return next.fresh && complete(stepLatest.current.model) && owner.doc === next.doc && owner.shown === next.shown && owner.evaluated === next.evaluated && owner.name === next.name;
    };
    const captured = { ...latest.model.shown, nodes: latest.model.evaluated.nodes, outputs: latest.model.evaluated.outputs };
    const parts = [{ doc: captured, bodies: latest.model.bodies }, ...visible.map(i => {
      const bodies = latest.model.instanceBodies.get(i.id)!.bodies;
      return { doc: withCutNodes(i.doc, i, captured), bodies, name: i.name, looks: looksOnFold(i, placedLooksOf(i, captured, bodies).targets) };
    })];
    const {
      assessPartBodiesPrintFacePlacement,
      isPngBytes,
      renderFallbackThreeMfThumbnail,
      threeMfModelOf,
      write3mf,
    } = await import('./exportRuntime');
    if (!current()) return THREE_MF_CANCELLED;
    let thumbnail: Uint8Array | undefined;
    if (includeThumb) {
      try {
        const capturedPng = await stepLatest.current.captureThumbnail?.().catch(() => null);
        if (capturedPng && isPngBytes(capturedPng)) thumbnail = capturedPng;
        else {
          const colors = latest.model.bodies.map(b => lookOf(captured, b).color).filter((c): c is string => typeof c === 'string' && c.length > 0);
          thumbnail = await renderFallbackThreeMfThumbnail(colors);
        }
      } catch (e) {
        if (!current()) return THREE_MF_CANCELLED;
        return {
          kind: 'error' as const,
          errorTitle: 'Could not write 3MF',
          errorHint: e instanceof Error ? e.message : String(e),
          current,
        };
      }
      if (!current()) return THREE_MF_CANCELLED;
    }
    const model = threeMfModelOf(captured, parts, owner.name, {
      objects: objectsMode,
      ...(thumbnail ? { thumbnail } : {}),
      ...(customPrintersRef.current?.length ? { printers: customPrintersRef.current } : {}),
    });
    if (typeof model === 'string') {
      const errorTitle = model.startsWith('[PRINT_FACE_CONFLICT]')
        ? 'Print Faces conflict in grouped 3MF'
        : model.startsWith('[PRINT_FACE_OBSTRUCTED]')
          ? 'Print Face cannot contact Z=0 bed'
          : model.startsWith('[PRINT_FACE_INVALID]')
            ? 'Print Face could not be resolved'
            : model.startsWith('[PRINT_BED_LAYOUT_UNVERIFIED]')
              ? '3MF print bed layout could not be verified'
              : 'Could not write 3MF';
      return { kind: 'error' as const, errorTitle, errorHint: model, current };
    }
    let r: Awaited<ReturnType<typeof Write3mfFn>>;
    try {
      r = await write3mf(unit === 'mm' ? model : { ...model, unit });
    } catch (e) {
      if (!current()) return THREE_MF_CANCELLED;
      return {
        kind: 'error' as const,
        errorTitle: 'Could not write 3MF',
        errorHint: e instanceof Error ? e.message : String(e),
        current,
      };
    }
    if (!current()) return THREE_MF_CANCELLED;
    if ('error' in r) return { kind: 'error' as const, errorTitle: 'Could not write 3MF', errorHint: r.error, current };
    const placement = assessPartBodiesPrintFacePlacement(captured, parts, { objects: objectsMode });
    const bedOrientationMode: 'print-face' | 'group-direction' | 'none' = placement.status === 'seated'
      ? 'print-face'
      : captured.print
        ? 'group-direction'
        : 'none';
    const orientedToBed = bedOrientationMode !== 'none';
    return { kind: 'ok' as const, owner, captured, parts, model, result: r, unit, objectsMode, hasThumbnail: !!thumbnail, orientedToBed, bedOrientationMode };
  };

  const exportThreeMf = async (options?: { unit?: ThreeMfLengthUnit; objects?: ThreeMfObjectsMode; thumbnail?: boolean }) => {
    const latest = stepLatest.current;
    try {
      const built = await buildThreeMfArtifact(options);
      if (built.kind === 'cancelled') return;
      if (built.kind === 'error') {
        if (!built.current || built.current()) latest.onNotice({ title: built.errorTitle, hint: built.errorHint, detail: '' });
        return;
      }
      const { owner, captured, parts, model, result: r, unit, objectsMode, hasThumbnail, bedOrientationMode } = built;
      downloadBytes(r.bytes, `${owner.name}.3mf`, 'model/3mf');
      const s = r.stats, open = s.openEdges + s.repeatedEdges;
      const grouped = model.groupedSolids;
      const purchasedRoots = printSourceScope(captured, parts[0].bodies).excludedBought;
      const count = objectsMode === 'component'
        ? `${s.items} multi-material component${s.items === 1 ? '' : 's'} (${s.objects - s.items} parts)`
        : grouped
          ? `${s.objects} object${s.objects === 1 ? '' : 's'}`
          : `${s.objects} bod${s.objects === 1 ? 'y' : 'ies'}`;
      const assemblyLoss = captured.instances?.length && objectsMode !== 'component' ? 'Assembly hierarchy, mates and variant definitions are omitted.' : null;
      const unitLabel = unit === 'm' ? 'metres' : unit === 'in' ? 'inches' : 'millimetres';
      const threeMfName = `${owner.name}.3mf`;
      const threeMfSize = formatByteSize(r.bytes.byteLength);
      const hints = [
        `${threeMfName} (${threeMfSize}).`,
        purchasedRoots.length ? `3MF includes visible purchased root bodies: ${purchasedRoots.map(body => `${body.name} (${body.key})`).join(', ')}. Print layers exclude these bodies; 3MF follows visibility, not bought/made.` : null,
        grouped ? `${grouped.objects} 3MF ${grouped.objects === 1 ? 'object contains' : 'objects contain'} ${grouped.pieces} separate solid pieces.` : null,
        draftWarning(captured),
        bedOrientationMode === 'print-face'
          ? 'Turned so the Print Face contacts the Z=0 bed.'
          : bedOrientationMode === 'group-direction'
            ? 'Group-oriented by print direction (group bounds on Z=0; no Print Face contact claimed).'
            : 'As modelled (choose a Print Face (Ctrl+B) or print direction to orient onto Z=0).',
        hasThumbnail ? 'Embedded PNG thumbnail (`/Metadata/thumbnail.png`).' : null,
        `The on-screen mesh, in ${unitLabel} (embedded), with materials and colours.`,
        model.source ? `Source revision ${model.source} embedded.` : null,
        'Editable features, parameters and history are omitted.',
        assemblyLoss,
        !assemblyLoss && captured.variability ? 'Variant definitions are omitted.' : null,
        open ? `${open} edges are not closed: the slicer may repair it.` : null,
      ];
      latest.onNotice({ title: `3MF written: ${count}, ${s.triangles.toLocaleString()} triangles · ${threeMfSize}`, hint: hints.filter(Boolean).join(' '), detail: '' });
    } catch (e) {
      latest.onNotice({ title: 'Could not write 3MF', hint: e instanceof Error ? e.message : String(e), detail: '' });
    }
  };

  /** Configurable Send to Slicer handoff: exports oriented component 3MF or STL + safe optional protocol URI launch. */
  const sendToSlicer = async (override?: Partial<SlicerHandoffConfig>): Promise<SlicerHandoffRecord | null> => {
    if (slicerBusy) return null;
    const cfg: SlicerHandoffConfig = override ? { ...slicerConfig, ...override } : slicerConfig;
    if (override) saveSlicerHandoffConfig(cfg);
    const preset = slicerPresetOf(cfg.slicer);
    const latest = stepLatest.current, owner = currentStepOwner(latest);
    if (!owner.fresh) {
      latest.onNotice({ title: 'Slicer handoff not ready', hint: latest.model.busy ? 'Wait for the design to finish evaluating.' : 'Fix evaluation errors before sending to the slicer.', detail: '' });
      return null;
    }
    setSlicerBusy(true);
    try {
      let downloadName = `${owner.name}.${cfg.format}`;
      let objectCount = 0;
      let orientedToBed = Boolean(owner.doc.print || latest.model.bodies.some(b => !lookOf(owner.shown, b).hidden && !!lookOf(owner.shown, b).printFace));
      let bedOrientationMode: 'print-face' | 'group-direction' | 'none' = owner.doc.print ? 'group-direction' : 'none';
      if (cfg.format === '3mf') {
        const built = await buildThreeMfArtifact({ unit: 'mm', objects: 'component', thumbnail: true });
        if (built.kind === 'cancelled') return null;
        if (built.kind === 'error') {
          latest.onNotice({
            title: built.errorTitle.startsWith('Print Face') ? built.errorTitle : 'Could not prepare slicer package',
            hint: built.errorHint,
            detail: '',
          });
          return null;
        }
        downloadBytes(built.result.bytes, downloadName, 'model/3mf');
        objectCount = built.result.stats.items;
        orientedToBed = built.orientedToBed;
        bedOrientationMode = built.bedOrientationMode;
      } else {
        const visibleBodies = latest.model.bodies.filter(b => !lookOf(owner.shown, b).hidden);
        const targets = visibleBodies.length ? visibleBodies : latest.model.bodies;
        if (!targets.length) {
          latest.onNotice({ title: 'Could not prepare slicer STL', hint: 'There are no root bodies to export.', detail: '' });
          return null;
        }
        const stlAssessment = assessDocumentPrintFacePlacement(owner.shown, targets, { objects: 'body' });
        bedOrientationMode = stlAssessment.status === 'seated' ? 'print-face' : owner.doc.print ? 'group-direction' : 'none';
        orientedToBed = bedOrientationMode !== 'none';
        for (const body of targets) {
          const single = await buildSingleBodyStl(
            { doc: owner.shown, evaluated: owner.evaluated, unit: 'mm', quality: 'automatic', format: 'binary', orientToBed: true },
            body,
            () => currentStepOwner(stepLatest.current).fresh && currentStepOwner(stepLatest.current).doc === owner.doc,
          );
          if ('stopped' in single) return null;
          if ('error' in single) {
            latest.onNotice({ title: 'Could not prepare slicer STL', hint: single.error, detail: single.detail ?? '' });
            return null;
          }
          const name = targets.length === 1 ? downloadName : `${owner.name}-${body.key}.stl`;
          if (targets.length === 1) downloadName = name;
          downloadBytes(single.bytes, name, 'model/stl');
        }
        objectCount = targets.length;
      }
      const uri = buildSlicerHandoffUri(cfg, downloadName);
      const launchedUri = cfg.autoLaunchUri
        ? triggerSlicerProtocolUri(uri, latest.slicerUriLauncher)
        : false;
      const record: SlicerHandoffRecord = {
        slicer: cfg.slicer,
        slicerLabel: preset.label,
        format: cfg.format,
        fileName: downloadName,
        uri,
        orientedToBed,
        objectCount,
        launchedUri,
        timestamp: Date.now(),
      };
      setLastSlicerHandoff(record);
      latest.onNotice({
        title: `Sent to ${preset.label}: ${downloadName}`,
        hint: [
          cfg.format === '3mf' ? 'Multi-material component 3MF with embedded thumbnail.' : 'Oriented binary STL mesh.',
          bedOrientationMode === 'print-face'
            ? 'Print Face seated onto Z=0 bed.'
            : bedOrientationMode === 'group-direction'
              ? 'Group-oriented by print direction (group bounds on Z=0; no Print Face contact claimed).'
              : 'As modelled (select a face and press Ctrl+B to set Print Face).',
          launchedUri ? `Dispatched handler URI ${uri}.` : `Downloaded ${downloadName}. Slicer URI: ${uri}`,
        ].join(' '),
        detail: '',
      });
      return record;
    } finally {
      setSlicerBusy(false);
    }
  };

  const [releaseBundleBusy, setReleaseBundleBusy] = useState(false);
  const exportReleaseBundle = async (context?: { branch?: string; versionId?: string; versionName?: string; baselineDoc?: StudioDoc }) => {
    if (releaseBundleBusy) return;
    if (!fresh) {
      onNotice({ title: 'Release pack not ready', hint: busy ? 'Wait for the current design to finish evaluating.' : 'Fix evaluation errors before exporting a Release Evidence Pack.', detail: '' });
      return;
    }
    setReleaseBundleBusy(true);
    try {
      const captured = { ...model.shown, nodes: evaluated.nodes, outputs: evaluated.outputs };
      const { buildReleaseEvidenceBundle } = await import('./releaseEvidenceBundle');
      const bundle = await buildReleaseEvidenceBundle({
        doc: captured,
        name: fileName,
        bodies,
        stepExporter: (d, name) => engine.step(d, name, 'auto', 'all'),
        branch: context?.branch,
        versionId: context?.versionId,
        versionName: context?.versionName,
        baselineDoc: context?.baselineDoc,
      });
      downloadBytes(bundle.zip, bundle.fileName, 'application/zip');
      const cert = bundle.certificate;
      const shaShort = cert.signature.certificateSha256.slice(0, 12);
      onNotice({
        title: `Release Evidence Pack written (${cert.artifacts.length} artifacts)`,
        hint: `SHA-256 ${shaShort}… · Hard Specs ${cert.hardSpecs.passed}/${cert.hardSpecs.total} · DFM ${cert.dfm.passed} pass${cert.issues.length ? ` · ${cert.issues.length} note(s)` : ''}`,
        detail: '',
      });
    } catch (error) {
      onNotice({ title: 'Could not build Release Evidence Pack', hint: error instanceof Error ? error.message : String(error), detail: '' });
    } finally {
      setReleaseBundleBusy(false);
    }
  };

  const changeStlQuality = (value: string) => {
    if (value === 'automatic' || value === '8' || value === '16' || value === '32') { stlGeneration.current++; setStlQuality(value); }
  };
  const changeStlFormat = (value: string) => {
    if (value === 'binary' || value === 'ascii-named-faces') { stlGeneration.current++; setStlFormat(value); }
  };
  const changeStlOrientToBed = (orient: boolean) => {
    stlGeneration.current++;
    setStlOrientToBed(orient);
  };
  const changeStlTarget = (value: string) => {
    if (value === 'all' || value === 'visible' || value.startsWith('body:')) { stlGeneration.current++; setStlTarget(value as StlExportTargetScope); }
  };
  const changeStlUnit = (value: string) => {
    if (value === 'mm' || value === 'm' || value === 'in') { stlGeneration.current++; setStlUnit(value); }
  };
  return { stepAsk: !!stepPreview || !!editablePreview, stepPreview, downloadStep, stlAsk, stlQuality, stlFormat, stlOrientToBed, stlHasBedOrientation, stlTarget: effectiveStlTarget, stlTargetOptions, stlUnit, stlBusy, stlLossHint, stlApproximation, stlTargets, stlCancelButton, clearStepAsk, changeStlQuality, changeStlFormat, changeStlOrientToBed, changeStlTarget, changeStlUnit,
    askStlExport, cancelStlExport, exportStepFile, exportStl, exportQuote, exportThreeMf, threeMfObjectsMode, setThreeMfObjectsMode, threeMfEmbedThumbnail, setThreeMfEmbedThumbnail, slicerConfig, updateSlicerConfig, slicerBusy, lastSlicerHandoff, sendToSlicer, exportReleaseBundle, releaseBundleBusy,
    editablePreview, saveEditableCopy: copyControl.current.save,
    editableCopy: (doc.nodes.length === 1 && doc.nodes[0].kind === 'import') || editableStepSourceShape(doc)
      ? { run: reviewEditableCopy, disabled: busy || !fresh || editablePreview?.stage === 'checking' } : undefined };
}

export type ModelExportController = ReturnType<typeof useModelExports>;
