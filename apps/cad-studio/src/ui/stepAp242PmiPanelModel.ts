import {
  exportStep,
  inspectStepNamedCoordinateSystems,
  verifyAp242FlatnessPmi,
  type Ap242FlatnessVerificationResult,
  type Brep,
  type StepNamedCoordinateSystemReport,
} from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export interface ActivePmiFaceOption {
  readonly faceId: string;
  readonly label: string;
}

export interface StepAp242PmiInput {
  readonly targetFaceId: string;
  readonly toleranceMM: number;
  readonly datumName: string;
  readonly includeNamedUcs: boolean;
}

export interface StepAp242PmiEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly schema: string | null;
  readonly isAp242: boolean;
  readonly verified: boolean;
  readonly boundFaceCount: number;
  readonly ucsCount: number;
  readonly stepBytes: number;
  readonly stepText: string;
  readonly verification: Ap242FlatnessVerificationResult | null;
  readonly ucsReport: StepNamedCoordinateSystemReport | null;
}

export const FLATNESS_TOLERANCE_PRESETS: readonly {
  readonly value: number;
  readonly label: string;
}[] = [
  { value: 0.01, label: '0.01 mm (Precision Ground)' },
  { value: 0.025, label: '0.025 mm (CNC Datum A)' },
  { value: 0.05, label: '0.05 mm (Standard Milled)' },
  { value: 0.1, label: '0.10 mm (General Housing)' },
];

const DEFAULT_UCS_ORIGIN: readonly [number, number, number] = [0, 0, 0];
const DEFAULT_UCS_Z: readonly [number, number, number] = [0, 0, 1];
const DEFAULT_UCS_X: readonly [number, number, number] = [1, 0, 0];

function extractActiveBreps(doc: StudioDoc): readonly Brep[] {
  try {
    const snap = snapshotOf(doc);
    return Object.values(snap.outputs)
      .map((o) => o.brep)
      .filter((b): b is Brep => b !== undefined && b.faces.length > 0);
  } catch {
    return [];
  }
}

export function listActivePmiFaces(doc: StudioDoc): readonly ActivePmiFaceOption[] {
  const breps = extractActiveBreps(doc);
  const first = breps[0];
  if (!first) return [];

  const seen = new Set<string>();
  const out: ActivePmiFaceOption[] = [];
  for (const f of first.faces) {
    const id = f.name ?? f.id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const short = id.split('.').slice(1).join('.') || id;
    out.push({
      faceId: id,
      label: short.replace(/#\d+$/g, '') || id,
    });
    if (out.length >= 24) break;
  }
  return out;
}

export function runActiveDocAp242PmiAudit(
  doc: StudioDoc,
  input: StepAp242PmiInput,
): StepAp242PmiEvalResult {
  const breps = extractActiveBreps(doc);
  if (breps.length === 0) {
    return {
      valid: false,
      error: 'No evaluated B-Rep solid in active document.',
      schema: null,
      isAp242: false,
      verified: false,
      boundFaceCount: 0,
      ucsCount: 0,
      stepBytes: 0,
      stepText: '',
      verification: null,
      ucsReport: null,
    };
  }

  const first = breps[0];
  const targetFace =
    first.faces.find((f) => (f.name ?? f.id) === input.targetFaceId) ?? first.faces[0];
  const targetFaceId = targetFace.name ?? targetFace.id;
  const tol = Math.max(0.001, Number.isFinite(input.toleranceMM) ? input.toleranceMM : 0.025);
  const datumName = input.datumName.trim() || 'Datum A Flatness';

  try {
    const stepText = exportStep(breps, {
      name: 'barocss_ap242_pmi',
      flatnessPmi: [
        {
          name: datumName,
          description: `ISO 10303-242 Flatness ${tol} mm`,
          toleranceMM: tol,
          targetFaceId,
          brepIndex: 0,
        },
      ],
      ...(input.includeNamedUcs
        ? {
            namedCoordinateSystems: [
              {
                id: 'datum_a_ucs',
                name: 'DATUM_A_UCS',
                origin: [...DEFAULT_UCS_ORIGIN],
                zAxis: [...DEFAULT_UCS_Z],
                xAxis: [...DEFAULT_UCS_X],
              },
            ],
          }
        : {}),
    });

    const verification = verifyAp242FlatnessPmi(stepText, [
      {
        targetFaceName: targetFaceId,
        toleranceMM: tol,
        name: datumName,
      },
    ]);
    const ucsReport = inspectStepNamedCoordinateSystems(stepText);
    const stepBytes = new TextEncoder().encode(stepText).byteLength;

    return {
      valid: true,
      error: null,
      schema: verification.report.schema,
      isAp242: verification.report.isAp242,
      verified: verification.verified,
      boundFaceCount: verification.report.flatness[0]?.targetStepFaceEntityIds.length ?? 0,
      ucsCount: ucsReport.coordinateSystems.length,
      stepBytes,
      stepText,
      verification,
      ucsReport,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      schema: null,
      isAp242: false,
      verified: false,
      boundFaceCount: 0,
      ucsCount: 0,
      stepBytes: 0,
      stepText: '',
      verification: null,
      ucsReport: null,
    };
  }
}
