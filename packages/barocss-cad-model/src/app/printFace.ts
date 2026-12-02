import type { PrintFaceRef, StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import type { DisplayFace } from '../engine/mesh';
import type { Vec3 } from '../engine/vec3';
import { normalizePrintVector, printFaceDirection } from '../engine/printBed';
import { lookOf, withLook } from './bodyLook';
import { lookKey } from './lookKey';

export type { PrintFaceRef };

/** True when a display face is planar with a finite non-zero outward normal suitable for `Print Face`. */
export function isPlanarPrintFaceCandidate(
  face: Pick<DisplayFace, 'kind' | 'normal' | 'exact'> | null | undefined,
): boolean {
  if (!face || face.kind !== 'plane') return false;
  const raw = face.exact?.kind === 'plane' ? face.exact.n : face.normal;
  return normalizePrintVector(raw) !== null;
}

/** Return the stored `PrintFaceRef` metadata for a body, if any. */
export function bodyPrintFace(doc: StudioDoc, body: BodyResult): PrintFaceRef | undefined {
  return lookOf(doc, body).printFace;
}

/** Resolve the print build direction for a specific body: its own `printFace` direction first, else `doc.print.direction`. */
export function bodyPrintDirection(doc: StudioDoc, body: BodyResult): Vec3 | undefined {
  const pf = lookOf(doc, body).printFace;
  if (pf) return printFaceDirection(pf.normal);
  return doc.print?.direction;
}

/**
 * Record a body's planar face (`BodyLook.printFace`) and update `doc.print.direction` so the face sits
 * flat onto the `Z=0` print bed without mutating parametric modeling history (`doc.nodes`).
 */
export function setBodyPrintFace(
  doc: StudioDoc,
  body: BodyResult,
  face: Pick<DisplayFace, 'name' | 'kind' | 'normal' | 'exact'>,
): { doc: StudioDoc; direction: Vec3; printFace: PrintFaceRef } | { error: string } {
  if (face.kind !== 'plane') {
    return { error: 'Only planar faces can define the Print Face orientation.' };
  }
  const rawNormal = face.exact?.kind === 'plane' ? face.exact.n : face.normal;
  const unitNormal = normalizePrintVector(rawNormal);
  if (!unitNormal) {
    return { error: 'Selected planar face has a degenerate normal.' };
  }
  const printFace: PrintFaceRef = { face: face.name, normal: unitNormal };
  const direction = printFaceDirection(unitNormal);
  const withBodyLook = withLook(doc, body, { printFace });
  return {
    doc: { ...withBodyLook, print: { direction } },
    direction,
    printFace,
  };
}

/**
 * Clear `printFace` metadata from a specific body (or all bodies when `body` is omitted) and clear/re-sync
 * `doc.print` without mutating `doc.nodes`.
 */
export function resetPrintFace(doc: StudioDoc, body?: BodyResult): StudioDoc {
  if (body) {
    const key = lookKey(doc.nodes, body);
    const updated = withLook(doc, body, { printFace: undefined });
    const remaining = updated.bodies
      ? Object.entries(updated.bodies).find(([k, look]) => k !== key && look.printFace)
      : undefined;
    if (remaining?.[1].printFace) {
      return { ...updated, print: { direction: printFaceDirection(remaining[1].printFace.normal) } };
    }
    const { print: _removed, ...rest } = updated;
    void _removed;
    return rest;
  }
  const nextBodies: NonNullable<StudioDoc['bodies']> = {};
  if (doc.bodies) {
    for (const [k, look] of Object.entries(doc.bodies)) {
      const { printFace: _pf, ...cleaned } = look;
      void _pf;
      if (Object.keys(cleaned).length > 0) nextBodies[k] = cleaned;
    }
  }
  const { print: _removedPrint, bodies: _removedBodies, ...rest } = doc;
  void _removedPrint; void _removedBodies;
  return Object.keys(nextBodies).length > 0 ? { ...rest, bodies: nextBodies } : rest;
}
