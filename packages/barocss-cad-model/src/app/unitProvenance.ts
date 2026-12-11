// Provenance of length units, density, SI conversions, and body/reference identity for inspection & reporting.
import type { Reference } from '../doc/domainTypes';
import { parentsOf } from '../doc/graph';
import { briefMaterial, MATERIALS_DATA, materialData, type MaterialData } from '../doc/materials';
import type { ModelNode, StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { MESH_UNITS } from '../engine/meshImport';
import { stepLengthUnit } from '../engine/stepUnits';
import { MM_PER_FOOT, MM_PER_INCH } from '../util/units';
import { bodyMaterialOf, lookKey, lookOf, rootOf } from './bodyLook';
import { refOf } from './bodyRef';

export interface UnitProvenance {
  readonly appliedUnit: StudioDoc['units'];
  readonly appliedSystem: 'MMGS (mm, g, s)';
  readonly sourceUnit: string;
  readonly sourceDeclared: boolean;
  readonly conversionFactor: number;
  readonly scaledToApplied: boolean;
  readonly summary: string;
}

export type MaterialOwnership = 'body' | 'brief' | 'default' | 'unresolved' | 'invalid';

export interface BodyIdentityProvenance {
  readonly bodyKey: string;
  readonly featureRef: string;
  readonly lookKey: string;
  readonly units: UnitProvenance;
  readonly material: {
    readonly id: string | null;
    readonly label: string;
    readonly ownership: MaterialOwnership;
    readonly assumed: boolean;
    readonly unresolved?: string;
    readonly invalid?: boolean;
    readonly densityGPerCm3: number | null;
    readonly densityKgPerM3: number | null;
    readonly densitySource?: string;
    readonly estimate: boolean;
  };
}

export const massGToKg = (massG: number): number => massG * 1e-3;
export const densityGPerCm3ToKgPerM3 = (gPerCm3: number): number => gPerCm3 * 1000;
export const inertiaGmm2ToKgM2 = (inertia: readonly (readonly number[])[]): number[][] =>
  inertia.map(row => row.map(v => v * 1e-9));

function formatFactor(factor: number): string {
  return String(Math.round(factor * 1e6) / 1e6);
}

/** Approximate or exact mm-per-unit conversion factor for declared mesh / point-cloud unit strings. */
export function sourceUnitScale(unit: string | undefined): number {
  const raw = (unit ?? '').trim();
  if (!raw) return 1;
  const knownMesh = MESH_UNITS.find(u => u.value.toLowerCase() === raw.toLowerCase() || u.label.toLowerCase() === raw.toLowerCase());
  if (knownMesh) return knownMesh.to;
  switch (raw.toLowerCase()) {
    case 'mm': case 'millimetre': case 'millimetres': case 'millimeter': case 'millimeters': return 1;
    case 'cm': case 'centimetre': case 'centimetres': case 'centimeter': case 'centimeters': return 10;
    case 'dm': case 'decimetre': case 'decimetres': return 100;
    case 'm': case 'metre': case 'metres': case 'meter': case 'meters': return 1000;
    case 'km': case 'kilometre': case 'kilometres': return 1e6;
    case 'um': case 'µm': case 'micrometre': case 'micrometres': return 1e-3;
    case 'in': case 'inch': case 'inches': return MM_PER_INCH;
    case 'ft': case 'foot': case 'feet': return MM_PER_FOOT;
    default: return 1;
  }
}

function ancestorChain(nodes: readonly ModelNode[], start: number): ModelNode[] {
  const seen = new Set<number>(), chain: ModelNode[] = [], queue = [start];
  while (queue.length > 0 && chain.length < 256) {
    const idx = queue.shift()!;
    if (seen.has(idx) || !nodes[idx]) continue;
    seen.add(idx);
    const node = nodes[idx];
    chain.push(node);
    for (const parent of parentsOf(node)) queue.push(parent);
  }
  return chain;
}

/** Resolve source vs applied length units for a body from its feature/import/mesh/point-cloud lineage. */
export function bodyUnitProvenance(doc: StudioDoc, body: BodyResult): UnitProvenance {
  const appliedUnit = doc.units;
  const appliedSystem = 'MMGS (mm, g, s)' as const;
  const startNode = body.ref?.node ?? refOf(body).node;
  const topNode = doc.nodes[startNode];
  const rootIdx = topNode ? rootOf(doc.nodes, startNode) : -1;
  const rootNode = rootIdx >= 0 ? doc.nodes[rootIdx] : topNode;
  const chain = topNode ? ancestorChain(doc.nodes, startNode) : [];

  const importNode = rootNode?.kind === 'import'
    ? rootNode
    : chain.find((n): n is Extract<ModelNode, { kind: 'import' }> => n.kind === 'import');
  if (importNode) {
    try {
      const stepUnit = stepLengthUnit(importNode.step);
      const scaleNode = chain.find((n): n is Extract<ModelNode, { kind: 'scale' }> => n.kind === 'scale');
      const factor = scaleNode && typeof scaleNode.factor === 'number' && Number.isFinite(scaleNode.factor)
        ? scaleNode.factor : stepUnit.to;
      const scaled = Math.abs(factor - 1) > 1e-9 && Boolean(scaleNode);
      const summary = !stepUnit.declared
        ? `${appliedUnit} (assumed from STEP; MMGS)`
        : scaled
          ? `${stepUnit.name} ×${formatFactor(factor)} → ${appliedUnit}`
          : stepUnit.to !== 1
            ? `${stepUnit.name} (unscaled ×${formatFactor(stepUnit.to)} in ${appliedUnit})`
            : `${stepUnit.name} → ${appliedUnit} (1:1)`;
      return {
        appliedUnit,
        appliedSystem,
        sourceUnit: stepUnit.declared ? stepUnit.name : `${stepUnit.name} (assumed)`,
        sourceDeclared: stepUnit.declared,
        conversionFactor: scaled ? factor : 1,
        scaledToApplied: scaled,
        summary,
      };
    } catch {
      return {
        appliedUnit,
        appliedSystem,
        sourceUnit: appliedUnit,
        sourceDeclared: false,
        conversionFactor: 1,
        scaledToApplied: false,
        summary: `${appliedUnit} (STEP import)`,
      };
    }
  }

  const meshNode = rootNode?.kind === 'mesh'
    ? rootNode
    : chain.find((n): n is Extract<ModelNode, { kind: 'mesh' }> => n.kind === 'mesh');
  if (meshNode) {
    const declared = meshNode.unit || appliedUnit;
    const factor = sourceUnitScale(declared);
    const scaled = Math.abs(factor - 1) > 1e-9;
    return {
      appliedUnit,
      appliedSystem,
      sourceUnit: declared,
      sourceDeclared: Boolean(meshNode.unit),
      conversionFactor: factor,
      scaledToApplied: scaled,
      summary: scaled ? `${declared} ×${formatFactor(factor)} → ${appliedUnit}` : `${declared} → ${appliedUnit}`,
    };
  }

  const cloudNode = rootNode?.kind === 'point-cloud'
    ? rootNode
    : chain.find((n): n is Extract<ModelNode, { kind: 'point-cloud' }> => n.kind === 'point-cloud');
  if (cloudNode) {
    const declared = cloudNode.unit || appliedUnit;
    const factor = sourceUnitScale(declared);
    const scaled = Math.abs(factor - 1) > 1e-9;
    return {
      appliedUnit,
      appliedSystem,
      sourceUnit: declared,
      sourceDeclared: Boolean(cloudNode.unit),
      conversionFactor: factor,
      scaledToApplied: scaled,
      summary: scaled ? `${declared} ×${formatFactor(factor)} → ${appliedUnit}` : `${declared} → ${appliedUnit}`,
    };
  }

  return {
    appliedUnit,
    appliedSystem,
    sourceUnit: appliedUnit,
    sourceDeclared: true,
    conversionFactor: 1,
    scaledToApplied: false,
    summary: `${appliedUnit} (MMGS)`,
  };
}

/** Resolve source vs applied length units for an external Reference object. */
export function referenceUnitProvenance(ref: Reference): UnitProvenance {
  const appliedUnit = 'mm' as const;
  const appliedSystem = 'MMGS (mm, g, s)' as const;
  if ('step' in ref.source) {
    try {
      const unit = stepLengthUnit(ref.source.step);
      const scaled = Math.abs(unit.to - 1) > 1e-9;
      return {
        appliedUnit,
        appliedSystem,
        sourceUnit: unit.declared ? unit.name : `${unit.name} (assumed)`,
        sourceDeclared: unit.declared,
        conversionFactor: unit.to,
        scaledToApplied: scaled,
        summary: !unit.declared
          ? 'mm (assumed)'
          : scaled
            ? `${unit.name} ×${formatFactor(unit.to)} → mm`
            : `${unit.name} → mm`,
      };
    } catch {
      return {
        appliedUnit,
        appliedSystem,
        sourceUnit: 'STEP',
        sourceDeclared: false,
        conversionFactor: 1,
        scaledToApplied: false,
        summary: 'mm (STEP)',
      };
    }
  }
  return {
    appliedUnit,
    appliedSystem,
    sourceUnit: 'mesh',
    sourceDeclared: false,
    conversionFactor: 1,
    scaledToApplied: false,
    summary: 'mesh → mm',
  };
}

/** Resolve body key, feature/look identity, source/applied units, and material/density provenance. */
export function bodyIdentityProvenance(
  doc: StudioDoc,
  body: BodyResult,
  defaultMaterialId: string,
): BodyIdentityProvenance {
  const mat = bodyMaterialOf(doc, body);
  const authored = lookOf(doc, body).material;
  const hasBrief = Boolean(briefMaterial(doc));
  const ownership: MaterialOwnership = mat.invalid
    ? 'invalid'
    : mat.unresolved !== undefined
      ? 'unresolved'
      : authored && authored !== ''
        ? 'body'
        : hasBrief
          ? 'brief'
          : 'default';

  const resolvedActive: MaterialData = (ownership === 'default'
    ? (materialData(defaultMaterialId) ?? MATERIALS_DATA.materials[0])
    : (materialData(mat.material.id) ?? MATERIALS_DATA.materials[0]));
  const unresolvedOrInvalid = mat.unresolved !== undefined || mat.invalid;
  const densityGPerCm3 = unresolvedOrInvalid ? null : resolvedActive.density;

  return {
    bodyKey: body.key,
    featureRef: body.ref ? `n${body.ref.node}.${body.ref.side}` : body.key,
    lookKey: lookKey(doc.nodes, body),
    units: bodyUnitProvenance(doc, body),
    material: {
      id: mat.unresolved ?? (mat.invalid ? null : resolvedActive.id),
      label: mat.unresolved ? `Unresolved (${mat.unresolved})` : mat.invalid ? 'Invalid material' : resolvedActive.label,
      ownership,
      assumed: mat.assumed && ownership !== 'default' ? true : (ownership === 'default' || ownership === 'brief') && resolvedActive.estimate,
      ...(mat.unresolved !== undefined ? { unresolved: mat.unresolved } : {}),
      ...(mat.invalid ? { invalid: true } : {}),
      densityGPerCm3,
      densityKgPerM3: densityGPerCm3 === null ? null : densityGPerCm3ToKgPerM3(densityGPerCm3),
      densitySource: unresolvedOrInvalid ? undefined : resolvedActive.sources?.density,
      estimate: unresolvedOrInvalid ? false : resolvedActive.estimate,
    },
  };
}
