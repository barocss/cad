import { importStep, stepValidationProperties } from '../../packages/barocss-cad/src/index';
import type { StudioDoc } from '../../packages/barocss-cad-model/src/engine/doc';
import { exportStudioStep, type BodyResult, type EvalResult } from '../../packages/barocss-cad-model/src/engine/evaluate';
import { write3mf } from '../../packages/barocss-cad-model/src/print/threemf';
import { drawingInputs } from '../../packages/barocss-cad-model/src/chat/drawing';
import { issueContext } from '../../packages/barocss-cad-model/src/drawing/issues';
import { readDrawing } from '../../packages/barocss-cad-model/src/drawing/types';
import { sheetSvg } from '../../packages/barocss-cad-model/src/io/svg';
import { urdfOfDoc } from '../../packages/barocss-cad-model/src/chat/robot';
import { readUrdf } from '../../packages/barocss-cad-model/src/robot/urdfCheck';
import { bomPanelData, purchaseCsv } from '../../packages/barocss-cad-model/src/bom/bom';
import { assemblyBodies } from '../../packages/barocss-cad-model/src/team/assembly';
import { massProperties } from '../../packages/barocss-cad-model/src/analysis/analysis';
import { checkAssemblyStability, type DirectStabilityBodyInput } from '../../packages/barocss-physics/src/engineering';
import type { ArtifactValidation } from './types';

export function validateStepExport(
  doc: StudioDoc,
  name: string,
  options: { roundTrip?: boolean } = {},
): ArtifactValidation {
  try {
    const exported = exportStudioStep(doc, { name });
    const bytes = new TextEncoder().encode(exported.text).length;
    const hasHeader = exported.text.startsWith('ISO-10303-21;') && exported.text.includes('END-ISO-10303-21;');
    const hasSolid = exported.text.includes('MANIFOLD_SOLID_BREP') || exported.text.includes('ADVANCED_BREP_SHAPE_REPRESENTATION');
    const props = stepValidationProperties(exported.text);
    if (!hasHeader || !hasSolid) {
      return { kind: 'step', valid: false, bytes, detail: 'STEP output missing ISO-10303-21 header or B-Rep solid entity.' };
    }
    if (options.roundTrip) {
      const imported = importStep(exported.text);
      const importedBodies = imported.bodies.length;
      if (importedBodies < 1) {
        return { kind: 'step', valid: false, bytes, detail: `STEP round-trip import produced ${importedBodies} bodies.` };
      }
      return {
        kind: 'step',
        valid: true,
        bytes,
        detail: `STEP AP214 valid (${bytes} B, ${exported.scope.nativeBodies} exported -> ${importedBodies} round-trip B-Rep body, bbox=${props.box ? 'present' : 'absent'}).`,
      };
    }
    return {
      kind: 'step',
      valid: true,
      bytes,
      detail: `STEP AP214 valid (${bytes} B, ${exported.scope.nativeBodies} native body, bbox=${props.box ? 'present' : 'absent'}).`,
    };
  } catch (err) {
    return {
      kind: 'step',
      valid: false,
      bytes: 0,
      detail: `STEP export failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function validate3mfExport(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  title: string,
): Promise<ArtifactValidation> {
  try {
    if (!bodies.length) {
      return { kind: '3mf', valid: false, bytes: 0, detail: 'No evaluated bodies for 3MF export.' };
    }
    const objects = bodies.map((b, idx) => ({
      name: doc.bodies?.[b.key]?.name ?? b.key ?? `body_${idx + 1}`,
      positions: b.mesh.positions,
      indices: b.mesh.indices,
      material: doc.bodies?.[b.key]?.material ?? doc.brief?.material?.value ?? 'al6061',
      color: '#9BA4B0',
    }));
    const items = objects.map((o, idx) => ({ object: idx, name: o.name }));
    const res = await write3mf({ title, objects, items });
    if ('error' in res) {
      return { kind: '3mf', valid: false, bytes: 0, detail: `3MF export refused: ${res.error}` };
    }
    const isZip = res.bytes.length >= 4 && res.bytes[0] === 0x50 && res.bytes[1] === 0x4b && res.bytes[2] === 0x03 && res.bytes[3] === 0x04;
    const valid = isZip && res.stats.triangles > 0 && res.stats.openEdges === 0;
    return {
      kind: '3mf',
      valid,
      bytes: res.bytes.length,
      detail: valid
        ? `3MF valid ZIP (${res.bytes.length} B, ${res.stats.triangles} tris, openEdges=${res.stats.openEdges}).`
        : `3MF invalid (isZip=${isZip}, tris=${res.stats.triangles}, openEdges=${res.stats.openEdges}).`,
    };
  } catch (err) {
    return {
      kind: '3mf',
      valid: false,
      bytes: 0,
      detail: `3MF export error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function validateSvgDrawingExport(
  doc: StudioDoc,
  title: string,
  options: { minDimensions?: number } = {},
): ArtifactValidation {
  try {
    const settings = readDrawing(doc.drawing);
    const inputs = drawingInputs(doc, settings);
    if (typeof inputs === 'string') {
      return { kind: 'svg', valid: false, bytes: 0, detail: `Drawing projection failed: ${inputs}` };
    }
    const ctx = issueContext(inputs);
    const svg = sheetSvg(ctx.sheet, title);
    const bytes = new TextEncoder().encode(svg).length;
    const resolvedDims = ctx.sheet.dimensions.filter(d => d.ok);
    const lostDims = ctx.sheet.dimensions.filter(d => !d.ok);
    const minDims = options.minDimensions ?? 1;
    const hasXml = svg.includes('<?xml') && svg.includes('<svg ') && svg.includes('</svg>');
    const valid = hasXml && resolvedDims.length >= minDims && lostDims.length === 0;
    return {
      kind: 'svg',
      valid,
      bytes,
      detail: valid
        ? `SVG drawing valid (${bytes} B, ${resolvedDims.length} resolved dims, 0 lost dims).`
        : `SVG drawing check failed (xml=${hasXml}, resolved=${resolvedDims.length}, lost=${lostDims.length}, minDims=${minDims}).`,
    };
  } catch (err) {
    return {
      kind: 'svg',
      valid: false,
      bytes: 0,
      detail: `SVG drawing export failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function validateUrdfExport(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  evaluate: (d: StudioDoc) => Promise<EvalResult>,
  robotName: string,
  options: { expectedFrame?: string; minLinks?: number; minJoints?: number } = {},
): Promise<ArtifactValidation> {
  try {
    const res = await urdfOfDoc(doc, bodies, evaluate, robotName);
    if (!res.ok) {
      return {
        kind: 'urdf',
        valid: false,
        bytes: 0,
        detail: `URDF refused: ${res.refusals.map(r => `[${r.code}] ${r.message}`).join('; ')}`,
      };
    }
    const bytes = new TextEncoder().encode(res.urdf).length;
    const parsed = readUrdf(res.urdf, new Set(res.files.map(f => f.path)));
    const minLinks = options.minLinks ?? 2;
    const minJoints = options.minJoints ?? 1;
    const hasFrame = !options.expectedFrame || res.urdf.includes(options.expectedFrame);
    const valid = parsed.issues.length === 0
      && parsed.model.links.length >= minLinks
      && parsed.model.joints.length >= minJoints
      && hasFrame;
    return {
      kind: 'urdf',
      valid,
      bytes,
      detail: valid
        ? `URDF valid (${bytes} B, ${parsed.model.links.length} links, ${parsed.model.joints.length} joints, ${res.files.length} meshes, 0 issues).`
        : `URDF check failed (links=${parsed.model.links.length}, joints=${parsed.model.joints.length}, hasFrame=${hasFrame}, issues=${parsed.issues.join(',')}).`,
    };
  } catch (err) {
    return {
      kind: 'urdf',
      valid: false,
      bytes: 0,
      detail: `URDF export error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function validateBomExport(
  doc: StudioDoc,
  evaluate: (d: StudioDoc) => Promise<EvalResult>,
  options: { minRows?: number } = {},
): Promise<ArtifactValidation> {
  try {
    const data = await bomPanelData(doc, evaluate);
    const csv = purchaseCsv(data, true);
    const bytes = new TextEncoder().encode(csv).length;
    const minRows = options.minRows ?? 1;
    const rowCount = data.bom.lines.length + data.made.length;
    const totalMass = data.bom.totalMass;
    const valid = rowCount >= minRows && totalMass > 0 && csv.includes('item no.');
    return {
      kind: 'bom',
      valid,
      bytes,
      detail: valid
        ? `BOM valid (${rowCount} rows, totalMass=${totalMass.toFixed(2)} g, CSV ${bytes} B).`
        : `BOM check failed (rows=${rowCount}, totalMass=${totalMass}).`,
    };
  } catch (err) {
    return {
      kind: 'bom',
      valid: false,
      bytes: 0,
      detail: `BOM export failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function validateAssemblyStability(
  doc: StudioDoc,
  evaluate: (d: StudioDoc) => Promise<EvalResult>,
  supportPointsMM: readonly (readonly [number, number, number])[],
  minMarginMM: number,
): Promise<{ artifact: ArtifactValidation; totalMassKg: number; marginMM: number; stable: boolean }> {
  try {
    const placed = await assemblyBodies(doc, evaluate);
    const stabilityBodies: DirectStabilityBodyInput[] = [];
    const docByPart = new Map<string, StudioDoc>([
      ['base', doc],
      ...(doc.instances ?? []).map(inst => [inst.id, inst.doc] as const),
    ]);

    for (const [partId, partBodies] of placed.entries()) {
      const partDoc = docByPart.get(partId) ?? doc;
      const propsList = massProperties(partDoc, partBodies);
      for (let i = 0; i < partBodies.length; i++) {
        const b = partBodies[i];
        const mp = propsList[i];
        const massG = typeof mp?.mass === 'number' && mp.mass > 0 ? mp.mass : (b.mass ?? 0);
        const centroid = b.centroid ?? [
          (b.mesh.bounds.min[0] + b.mesh.bounds.max[0]) / 2,
          (b.mesh.bounds.min[1] + b.mesh.bounds.max[1]) / 2,
          (b.mesh.bounds.min[2] + b.mesh.bounds.max[2]) / 2,
        ];
        if (massG > 0 && centroid.every(Number.isFinite)) {
          stabilityBodies.push({
            id: `${partId}:${b.key}`,
            massKg: massG / 1000,
            comMM: [centroid[0], centroid[1], centroid[2]],
          });
        }
      }
    }

    if (!stabilityBodies.length) {
      return {
        artifact: { kind: 'stability', valid: false, bytes: 0, detail: 'No positive-mass bodies found for stability analysis.' },
        totalMassKg: 0,
        marginMM: -Infinity,
        stable: false,
      };
    }

    const result = checkAssemblyStability({
      bodies: stabilityBodies,
      supportPointsMM: supportPointsMM.map(p => [p[0], p[1], p[2]] as const),
      minMarginMM,
    });
    const payload = JSON.stringify(result);
    const bytes = new TextEncoder().encode(payload).length;
    const valid = result.stable && result.totalMassKg > 0 && result.marginMM >= minMarginMM;
    return {
      artifact: {
        kind: 'stability',
        valid,
        bytes,
        detail: valid
          ? `Stability verified via @barocss/physics/engineering (mass=${result.totalMassKg.toFixed(3)} kg, margin=${result.marginMM.toFixed(2)} mm >= ${minMarginMM} mm, CoM=[${result.centerOfMassMM.map(v => v.toFixed(1)).join(', ')}]).`
          : `Stability failed (stable=${result.stable}, margin=${result.marginMM.toFixed(2)} mm < ${minMarginMM} mm).`,
      },
      totalMassKg: result.totalMassKg,
      marginMM: result.marginMM,
      stable: result.stable,
    };
  } catch (err) {
    return {
      artifact: {
        kind: 'stability',
        valid: false,
        bytes: 0,
        detail: `Stability analysis failed: ${err instanceof Error ? err.message : String(err)}`,
      },
      totalMassKg: 0,
      marginMM: -Infinity,
      stable: false,
    };
  }
}
