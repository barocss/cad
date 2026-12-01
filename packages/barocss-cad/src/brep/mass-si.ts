// First-class SI inertia and provenance for kernel mass results (replaces WeakMap side-channels).
import type { MassProperties } from './solid-mass.js';

export type NativeSITensor = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];
export type NativeSIUnavailableReason = 'untracked' | 'revolved' | 'transformed' | 'combined' | 'difference';
export type NativeSIInertiaResult =
  | { readonly ok: true; readonly inertia: NativeSITensor; /** Original density, g/cm³. */ readonly density: number }
  | { readonly ok: false; readonly code: 'NATIVE_SI_PROVENANCE_UNAVAILABLE'; readonly reason: NativeSIUnavailableReason };

type CentralMoments = readonly [number, number, number, number, number, number];

const UNAVAILABLE_BY_REASON: Record<NativeSIUnavailableReason, Extract<NativeSIInertiaResult, { readonly ok: false }>> = {
  untracked: Object.freeze({ ok: false, code: 'NATIVE_SI_PROVENANCE_UNAVAILABLE', reason: 'untracked' }),
  revolved: Object.freeze({ ok: false, code: 'NATIVE_SI_PROVENANCE_UNAVAILABLE', reason: 'revolved' }),
  transformed: Object.freeze({ ok: false, code: 'NATIVE_SI_PROVENANCE_UNAVAILABLE', reason: 'transformed' }),
  combined: Object.freeze({ ok: false, code: 'NATIVE_SI_PROVENANCE_UNAVAILABLE', reason: 'combined' }),
  difference: Object.freeze({ ok: false, code: 'NATIVE_SI_PROVENANCE_UNAVAILABLE', reason: 'difference' }),
};

/** Compute the first-class SI inertia tensor (kg·m²) before MMGS rounding. */
export function buildIntegralSIInertia(density: number, central: CentralMoments): NativeSIInertiaResult {
  const [xx, yy, zz, xy, xz, yz] = central;
  // Preserve the kg/m³ coefficient and its application order before the MMGS rounding step.
  const k = (density * 1000) * 1e-15;
  const inertia: NativeSITensor = Object.freeze([
    Object.freeze([k * (yy + zz), -k * xy, -k * xz] as const),
    Object.freeze([-k * xy, k * (xx + zz), -k * yz] as const),
    Object.freeze([-k * xz, -k * yz, k * (xx + yy)] as const),
  ] as const);
  return Object.freeze({ ok: true, inertia, density });
}

/** Explicit unavailable SI provenance for derived mass results that lack an SI-order proof. */
export function unsupportedSIInertia(reason: Exclude<NativeSIUnavailableReason, 'untracked'>): NativeSIInertiaResult {
  return UNAVAILABLE_BY_REASON[reason];
}

/** Read the first-class SI inertia and provenance from a MassProperties object. */
export function readNativeSIInertia(props: MassProperties): NativeSIInertiaResult {
  return props.siInertia ?? UNAVAILABLE_BY_REASON.untracked;
}
