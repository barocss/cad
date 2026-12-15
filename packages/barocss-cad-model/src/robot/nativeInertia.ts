// Native file boundary only. Public JSON and dynamics keep the default MMGS-to-SI calculation.
import { type NativeSIUnavailableReason } from '@barocss/cad';
import type { PhysicalOverride } from '../doc/physicalOverride';
import type { StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { nativeSIOfBody } from '../engine/nativeMassWire';
import { bodyMaterialIdOf as materialIdOf } from '../doc/lookKey';
import { materialOf } from '../library/materials';
import { linkInertia, type Frame, type LinkInertia, type Mat3 } from './inertia';

export interface NativeInertiaBasis {
  link: string; body: string;
  mode: 'raw-native-si' | 'mmgs-roundtrip' | 'physical-override';
  reason?: NativeSIUnavailableReason;
}

/** Reuse tracked raw moments where available; preserve general derived/clone export support with an explicit note. */
export function nativeLinkInertia(
  link: string,
  part: string,
  doc: StudioDoc | null,
  bodies: readonly BodyResult[],
  frame: Frame,
  instancePhysicalOverride?: PhysicalOverride,
): { inertia: LinkInertia; basis: NativeInertiaBasis[]; notes: string[] } {
  const basis: NativeInertiaBasis[] = [], notes: string[] = [];
  if (instancePhysicalOverride !== undefined) {
    basis.push({ link, body: part, mode: 'physical-override' });
    return {
      inertia: linkInertia(link, part, doc, bodies, frame, undefined, instancePhysicalOverride),
      basis,
      notes,
    };
  }
  if (!doc) return { inertia: linkInertia(link, part, null, bodies, frame), basis, notes };
  const inertia = linkInertia(link, part, doc, bodies, frame, b => {
    const raw = nativeSIOfBody(b);
    if (!raw.ok) {
      basis.push({ link, body: b.key, mode: 'mmgs-roundtrip', reason: raw.reason });
      notes.push(`${link}/${b.key}: native SI provenance unavailable (${raw.reason}); existing MMGS round-trip inertia used.`);
      return undefined;
    }
    const density = materialOf(materialIdOf(doc, b)).density, ratio = density / raw.density;
    basis.push({ link, body: b.key, mode: 'raw-native-si' });
    return raw.inertia.flat().map(x => x * ratio) as Mat3;
  });
  for (const b of inertia.bodies) {
    if (b.overridden) basis.push({ link, body: b.key, mode: 'physical-override' });
  }
  return { inertia, basis, notes };
}
