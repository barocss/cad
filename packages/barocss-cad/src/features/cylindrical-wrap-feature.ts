import { KernelError } from '../core/barocss-error.js';
import { unsupportedSIInertia } from '../brep/mass-si.js';
import type { MassProperties } from '../brep/solid-mass.js';
import type { CadPartErrorCode, Part } from '../part/part-model.js';
import { computeCylindricalWrapFormalMassProperties, type FormalPadBudgets, type FormalPadRectangle } from './cylindrical-wrap-formal-mass.js';
import { buildGeneralCylindricalWrap, isCanonicalPositiveYUprightTarget, isOriginFactorTwoCandidate, snapshotWrapRectangle } from './cylindrical-wrap-general.js';

/** A bounded reference feature. The stored surfaces approximate this closed reference. */
export interface CylindricalWrapReport {
  readonly authority: 'closed-original-radial-reference';
  readonly coordinates: 'original-native-uv-first-positive-y-quarter' | 'target-face-native-uv';
  readonly sourceFace: string;
  readonly rectangle: FormalPadRectangle;
  readonly height: number;
  readonly factor: number;
  readonly tolerance: number;
  readonly closedReferenceCertified: true;
  readonly nativeFaceAssociationCertified: true;
  readonly literalStoredBrepClosureCertified: false;
  readonly literalStoredBrepMass: false;
  readonly nativeSIAccuracy: false;
  readonly massRequiresLiveProvider: true;
}
type Fail = (code: CadPartErrorCode, detail: string) => never;
const BUDGETS: FormalPadBudgets = Object.freeze({ volume: 1e-8, mass: 1e-10,
  centroid: Object.freeze([1e-10, 1e-10, 1e-10] as const),
  inertia: Object.freeze([1e-7, 1e-7, 1e-7, 1e-7, 1e-7, 1e-7] as const) });
function refused(error: unknown, fail: Fail): never {
  if (!(error instanceof KernelError)) throw error;
  const code = error.code === 'INPUT' ? 'INPUT' : error.code === 'SUPPORT' || error.code === 'BUDGET' ? 'CAPABILITY' : 'GEOMETRY';
  return fail(code, `cylindrical wrap: ${error.message}`);
}
/** The reference union has MMGS error audits, but no native SI-order accuracy proof. */
function publicReferenceMass(properties: MassProperties): MassProperties {
  return Object.freeze({ ...properties, siInertia: unsupportedSIInertia('combined') });
}
/** Only this fresh evaluation owns a provider. A serialized report supplies no mass authority. */
export function cylindricalWrapFeature(source: Part, face: string, rectangle: FormalPadRectangle, height: number, id: string, fail: Fail): Part {
  const rect = snapshotWrapRectangle(rectangle, fail);
  if (rect.u[1] >= 0.5 || !isOriginFactorTwoCandidate(source, height) || !isCanonicalPositiveYUprightTarget(source, face)) {
    return buildGeneralCylindricalWrap(source, face, rect, height, id, fail);
  }
  const built = buildGeneralCylindricalWrap(source, face, rect, height, id, fail);
  const carrier = built.formalCarrier;
  if (!carrier) return built;
  const ownedRect = built.cylindricalWrap.rectangle;
  let initialProps: MassProperties;
  try { initialProps = computeCylindricalWrapFormalMassProperties(carrier, ownedRect, 1, BUDGETS); }
  catch (error) { return refused(error, fail); }
  const initialMass = publicReferenceMass(initialProps);
  const mass = (density: number): MassProperties => {
    if (density === 1) return initialMass;
    try { return publicReferenceMass(computeCylindricalWrapFormalMassProperties(carrier, ownedRect, density, BUDGETS)); }
    catch (error) { return refused(error, fail); }
  };
  return { solid: built.solid, brep: built.brep, mass, cylindricalWrap: built.cylindricalWrap };
}
