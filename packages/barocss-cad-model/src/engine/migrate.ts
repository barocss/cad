import { loadAssembly } from './assemblyFile';
import { checkBrep, isFacetFace, type Brep } from '@barocss/cad';
import { dimParameterNames, isValidDimExpr, resolveDim } from '../doc/dim';
import { evaluateParameterExpressions } from './parameterUsages';
import { blindDrillHoleFieldsProblem } from './blindDrillHole';
import { shellCornerDocumentProblem, upgradeLegacyShellCorners } from './shellCornerPolicy';
import { shellWallFieldsProblem } from './shellWalls';
import { assertRevolveAxisBindings } from './revolveAxis';
import { splitOutputDocumentProblem } from './splitOutput';
import { assertPocketFloorBindings } from './pocketFloor';
import { assertDrivenSketchNode } from '../sketch/driven';
import { validateRoundedInsetDocument } from '../sketch/internal/roundedInsetRecipe';
import { MATERIALS, validateCollisionOverride, validatePhysicalOverride } from '../doc/materials';
import { fillPatternDocumentProblem } from './fillFeaturePattern';
import { circularPatternSpanProblem } from './circularPatternSpan';
import { alignDocumentProblem } from './alignRecipe';
import { placeOnFaceDocumentProblem } from './placeOnFace';
import { faceEndExtrudeProblem } from './faceEndExtrude';
import { throughCutProblem } from './throughCut';
import { regionExtrudeProblem } from './regionExtrude';
import { linearSpanPatternProblem } from './linearSpanPattern';
import { assertJoinedBossPattern } from './joinedBossPattern';
import { curvePatternDocumentProblem } from './curveFeaturePattern';
import { curveBodyPatternDocumentProblem } from './curveBodyPattern';
import { constructionPlaneDocumentProblem } from './constructionPlanes';
import { documentConnectorError } from '../assembly/connectors';
// Reading a saved .bcad file: its format and schema checked, what was filled in said, one from an older
// or newer studio or with unknown features refused — the file itself is left as it is until it is saved again.
import { directFaceDocumentProblem } from '../doc/validateFaceEdits';
import { profileReliefAndWeldBeadDocumentProblem, rectangularPatternDocumentProblem, sketchOffsetsDocumentProblem, textDocumentProblem } from '../doc/validate';
import { prefixDoc } from '../doc/graph';
import { NODE_EXTRA_FIELDS, frameSegmentEnds, type ModelFrameSegment, type StudioDoc } from '../doc/types';
import { isPluginNodeKind } from '../doc/pluginNodeResolve';
import { withConfigurationRowIdsOnDoc, withIds } from '../doc/ids';
import { documentBeadOwnershipError } from '../frames/beadOwnership';
import { checkDocumentPrintPreview } from './printPreview';
import { checkDocumentInspectionViews } from './inspectionViews';
import { checkDocumentNamedSelections } from './namedSelections';
import { checkDocumentDesignForms } from './designFormsValidate';
import { validateDocumentFrameIsolation } from '../doc/frameIsolation';
import { checkDocumentSectionViews } from './sectionViews';
import { checkDocumentSimulation } from './simulationStudy';
import { parsePcbFitBinding } from '../doc/pcbStepManifest';
import { checkDocumentCanvases } from './canvases';
import { checkDocumentBearingHousing } from './bearingContext';
import { firstProblem, refusal } from './refusal';
import { patternsProblem, savedPatternOrientationProblem } from '../assembly/patternCheck';
import { assemblyCutsProblem } from '../assembly/cuts';
import { assemblyStepsProblem } from '../assembly/steps';
import { assertRouteBundleDocument } from './routeBundle';
import { projectCurveNodeProblem } from './projectCurve';
import { surfaceEmbossNodeProblem, surfaceEmbossOrderProblem } from './surfaceEmboss';
import { assertSavedDrawingDocument } from './savedDrawing';
import { valuesProblem } from './jointValues';
import { sketch3dRefusal, type Constraint3D, type V3 } from '../frames/sketch3d';
import { hasEndpointMarker, savedEndpointPerpendicularProblem } from '../sketch/endpointPerpendicular';
import { isObj as record, isFiniteNum as finite } from '../util/guards';

/**
 * 3: bodies are keyed by feature ids (`b<k>` for `n<k>`), not by index. 4: the route bundle. Older schemas are refused.
 */
// Only schemas 3 and 4 are read; explicit route bundles require reader support for 4.
export const SCHEMA = 3;
const MAX_READ_SCHEMA = 4;
const KINDS = new Set(['plane-along-path', 'tangent-plane', 'plane-at-angle', 'three-point-plane', 'midplane', 'offset-plane', 'convert-mesh-to-cad', 'fit-mesh-section', 'driven-sketch', 'rounded-rectangle-inset', 'skeleton', 'cylindrical-wrap', 'project-curve', 'surface-emboss', 'offset-face', 'replace-face', 'delete-face', 'defeature', 'split-line', 'transform-face', 'direct-move-edge', 'text', 'text-relief', 'profile-relief', 'sketch', 'extrude', 'thin-extrude', 'region-extrude', 'face-end-extrude', 'revolve', 'decimate', 'translate', 'rotate', 'align', 'place-on-face', 'mirror', 'scale', 'linear-pattern', 'linear-span-pattern', 'linear-feature-pattern', 'rectangular-feature-pattern', 'curve-feature-pattern', 'curve-body-pattern', 'fill-feature-pattern', 'circular-pattern', 'union', 'intersect', 'difference', 'rib', 'rectangular-relief', 'mounting-boss', 'lip-groove', 'snap-fit', 'snap-groove', 'keyhole-slot', 'captive-nut-slot', 'panel-cutout', 'cable-grommet', 'vent', 'web', 'plastic-rest', 'living-hinge', 'cell-grid', 'split', 'split-face', 'separate', 'sweep', 'sweep-curve', 'loft', 'import', 'base-feature', 'mesh', 'point-cloud', 'thread', 'shell', 'shell-corner', 'shell-walls', 'chamfer', 'fillet', 'draft', 'full-round', 'face-fillet', 'face-thread', 'face-dome', 'crush-rib', 'face-knurl', 'thicken', 'band-surface', 'blend-surface', 'surface-patch', 'network-surface', 'surface-extrude', 'surface-revolve', 'rail-revolve', 'surface-loft', 'surface-sweep', 'offset-surface', 'ruled-surface', 'trim-surface', 'extend-surface', 'cap-surface', 'reverse-surface', 'unstitch-surface', 'untrim-surface', 'boundary-fill', 'sew', 'subd', 'gear', 'internal-gear', 'bevel-gear', 'worm', 'worm-wheel', 'spring', 'cam', 'pipe-flange', 'lobed-knob', 'ratchet-wheel', 'geneva-wheel', 'handwheel', 'eye-bolt', 'shaft-collar', 'bellcrank', 't-slot-nut', 'clevis-fork', 'turnbuckle', 'jaw-coupling', 'pillow-block', 'frame-corner-bracket', 'wing-nut', 'rod-end', 'sprocket', 'pulley', 'belt', 'coupling', 'connector-opening', 'connector-body', 'gusset', 'end-cap', 'frame-base-plate', 'frame-lug', 'frame-clamp', 'frame-splice', 'weld-bead', 'shaft', 'key', 'keyway', 'retaining-ring', 'pin', 'bearing', 'oring-gland', 'oring', 'rack', 'library', 'hole', 'blind-drill-hole', 'sheet-base', 'sheet-contour', 'sheet-convert', 'sheet-gusset', 'sheet-lofted-flange', 'sheet-flange', 'sheet-hem', 'sheet-jog', 'sheet-bend', 'sheet-path-flange', 'sheet-bead', 'sheet-louver', 'sheet-bridge-lance', 'sheet-extruded-hole', 'sheet-knockout', 'sheet-card-guide', 'sheet-half-shear', 'sheet-lance-tab', 'sheet-flat-cut', 'sheet-dimple', 'sheet-perforate', 'sheet-corner-relief', 'tab-and-slot', 'finger-joint', 'dogbone', 'frame-member', 'frame']);

export function readStudioDoc(text: string): { doc: StudioDoc; notes: string[] } | { error: string } {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { error: 'This is not a BaroCSS model file (it is not JSON).' }; }
  try { raw = loadAssembly(raw); }
  catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
  return readStudioDocValue(raw);
}

/** Validate a parsed native document after file-level reference resolution. */
export function readStudioDocValue(raw: unknown): { doc: StudioDoc; notes: string[] } | { error: string } {
  const o = raw as Record<string, unknown>;
  if (!o || typeof o !== 'object' || o.format !== 'barocss-cad-model') return { error: 'This is not a BaroCSS model file (no barocss-cad-model format).' };
  if (!Array.isArray(o.nodes)) return { error: 'This model file has no features list.' };
  const splitProblem = splitOutputDocumentProblem(o);
  if (splitProblem) return { error: splitProblem };
  const faceEditProblem = directFaceDocumentProblem(o);
  if (faceEditProblem) return { error: faceEditProblem };
  const connectorError = documentConnectorError(o);
  if (connectorError) return { error: connectorError };
  const previewProblem = firstProblem(checkDocumentPrintPreview(o));
  if (previewProblem) return { error: previewProblem };
  const inspectionProblem = firstProblem(checkDocumentInspectionViews(o));
  if (inspectionProblem) return { error: inspectionProblem };
  const namedSelectionProblem = firstProblem(checkDocumentNamedSelections(o));
  if (namedSelectionProblem) return { error: namedSelectionProblem };
  const designFormsProblem = firstProblem(checkDocumentDesignForms(o));
  if (designFormsProblem) return { error: designFormsProblem };
  const [frameIsolationFinding] = validateDocumentFrameIsolation(o as unknown as StudioDoc);
  if (frameIsolationFinding) return { error: frameIsolationFinding.message };
  const sectionProblem = firstProblem(checkDocumentSectionViews(o));
  if (sectionProblem) return { error: sectionProblem };
  const simulationProblem = firstProblem(checkDocumentSimulation(o));
  if (simulationProblem) return { error: simulationProblem };
  if (o.pcbFitBinding !== undefined) {
    try { o.pcbFitBinding = parsePcbFitBinding(o.pcbFitBinding); }
    catch (cause) { return { error: cause instanceof Error ? cause.message : String(cause) }; }
  }
  const canvasProblem = firstProblem(checkDocumentCanvases(o));
  if (canvasProblem) return { error: canvasProblem };
  const housingProblem = firstProblem(checkDocumentBearingHousing(o));
  if (housingProblem) return { error: housingProblem };
  const ownershipError = documentBeadOwnershipError(o);
  if (ownershipError) return { error: ownershipError };
  const patternError = patternsProblem(o as Parameters<typeof patternsProblem>[0])
    ?? savedPatternOrientationProblem(o as Parameters<typeof savedPatternOrientationProblem>[0]);
  if (patternError) return { error: refusal('PATTERN_VALUE', patternError).message };
  const cutError = assemblyCutsProblem(o as Parameters<typeof assemblyCutsProblem>[0]);
  if (cutError) return { error: refusal('VALUE', cutError).message };
  const stepError = assemblyStepsProblem(o as Parameters<typeof assemblyStepsProblem>[0]);
  if (stepError) return { error: refusal('VALUE', stepError).message };
  const schema = o.schema === undefined ? 0 : Number(o.schema), notes: string[] = [];
  if (!Number.isInteger(schema) || schema < 0) return { error: `This model file has an unreadable schema (${String(o.schema)}).` };
  if (schema > MAX_READ_SCHEMA) return { error: `This model was saved by a newer cad-studio (schema ${schema}; this one reads up to ${MAX_READ_SCHEMA}). Open it there, or save it from there in an older form.` };
  if (schema < 3) return { error: `This model was saved in an older form (${o.schema === undefined ? 'no schema' : `schema ${schema}`}); this cad-studio reads schemas 3 and 4. Re-save it with a studio that reads it.` };
  try { assertSavedDrawingDocument(o); }
  catch (cause) { return { error: cause instanceof Error ? cause.message : String(cause) }; }
  try { assertRouteBundleDocument(o); }
  catch (cause) { return { error: cause instanceof Error ? cause.message : String(cause) }; }
  const unknown = [...new Set(
    (o.nodes as Record<string, unknown>[])
      .filter(n => !KINDS.has(String(n?.kind)) && !isPluginNodeKind(String(n?.kind ?? ''), record(n) ? n : undefined))
      .map(n => String(n?.kind)),
  )];
  if (unknown.length) return { error: `This model has features this cad-studio does not know: ${unknown.join(', ')}.` };
  const shellCornerProblem = shellCornerDocumentProblem(o);
  if (shellCornerProblem) return { error: shellCornerProblem };
  const params = record(o.parameters) ? o.parameters as Record<string, number> : {};
  for (let i = 0; i < o.nodes.length; i++) {
    const node = o.nodes[i];
    if (record(node) && node.kind === 'project-curve') {
      const problem = projectCurveNodeProblem(node);
      if (problem) return { error: problem };
    }
    if (record(node) && node.kind === 'base-feature') {
      if (typeof node.name !== 'string') return { error: `Base feature ${i}: name must be a string.` };
      if (node.units !== undefined && node.units !== 'mm') return { error: `Base feature ${i}: units must be "mm".` };
      const raw = node.brep;
      if (!record(raw) || raw.format !== 'barocss-brep' || raw.version !== 0 || raw.lengthUnit !== 'mm'
        || !Array.isArray(raw.bodies) || !raw.bodies.length || !Array.isArray(raw.shells) || !raw.shells.length
        || !Array.isArray(raw.faces) || !raw.faces.length || !Array.isArray(raw.loops)
        || !Array.isArray(raw.coedges) || !Array.isArray(raw.edges) || !Array.isArray(raw.vertices)) {
        return { error: `Base feature ${i}: brep must be a valid mm barocss-brep record.` };
      }
      const brep = raw as unknown as Brep;
      if (brep.faces.some(isFacetFace)) return { error: `Base feature ${i}: faceted mesh faces are not allowed in a base feature.` };
      const report = checkBrep(brep, { strict: true });
      if (!report.valid) return { error: `Base feature ${i}: saved B-rep is invalid (${report.issues.join('; ')}).` };
    }
    if (record(node) && !KINDS.has(String(node.kind)) && record(node.fallbackSnapshot) && node.fallbackSnapshot.brep !== undefined) {
      const raw = node.fallbackSnapshot.brep;
      if (!record(raw) || raw.format !== 'barocss-brep' || raw.version !== 0 || raw.lengthUnit !== 'mm'
        || !Array.isArray(raw.bodies) || !raw.bodies.length || !Array.isArray(raw.shells) || !raw.shells.length
        || !Array.isArray(raw.faces) || !raw.faces.length || !Array.isArray(raw.loops)
        || !Array.isArray(raw.coedges) || !Array.isArray(raw.edges) || !Array.isArray(raw.vertices)) {
        return { error: `Plugin feature ${i} (${String(node.kind)}): fallbackSnapshot.brep must be a valid mm barocss-brep record.` };
      }
      const report = checkBrep(raw as unknown as Brep, { strict: true });
      if (!report.valid) return { error: `Plugin feature ${i} (${String(node.kind)}): fallbackSnapshot.brep is invalid (${report.issues.join('; ')}).` };
    }
    if (record(node) && node.kind === 'surface-emboss') {
      const problem = surfaceEmbossNodeProblem(node, params) ?? surfaceEmbossOrderProblem(node as never, i);
      if (problem) return { error: problem };
    }
    if (record(node) && node.kind === 'split-face') {
      if (typeof node.face !== 'string' || !node.face.trim()) return { error: 'Split face needs a non-empty face name.' };
      const hasPull = node.pull !== undefined, hasCurveNode = node.curveNode !== undefined, hasCurves = node.curves !== undefined;
      if ((hasPull ? 1 : 0) + (hasCurveNode ? 1 : 0) + (hasCurves ? 1 : 0) !== 1) {
        return { error: 'Split face needs a non-zero finite pull vector [x, y, z], a projected curve node, or curves.' };
      }
      if (hasPull && (!Array.isArray(node.pull) || node.pull.length !== 3 || node.pull.some(v => typeof v !== 'number' || !Number.isFinite(v)) || Math.hypot(node.pull[0], node.pull[1], node.pull[2]) <= 0)) {
        return { error: 'Split face needs a non-zero finite pull vector [x, y, z].' };
      }
      if (hasCurveNode && (!Number.isInteger(node.curveNode) || (node.curveNode as number) < 0)) {
        return { error: 'Split face curveNode must be a valid node index.' };
      }
      if (node.names !== undefined && (!Array.isArray(node.names) || node.names.some(v => typeof v !== 'string' || !v.trim()))) {
        return { error: 'Split face names must be an array of non-empty strings.' };
      }
    }
    if (record(node) && node.kind === 'shell-walls') {
      const problem = shellWallFieldsProblem(node);
      if (problem) return { error: problem };
    }
    if (record(node) && node.kind === 'blind-drill-hole') {
      const problem = blindDrillHoleFieldsProblem(node);
      if (problem) return { error: problem };
    }
    if (record(node) && node.kind === 'subd' && Object.hasOwn(node, 'steps') && node.steps !== undefined && node.steps !== 1 && node.steps !== 2) {
      return { error: 'SubD refinement steps must be 1 or 2.' };
    }
  }
  const perpendicularProblem = savedPerpendicularProblem(o.nodes);
  if (perpendicularProblem) return { error: refusal('BAD_REFERENCE', perpendicularProblem).message };
  if (o.units !== undefined && o.units !== 'mm') return { error: `This model is in ${String(o.units)}: only millimetre models are read.` };
  if (o.units === undefined) notes.push('no units given: read as millimetres');
  const parameters = o.parameters && typeof o.parameters === 'object' ? o.parameters as Record<string, number> : (notes.push('no parameters list: started empty'), {});
  const bad = Object.entries(parameters).filter(([, v]) => typeof v !== 'number' || !Number.isFinite(v)).map(([k]) => k);
  if (bad.length) return { error: `Parameters without a number: ${bad.join(', ')}.` };
  try {
    assertDrivenDocuments({ ...o, parameters });
    assertRoundedInsetDocuments(o);
  }
  catch (cause) { return { error: cause instanceof Error ? cause.message : String(cause) }; }
  const idProblem = instanceIdProblem(o, '');
  if (idProblem) return { error: refusal('VALUE', idProblem).message };
  const jointsProblem = instanceJointsProblem(o, '');
  if (jointsProblem) return { error: refusal('VALUE', jointsProblem).message };
  const rigidityProblem = instanceRigidityProblem(o, '');
  if (rigidityProblem) return { error: refusal('VALUE', rigidityProblem).message };
  const looksProblem = instanceLooksProblem(o, '');
  if (looksProblem) return { error: refusal('VALUE', looksProblem).message };
  const materialProblem = bodyMaterialProblem(o);
  if (materialProblem) return { error: refusal('VALUE', materialProblem).message };
  const skeletonProblem = skeletonDocumentProblem({ ...o, parameters });
  if (skeletonProblem) return { error: skeletonProblem };
  const planeProblem = constructionPlaneDocumentProblem({ ...o, parameters });
  if (planeProblem) return { error: planeProblem };
  const fillProblem = fillPatternDocumentProblem({ ...o, parameters });
  if (fillProblem) return { error: fillProblem };
  const curveProblem = curvePatternDocumentProblem({ ...o, parameters });
  if (curveProblem) return { error: curveProblem };
  const curveBodyProblem = curveBodyPatternDocumentProblem({ ...o, parameters });
  if (curveBodyProblem) return { error: curveBodyProblem };
  const patternProblem = rectangularPatternDocumentProblem({ ...o, parameters });
  if (patternProblem) return { error: patternProblem };
  const circularProblem = circularPatternSpanProblem(o);
  if (circularProblem) return { error: circularProblem };
  const regionProblem = regionExtrudeProblem(o, true);
  if (regionProblem) return { error: refusal('BAD_REFERENCE', `Extrude region: ${regionProblem}`).message };
  const alignProblem = alignDocumentProblem(o);
  if (alignProblem) return { error: alignProblem };
  const placeOnFaceProblem = placeOnFaceDocumentProblem(o);
  if (placeOnFaceProblem) return { error: placeOnFaceProblem };
  const faceEndProblem = faceEndExtrudeProblem(o);
  if (faceEndProblem) return { error: refusal('BAD_REFERENCE', `Extrude to face: ${faceEndProblem}`).message };
  const cutDepthProblem = throughCutProblem(o);
  if (cutDepthProblem) return { error: refusal('BAD_REFERENCE', cutDepthProblem).message };
  const linearSpanProblem = linearSpanPatternProblem(o);
  if (linearSpanProblem) return { error: refusal(linearSpanProblem.code, linearSpanProblem.message).message };
  const textProblem = textDocumentProblem({ ...o, parameters });
  if (textProblem) return { error: textProblem };
  const sketchOffsetProblem = sketchOffsetsDocumentProblem({ ...o, parameters });
  if (sketchOffsetProblem) return { error: refusal('VALUE', sketchOffsetProblem).message };
  const reliefOrBeadProblem = profileReliefAndWeldBeadDocumentProblem({ ...o, parameters });
  if (reliefOrBeadProblem) return { error: reliefOrBeadProblem };
  const drivenProblem = drivenDimensionsDocumentProblem(o, parameters);
  if (drivenProblem) return { error: drivenProblem };
  const exprProblem = parameterExpressionsDocumentProblem(o, parameters);
  if (exprProblem) return { error: exprProblem };
  const sketchExprProblem = sketchExpressionsDocumentProblem(o, parameters);
  if (sketchExprProblem) return { error: sketchExprProblem };
  const physicalOverrideProblem = physicalOverridesDocumentProblem(o);
  if (physicalOverrideProblem) return { error: physicalOverrideProblem };
  const doc: StudioDoc = withConfigurationRowIdsOnDoc(
    withIds({ ...(o as unknown as StudioDoc), format: 'barocss-cad-model' as const, schema: schema === 4 ? 4 : SCHEMA, units: 'mm' as const, parameters }),
  );
  const upgradedDoc = upgradeLegacyShellCorners(doc, notes);
  try {
    assertRouteBundleDocument(upgradedDoc);
    assertPocketFloorBindings(upgradedDoc);
    assertRevolveAxisBindings(upgradedDoc);
    for (const node of upgradedDoc.nodes) {
      if (node.kind === 'union' && node.bossPattern !== undefined && !node.suppressed) assertJoinedBossPattern(upgradedDoc, node);
    }
  }
  catch (cause) { return { error: cause instanceof Error ? cause.message : String(cause) }; }
  return { doc: { ...upgradedDoc, outputs: prefixDoc(upgradedDoc, upgradedDoc.nodes.length).outputs }, notes };
}

function physicalOverridesDocumentProblem(raw: Record<string, unknown>, scope = 'doc'): string | null {
  if (record(raw.bodies)) {
    for (const [bodyKey, look] of Object.entries(raw.bodies)) {
      if (!record(look)) continue;
      if (look.physicalOverride !== undefined) {
        const issues = validatePhysicalOverride(look.physicalOverride, `${scope}.bodies.${bodyKey}.physicalOverride`);
        if (issues.length > 0) return refusal(issues[0].code, issues[0].message).message;
      }
      if (look.collisionOverride !== undefined) {
        const issues = validateCollisionOverride(look.collisionOverride, `${scope}.bodies.${bodyKey}.collisionOverride`);
        if (issues.length > 0) return refusal(issues[0].code, issues[0].message).message;
      }
    }
  }
  if (Array.isArray(raw.instances)) {
    for (let i = 0; i < raw.instances.length; i++) {
      const inst = raw.instances[i];
      if (!record(inst)) continue;
      const label = typeof inst.id === 'string' && inst.id ? inst.id : `instances[${i}]`;
      if (inst.physicalOverride !== undefined) {
        const issues = validatePhysicalOverride(inst.physicalOverride, `${scope}.instances.${label}.physicalOverride`);
        if (issues.length > 0) return refusal(issues[0].code, issues[0].message).message;
      }
      if (inst.collisionOverride !== undefined) {
        const issues = validateCollisionOverride(inst.collisionOverride, `${scope}.instances.${label}.collisionOverride`);
        if (issues.length > 0) return refusal(issues[0].code, issues[0].message).message;
      }
      if (record(inst.looks)) {
        for (const [lookKey, look] of Object.entries(inst.looks)) {
          if (!record(look)) continue;
          if (look.physicalOverride !== undefined) {
            const issues = validatePhysicalOverride(look.physicalOverride, `${scope}.instances.${label}.looks.${lookKey}.physicalOverride`);
            if (issues.length > 0) return refusal(issues[0].code, issues[0].message).message;
          }
          if (look.collisionOverride !== undefined) {
            const issues = validateCollisionOverride(look.collisionOverride, `${scope}.instances.${label}.looks.${lookKey}.collisionOverride`);
            if (issues.length > 0) return refusal(issues[0].code, issues[0].message).message;
          }
        }
      }
      if (record(inst.doc)) {
        const nested = physicalOverridesDocumentProblem(inst.doc, `${scope}.instances.${label}.doc`);
        if (nested) return nested;
      }
    }
  }
  return null;
}

// Raw skeleton structure only: no solving, defaults or coordinate changes.
/** The stored Perpendicular rule is defined only for two distinct straight edges. */
function savedPerpendicularProblem(nodes: readonly unknown[]): string | null {
  for (const [sketch, node] of nodes.entries()) {
    if (!record(node) || node.kind !== 'sketch' || !record(node.outline) || !Array.isArray(node.outline.rules)) continue;
    const { outline } = node;
    const count = Array.isArray(outline.points) ? outline.points.length : 0;
    const straight = (index: unknown): boolean => {
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= count) return false;
      if (outline.bulges != null && (!Array.isArray(outline.bulges) || (outline.bulges[index] ?? 0) !== 0)) return false;
      if (node.profile === 'loop') {
        const segment: unknown = Array.isArray(node.segments) ? node.segments[index] : undefined;
        return record(segment) && segment.kind === 'line';
      }
      if (node.profile === 'rectangle') return index < 4;
      return node.profile === 'polygon' && Array.isArray(node.points) && index < node.points.length;
    };
    for (const [index, rule] of node.outline.rules.entries()) {
      if (record(rule) && rule.kind === 'perpendicular' && hasEndpointMarker(rule)) {
        const problem = savedEndpointPerpendicularProblem(node, rule);
        if (problem) return `Sketch ${sketch + 1}, perpendicular constraint ${index + 1}: ${problem}`;
        continue;
      }
      if (record(rule) && rule.kind === 'perpendicular' && (rule.a === rule.b || !straight(rule.a) || !straight(rule.b)))
        return `Sketch ${sketch + 1}, perpendicular constraint ${index + 1} needs two different straight edges.`;
    }
  }
  return null;
}

const SKELETON_FIELDS = new Set(['kind', 'points', 'segments', 'name', 'constraints']);
const FRAME_SEGMENT_FIELDS = new Set(['from', 'to', 'through', 'center']);
const vector = (value: unknown): value is V3 => Array.isArray(value) && value.length === 3 && finite(value[0]) && finite(value[1]) && finite(value[2]);
const direction = (value: unknown): boolean => vector(value) && Math.hypot(...value) > 0 && Number.isFinite(Math.hypot(...value));
const axis = (value: unknown): boolean => value === 'x' || value === 'y' || value === 'z';

function dimension(value: unknown, parameters: Record<string, unknown>): number | undefined {
  if (finite(value)) return value;
  const resolved = resolveDim(value, parameters as Readonly<Record<string, number>>);
  return resolved === null ? undefined : resolved;
}

function dimensionPoint(value: unknown, parameters: Record<string, unknown>): boolean {
  if (!Array.isArray(value) || value.length !== 3) return false;
  for (const x of value) if (dimension(x, parameters) === undefined) return false;
  return true;
}
const pointIndex = (value: unknown, count: number) => Number.isInteger(value) && (value as number) >= 0 && (value as number) < count;
function skeletonField(key: string): boolean {
  if (SKELETON_FIELDS.has(key)) return true;
  // Read the existing field list only when called, after the document module has initialized.
  for (const extra of NODE_EXTRA_FIELDS) if (key === extra) return true;
  return false;
}

function frameCacheProblem(node: Record<string, unknown>, parameters: Record<string, unknown>): string | null {
  if (!Array.isArray(node.points) || !Array.isArray(node.segments)) return 'requires its saved points and segments arrays, with finite or parameter coordinates';
  for (const p of node.points) if (!dimensionPoint(p, parameters)) return 'requires its saved points and segments arrays, with finite or parameter coordinates';
  const count = node.points.length;
  for (const segment of node.segments) {
    if (Array.isArray(segment)) {
      if (segment.length !== 2 || !pointIndex(segment[0], count) || !pointIndex(segment[1], count)) return 'cached segment endpoints must name saved points';
    } else {
      if (!record(segment) || Object.hasOwn(segment, 'through') === Object.hasOwn(segment, 'center')) return 'cached object segments need from, to and exactly one of through or center';
      for (const key of Object.keys(segment)) if (!FRAME_SEGMENT_FIELDS.has(key)) return 'cached object segments need from, to and exactly one of through or center';
      for (const end of frameSegmentEnds(segment as unknown as ModelFrameSegment)) if (!pointIndex(end, count)) return 'cached object segment indices and center must name saved points or finite coordinates';
      if (Object.hasOwn(segment, 'through') ? !pointIndex(segment.through, count) : !dimensionPoint(segment.center, parameters)) return 'cached object segment indices and center must name saved points or finite coordinates';
    }
  }
  return null;
}

function constraintValue(value: unknown, parameters: Record<string, unknown>): number | undefined {
  if (finite(value)) return value;
  if (record(value) && Object.keys(value).length === 1 && typeof value.parameter === 'string' && Object.hasOwn(parameters, value.parameter) && finite(parameters[value.parameter])) {
    return parameters[value.parameter] as number;
  }
  return undefined;
}

function constraintProblem(value: unknown, parameters: Record<string, unknown>): string | null {
  if (!record(value)) return 'a constraint must be an object';
  switch (value.kind) {
    case 'coincident': case 'parallel': case 'perpendicular': return null;
    case 'length': case 'distance': return constraintValue(value.value, parameters) === undefined ? 'value must be finite or name a finite document parameter' : null;
    case 'angle': return constraintValue(value.degrees, parameters) === undefined ? 'degrees must be finite or name a finite document parameter' : null;
    case 'fixed': return value.at === undefined || vector(value.at) ? null : 'fixed.at must be three finite numbers';
    case 'along': return axis(value.axis) || direction(value.axis) ? null : 'along.axis must be x, y, z or a finite nonzero vector';
    case 'on-axis': return axis(value.axis) || record(value.axis) && vector(value.axis.origin) && direction(value.axis.direction) ? null : 'on-axis.axis needs an axis name or finite origin and nonzero direction';
    case 'on-plane': return record(value.plane) && vector(value.plane.origin) && direction(value.plane.normal) ? null : 'on-plane.plane needs a finite origin and nonzero normal';
    default: return `unknown constraint kind ${String(value.kind)}`;
  }
}

function nodeProblem(node: Record<string, unknown>, parameters: Record<string, unknown>): string | null {
  for (const key of Object.keys(node)) if (!skeletonField(key)) return `unknown field ${key}`;
  if (node.id !== undefined && typeof node.id !== 'string') return 'id must be text';
  if (node.name !== undefined && typeof node.name !== 'string') return 'name must be text';
  if (!Array.isArray(node.points)) return 'points must be [x, y, z] arrays of finite numbers or finite document parameters';
  for (const p of node.points) if (!dimensionPoint(p, parameters)) return 'points must be [x, y, z] arrays of finite numbers or finite document parameters';
  const points = node.points;
  if (!Array.isArray(node.segments)) return 'segments must be pairs of integer indices of existing points';
  for (const s of node.segments) if (!Array.isArray(s) || s.length !== 2 || !pointIndex(s[0], points.length) || !pointIndex(s[1], points.length)) return 'segments must be pairs of integer indices of existing points';
  if (node.constraints === undefined) return null;
  if (!Array.isArray(node.constraints)) return 'constraints must be an array';
  // The evaluator bypasses an empty list; preserve parameter coordinates in that case too.
  if (!node.constraints.length) return null;
  for (const p of points) if (!vector(p)) return 'points with nonempty constraints must be finite numeric coordinates';
  const resolved: Constraint3D[] = [];
  for (const [i, value] of node.constraints.entries()) {
    const why = constraintProblem(value, parameters);
    if (why) return `constraints[${i}]: ${why}`;
    const c = value as Record<string, unknown>, key = c.kind === 'angle' ? 'degrees' : c.kind === 'length' || c.kind === 'distance' ? 'value' : null;
    resolved.push((key ? { ...c, [key]: constraintValue(c[key], parameters) } : c) as Constraint3D);
  }
  return sketch3dRefusal(points as V3[], node.segments as [number, number][], resolved);
}

/** An occurrence's `joints` (flexible sub-assemblies) is an object of finite numbers: the first that is not, naming the part and the key. */
function instanceJointsProblem(raw: unknown, where: string): string | null {
  if (!record(raw) || !Array.isArray(raw.instances)) return null;
  for (const [i, instance] of raw.instances.entries()) {
    if (!record(instance)) continue;
    const who = `${where}instances[${i}] (${typeof instance.id === 'string' ? instance.id : '?'})`;
    if (instance.joints !== undefined) { const why = valuesProblem(instance.joints, who); if (why) return why; }
    const inner = instanceJointsProblem(instance.doc, `${where}instances[${i}].doc.`);
    if (inner) return inner;
  }
  return null;
}

/** An occurrence's `rigidity` ('rigid' | 'flexible') and `flexible` (boolean) are consistent and well-typed recursively. */
function instanceRigidityProblem(raw: unknown, where: string): string | null {
  if (!record(raw) || !Array.isArray(raw.instances)) return null;
  for (const [i, instance] of raw.instances.entries()) {
    if (!record(instance)) continue;
    const who = `${where}instances[${i}] (${typeof instance.id === 'string' ? instance.id : '?'})`;
    if (instance.rigidity !== undefined && instance.rigidity !== 'rigid' && instance.rigidity !== 'flexible') {
      return `${who}: "rigidity" must be "rigid" or "flexible", not ${JSON.stringify(instance.rigidity)}`;
    }
    if (instance.flexible !== undefined && typeof instance.flexible !== 'boolean') {
      return `${who}: "flexible" must be a boolean, not ${JSON.stringify(instance.flexible)}`;
    }
    if ((instance.rigidity === 'rigid' && instance.flexible === true) || (instance.rigidity === 'flexible' && instance.flexible === false)) {
      return `${who}: "rigidity" (${instance.rigidity}) contradicts "flexible" (${String(instance.flexible)})`;
    }
    const inner = instanceRigidityProblem(instance.doc, `${where}instances[${i}].doc.`);
    if (inner) return inner;
  }
  return null;
}

/** An occurrence's `looks` (instance looks) is an object of looks, each with fields of the right kind: the first that is not, naming the part and the body. */
function instanceLooksProblem(raw: unknown, where: string): string | null {
  if (!record(raw) || !Array.isArray(raw.instances)) return null;
  for (const [i, instance] of raw.instances.entries()) {
    if (!record(instance)) continue;
    const who = `${where}instances[${i}] (${typeof instance.id === 'string' ? instance.id : '?'})`;
    if (instance.ghost !== undefined && typeof instance.ghost !== 'boolean') return `${who}: "ghost" is not true or false`;
    if (instance.opacity !== undefined && (typeof instance.opacity !== 'number' || !Number.isFinite(instance.opacity) || instance.opacity < 0.1 || instance.opacity > 1)) {
      return `${who}: "opacity" must be a number between 0.1 and 1`;
    }
    if (instance.looks !== undefined) {
      if (!record(instance.looks)) return `${who}: "looks" is an object of body key to look`;
      for (const [key, look] of Object.entries(instance.looks)) {
        if (!record(look)) return `${who}: the look of ${key} is an object of color, material, hidden, ghost, opacity and faces`;
        const unknown = Object.keys(look).find(f => !['color', 'material', 'hidden', 'ghost', 'opacity', 'faces'].includes(f));
        if (unknown) return `${who}: "${unknown}" is not a look field of ${key}; the fields are color, material, hidden, ghost, opacity, faces`;
        if (look.color !== undefined && (typeof look.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(look.color))) return `${who}: the colour of ${key} is not a colour like "#d9534f"`;
        if (look.material !== undefined && (typeof look.material !== 'string' || !MATERIALS.some(m => m.id === look.material))) return `${who}: the material of ${key} is not a material of the library (${MATERIALS.map(m => m.id).join(', ')})`;
        if (look.hidden !== undefined && typeof look.hidden !== 'boolean') return `${who}: "hidden" of ${key} is not true or false`;
        if (look.ghost !== undefined && typeof look.ghost !== 'boolean') return `${who}: "ghost" of ${key} is not true or false`;
        if (look.opacity !== undefined && (typeof look.opacity !== 'number' || !Number.isFinite(look.opacity) || look.opacity < 0.1 || look.opacity > 1)) return `${who}: "opacity" of ${key} must be a number between 0.1 and 1`;
        if (look.faces !== undefined && (!record(look.faces) || Object.values(look.faces).some(c => typeof c !== 'string' || !/^#[0-9a-f]{6}$/i.test(c)))) return `${who}: the face colours of ${key} are not an object of face name to colour`;
      }
    }
    const inner = instanceLooksProblem(instance.doc, `${where}instances[${i}].doc.`);
    if (inner) return inner;
  }
  return null;
}

/** Keep literal body material IDs, including unknown strings. A material ID must be a string; ghost/opacity validated too. */
function bodyMaterialProblem(root: unknown): string | null {
  const stack = [{ raw: root, where: '' }];
  while (stack.length) {
    const { raw, where } = stack.pop()!;
    if (!record(raw)) continue;
    if (record(raw.bodies)) for (const [key, look] of Object.entries(raw.bodies)) {
      if (!record(look)) continue;
      if (Object.hasOwn(look, 'material') && typeof look.material !== 'string') return `${where}bodies[${JSON.stringify(key)}].material must be a material ID string`;
      if (look.ghost !== undefined && typeof look.ghost !== 'boolean') return `${where}bodies[${JSON.stringify(key)}].ghost must be true or false`;
      if (look.opacity !== undefined && (typeof look.opacity !== 'number' || !Number.isFinite(look.opacity) || look.opacity < 0.1 || look.opacity > 1)) {
        return `${where}bodies[${JSON.stringify(key)}].opacity must be a number between 0.1 and 1`;
      }
      if (look.printFace !== undefined) {
        const pf = look.printFace;
        if (!record(pf) || typeof pf.face !== 'string' || !pf.face.length) {
          return `${where}bodies[${JSON.stringify(key)}].printFace.face must be a non-empty face name`;
        }
        if (!Array.isArray(pf.normal) || pf.normal.length !== 3 || !pf.normal.every((n: unknown) => typeof n === 'number' && Number.isFinite(n)) || Math.hypot(pf.normal[0], pf.normal[1], pf.normal[2]) <= 1e-9) {
          return `${where}bodies[${JSON.stringify(key)}].printFace.normal must be a non-zero 3D vector`;
        }
      }
    }
    if (Array.isArray(raw.instances)) raw.instances.forEach((instance, i) => {
      if (record(instance)) stack.push({ raw: instance.doc, where: `${where}instances[${i}].doc.` });
    });
    if (record(raw.pendingParts)) for (const [id, pending] of Object.entries(raw.pendingParts)) {
      if (record(pending)) stack.push({ raw: pending.doc, where: `${where}pendingParts[${JSON.stringify(id)}].doc.` });
    }
  }
  return null;
}

/** A part's id never holds "/" (it joins a path to a part inside a sub-assembly: `sub1/p2`): the first that does, in words. */
function instanceIdProblem(raw: unknown, where: string): string | null {
  if (!record(raw) || !Array.isArray(raw.instances)) return null;
  for (const [i, instance] of raw.instances.entries()) {
    if (!record(instance)) continue;
    if (typeof instance.id === 'string' && instance.id.includes('/')) return `${where}instances[${i}]: the part id "${instance.id}" cannot hold "/", which names a part inside a sub-assembly (sub1/p2). Rename the id.`;
    const inner = instanceIdProblem(instance.doc, `${where}instances[${i}].doc.`);
    if (inner) return inner;
  }
  return null;
}

const DRIVEN_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;

function drivenBodyRefOk(v: unknown, nodeCount: number): boolean {
  if (!record(v) || !Number.isInteger(v.node) || Number(v.node) < 0 || Number(v.node) >= nodeCount) return false;
  return typeof v.side === 'string' && v.side.length > 0;
}

function drivenDimensionsDocumentProblem(o: Record<string, unknown>, parameters: Record<string, number>): string | null {
  if (o.drivenDimensions === undefined) return null;
  if (!record(o.drivenDimensions)) return 'drivenDimensions must be an object mapping parameter names to driven dimension measurements.';
  const nodes = Array.isArray(o.nodes) ? o.nodes : [];
  for (const [name, spec] of Object.entries(o.drivenDimensions)) {
    if (!DRIVEN_NAME.test(name)) return `Driven dimension ${JSON.stringify(name)} must be a valid parameter name.`;
    if (Object.hasOwn(parameters, name)) return `Driven dimension ${name} conflicts with existing parameter ${name}.`;
    if (!record(spec)) return `Driven dimension ${name} must be an object.`;
    if (spec.kind === 'face-distance') {
      if (!record(spec.a) || !drivenBodyRefOk(spec.a.body, nodes.length) || typeof spec.a.face !== 'string' || !spec.a.face
        || !record(spec.b) || !drivenBodyRefOk(spec.b.body, nodes.length) || typeof spec.b.face !== 'string' || !spec.b.face) {
        return `Driven dimension ${name} (face-distance) must name valid a/b body faces.`;
      }
      if (spec.mode !== undefined && spec.mode !== 'normal' && spec.mode !== 'min') {
        return `Driven dimension ${name} mode must be "normal" or "min".`;
      }
    } else if (spec.kind === 'edge-length') {
      if (!record(spec.target) || !drivenBodyRefOk(spec.target.body, nodes.length) || typeof spec.target.edge !== 'string' || !spec.target.edge) {
        return `Driven dimension ${name} (edge-length) must name a valid body edge.`;
      }
    } else {
      return `Driven dimension ${name} has unknown kind ${JSON.stringify(spec.kind)}.`;
    }
  }
  return null;
}

/** Existing nested part and pending-part documents use their own parameters and node indices. */
function skeletonDocumentProblem(input: unknown): string | null {
  const stack: { raw: unknown; where: string }[] = [{ raw: input, where: '' }], seen = new Set<object>();
  while (stack.length) {
    const { raw, where } = stack.pop()!;
    if (!record(raw) || seen.has(raw)) continue;
    seen.add(raw);
    const parameters = record(raw.parameters) ? raw.parameters : {}, nodes = Array.isArray(raw.nodes) ? raw.nodes : [];
    for (const [i, node] of nodes.entries()) {
      if (!record(node)) continue;
      if (node.kind === 'skeleton') {
        const why = nodeProblem(node, parameters);
        if (why) return refusal('SKETCH3D_INPUT', `${where}nodes[${i}].skeleton: ${why}`).message;
      }
      // frameGeometry supports forward references. Do not replace cached frame geometry while reading.
      if (node.kind === 'frame' && record(node.follows) && Object.hasOwn(node.follows, 'skeleton')) {
        const at = node.follows.skeleton;
        if (Object.keys(node.follows).length !== 1 || !Number.isInteger(at) || (at as number) < 0 || !record(nodes[at as number]) || nodes[at as number].kind !== 'skeleton') return `${where}nodes[${i}].frame.follows.skeleton must name an existing skeleton without another follows discriminator`;
        const why = frameCacheProblem(node, parameters);
        if (why) return `${where}nodes[${i}].frame following a skeleton ${why}`;
      }
    }
    for (const [i, instance] of (Array.isArray(raw.instances) ? raw.instances : []).entries()) {
      if (!record(instance)) continue;
      stack.push({ raw: instance.doc, where: `${where}instances[${i}].doc.` });
    }
    if (record(raw.pendingParts)) for (const [id, pending] of Object.entries(raw.pendingParts)) {
      if (!record(pending)) continue;
      stack.push({ raw: pending.doc, where: `${where}pendingParts[${JSON.stringify(id)}].doc.` });
    }
  }
  return null;
}

function parameterExpressionsDocumentProblem(o: Record<string, unknown>, parameters: Record<string, number>): string | null {
  if (o.parameterExpressions === undefined) return null;
  if (!record(o.parameterExpressions)) return 'parameterExpressions must be an object mapping parameter names to expression strings.';
  const exprs: Record<string, string> = {};
  const externalScope: Record<string, number> = {};
  if (record(o.drivenDimensions)) {
    for (const k of Object.keys(o.drivenDimensions)) externalScope[k] = 1;
  }
  if (Array.isArray(o.nodes)) {
    for (const n of o.nodes) {
      if (!record(n) || n.kind !== 'sketch') continue;
      if (Array.isArray(n.references)) for (const r of n.references) if (record(r) && typeof r.name === 'string') externalScope[r.name] = 1;
      if (record(n.outline) && Array.isArray(n.outline.references)) for (const r of n.outline.references) if (record(r) && typeof r.name === 'string') externalScope[r.name] = 1;
    }
  }
  for (const [name, raw] of Object.entries(o.parameterExpressions)) {
    if (!DRIVEN_NAME.test(name)) return `Parameter expression ${JSON.stringify(name)} must have a valid parameter name.`;
    if (Object.hasOwn(externalScope, name)) return `Parameter expression ${name} conflicts with driven dimension ${name}.`;
    if (typeof raw !== 'string' || !raw.trim() || !isValidDimExpr(raw.trim())) {
      return `Parameter expression ${name} has invalid formula ${JSON.stringify(raw)}.`;
    }
    exprs[name] = raw.trim();
  }
  try {
    evaluateParameterExpressions(parameters, exprs, externalScope);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return null;
}

function validateSketchExprMap(
  raw: unknown,
  where: string,
  knownNames: ReadonlySet<string>,
): string | null {
  if (raw === undefined) return null;
  if (!record(raw)) return `${where} must be an object mapping dimension keys to expression strings.`;
  for (const [k, expr] of Object.entries(raw)) {
    if (!k || typeof expr !== 'string' || !expr.trim() || !isValidDimExpr(expr.trim())) {
      return `${where}[${JSON.stringify(k)}] has invalid formula ${JSON.stringify(expr)}.`;
    }
    for (const dep of dimParameterNames({ expr: expr.trim() })) {
      if (!knownNames.has(dep)) return `${where}[${JSON.stringify(k)}] references unknown parameter "${dep}".`;
    }
  }
  return null;
}

function sketchExpressionsDocumentProblem(o: Record<string, unknown>, parameters: Record<string, number>): string | null {
  if (!Array.isArray(o.nodes)) return null;
  const knownNames = new Set<string>(Object.keys(parameters));
  if (record(o.drivenDimensions)) for (const k of Object.keys(o.drivenDimensions)) knownNames.add(k);
  if (record(o.parameterExpressions)) for (const k of Object.keys(o.parameterExpressions)) knownNames.add(k);
  for (let i = 0; i < o.nodes.length; i++) {
    const n = o.nodes[i];
    if (!record(n) || n.kind !== 'sketch') continue;
    if (Array.isArray(n.references)) for (const r of n.references) if (record(r) && typeof r.name === 'string') knownNames.add(r.name);
    if (record(n.outline) && Array.isArray(n.outline.references)) for (const r of n.outline.references) if (record(r) && typeof r.name === 'string') knownNames.add(r.name);
  }
  for (let i = 0; i < o.nodes.length; i++) {
    const n = o.nodes[i];
    if (!record(n) || n.kind !== 'sketch') continue;
    if (record(n.outline)) {
      const p = validateSketchExprMap(n.outline.expressions, `nodes[${i}].outline.expressions`, knownNames);
      if (p) return p;
    }
    if (record(n.slot)) {
      const p = validateSketchExprMap(n.slot.expressions, `nodes[${i}].slot.expressions`, knownNames);
      if (p) return p;
    }
    for (const listKey of ['holes', 'regions'] as const) {
      const list = n[listKey];
      if (!Array.isArray(list)) continue;
      for (let j = 0; j < list.length; j++) {
        const entry = list[j];
        if (record(entry) && record(entry.outline)) {
          const p = validateSketchExprMap(entry.outline.expressions, `nodes[${i}].${listKey}[${j}].outline.expressions`, knownNames);
          if (p) return p;
        }
      }
    }
  }
  return null;
}

/** Validate recipes before ID and output classification, including part definitions. */
function assertDrivenDocuments(value: unknown): void {
  if (!record(value)) return;
  const parameters = record(value.parameters) ? value.parameters as Record<string, number> : {};
  if (Array.isArray(value.nodes)) for (const node of value.nodes) if (record(node) && node.kind === 'driven-sketch') assertDrivenSketchNode(node, parameters);
  if (Array.isArray(value.instances)) for (const instance of value.instances) if (record(instance)) assertDrivenDocuments(instance.doc);
  if (record(value.pendingParts)) for (const pending of Object.values(value.pendingParts)) if (record(pending)) assertDrivenDocuments(pending.doc);
}

/** A loaded rounded inset is an independent part; nested definitions must not bypass raw admission. */
function assertRoundedInsetDocuments(value: unknown, nested = false): void {
  if (!record(value)) return;
  if (Array.isArray(value.nodes) && value.nodes.some(node => record(node) && node.kind === 'rounded-rectangle-inset')) {
    if (nested) throw refusal('BAD_REFERENCE', 'Rounded inset: placed or pending recipes are not supported.');
    validateRoundedInsetDocument(value as unknown as StudioDoc, true);
  }
  if (Array.isArray(value.instances)) for (const instance of value.instances) if (record(instance)) assertRoundedInsetDocuments(instance.doc, true);
  if (record(value.pendingParts)) for (const pending of Object.values(value.pendingParts)) if (record(pending)) assertRoundedInsetDocuments(pending.doc, true);
}
