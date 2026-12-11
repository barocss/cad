import { refusal } from './refusal';

/** Every native body with faces can be exported to STEP (closed solids as MANIFOLD_SOLID_BREP and exact sheets as SHELL_BASED_SURFACE_MODEL / OPEN_SHELL); empty outputs remain blocked. */
export function requireStepGeometry(brep: { readonly bodies: readonly { readonly kind: string }[]; readonly faces: readonly { readonly surface: { readonly kind: string } }[] }, label: string, scale = false): void {
  if (!brep.bodies.length || !brep.faces.length)
    throw refusal('NO_BODY', `${label} has no native body or faces for STEP. The whole STEP export was stopped; no output was silently omitted. ${scale ? 'Open History → Scale and increase Factor, then evaluate and export again.' : 'Repair or remove this empty output, then evaluate and export again.'}`);
}
