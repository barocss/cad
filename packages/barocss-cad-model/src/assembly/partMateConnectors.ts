// First-class Part-Level Mate Connectors (#2173 Part 8).
// Authored directly on a Part StudioDoc (`doc.mateConnectors`), resolved into orthonormal 3D frames
// from explicit coordinates, faces/edges/datums, or "Between Entities" midpoints, and injected into
// FaceTable as `connector:<id>` for zero-fragility assembly mating.
import type { PartMateConnector, StudioDoc } from '../doc/types';
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from '../engine/vec3';
import { refusal } from '../engine/refusal';
import { connectorOf } from './connectors';
import type { FaceTable, MateFace } from './mates';

export const MATE_CONNECTOR_PREFIX = 'connector:';

export interface ResolvedMateConnector {
  readonly id: string;
  readonly name: string;
  readonly ownerBodyKey?: string;
  readonly origin: Vec3;
  readonly xAxis: Vec3;
  readonly yAxis: Vec3;
  readonly zAxis: Vec3;
  /** Compatible MateFace injected into FaceTable under `connector:<id>`. */
  readonly mateFace: Extract<MateFace, { kind: 'plane' }>;
}

export interface MateConnectorResolutionReport {
  readonly resolved: readonly ResolvedMateConnector[];
  readonly unresolved: readonly { readonly id: string; readonly reason: string }[];
}

function across(z: Vec3): Vec3 {
  const seed: Vec3 = Math.abs(z[0]) < 1 - 1e-12 ? [1, 0, 0] : [0, 1, 0];
  return unit(sub(seed, scale(z, dot(seed, z))));
}

function orthonormalizeFrame(zRaw: Vec3, xRaw?: Vec3): { readonly x: Vec3; readonly y: Vec3; readonly z: Vec3 } {
  const lz = len(zRaw);
  if (!(lz > 1e-9)) throw refusal('CONNECTOR_INVALID', 'Mate connector Z axis must be non-zero.');
  const z = scale(zRaw, 1 / lz);
  let x: Vec3;
  if (xRaw && len(xRaw) > 1e-9) {
    const proj = sub(xRaw, scale(z, dot(xRaw, z)));
    x = len(proj) > 1e-9 ? unit(proj) : across(z);
  } else {
    x = across(z);
  }
  const y = unit(cross(z, x));
  return { x, y, z };
}

/** Add a part-level Mate Connector to a StudioDoc (validates unique ID). */
export function addPartMateConnector(doc: StudioDoc, connector: PartMateConnector): StudioDoc {
  const existing = doc.mateConnectors ?? [];
  if (!connector.id.trim()) throw refusal('CONNECTOR_INVALID', 'Mate connector id must be non-empty.');
  if (existing.some(c => c.id === connector.id)) {
    throw refusal('CONNECTOR_INVALID', `Mate connector "${connector.id}" already exists on this part.`);
  }
  return { ...doc, mateConnectors: [...existing, connector] };
}

/** Remove a part-level Mate Connector by ID. */
export function removePartMateConnector(doc: StudioDoc, id: string): StudioDoc {
  const existing = doc.mateConnectors ?? [];
  const next = existing.filter(c => c.id !== id);
  if (next.length === existing.length) return doc;
  return { ...doc, ...(next.length > 0 ? { mateConnectors: next } : { mateConnectors: undefined }) };
}

/** Update an existing part-level Mate Connector in place. */
export function updatePartMateConnector(
  doc: StudioDoc,
  id: string,
  patch: Partial<Omit<PartMateConnector, 'id'>>,
): StudioDoc {
  const existing = doc.mateConnectors ?? [];
  if (!existing.some(c => c.id === id)) {
    throw refusal('CONNECTOR_INVALID', `Mate connector "${id}" not found.`);
  }
  return {
    ...doc,
    mateConnectors: existing.map(c => (c.id === id ? { ...c, ...patch, id } : c)),
  };
}

/** Resolve a single PartMateConnector against an optional part FaceTable into an exact orthonormal 3D frame. */
export function resolvePartMateConnector(
  connector: PartMateConnector,
  faceTable?: FaceTable,
): ResolvedMateConnector {
  let origin: Vec3;
  let zAxis: Vec3;
  let xAxis: Vec3;

  const anchor = connector.anchor;
  if (anchor.kind === 'explicit') {
    if (!anchor.origin.every(Number.isFinite)) {
      throw refusal('CONNECTOR_INVALID', `Mate connector "${connector.id}" origin must be finite.`);
    }
    origin = [...anchor.origin];
    const frame = orthonormalizeFrame(anchor.zAxis ?? [0, 0, 1], anchor.xAxis);
    zAxis = frame.z;
    xAxis = frame.x;
  } else if (anchor.kind === 'entity') {
    const face = faceTable?.[anchor.ref];
    if (!face) {
      throw refusal('CONNECTOR_UNAVAILABLE', `Mate connector "${connector.id}" anchor "${anchor.ref}" not found in face table.`);
    }
    const cf = connectorOf(face, { at: anchor.point ? { point: anchor.point } : {}, name: anchor.ref });
    origin = cf.point;
    zAxis = cf.normal;
    xAxis = cf.x;
  } else {
    // Onshape-style "Between Entities" midpoint Mate Connector
    const faceA = faceTable?.[anchor.refA];
    const faceB = faceTable?.[anchor.refB];
    if (!faceA || !faceB) {
      throw refusal('CONNECTOR_UNAVAILABLE', `Mate connector "${connector.id}" between-entities anchors "${anchor.refA}" / "${anchor.refB}" not found.`);
    }
    const cfA = connectorOf(faceA, { at: anchor.pointA ? { point: anchor.pointA } : {}, name: anchor.refA });
    const cfB = connectorOf(faceB, { at: anchor.pointB ? { point: anchor.pointB } : {}, name: anchor.refB });
    origin = scale(add(cfA.point, cfB.point), 0.5);
    const spanVec = sub(cfB.point, cfA.point);
    // Use entity A's normal when faces are parallel, else align Z along A->B span
    const baseZ = Math.abs(dot(cfA.normal, cfB.normal)) > 0.999
      ? cfA.normal
      : len(spanVec) > 1e-6 ? unit(spanVec) : cfA.normal;
    const frame = orthonormalizeFrame(baseZ, cfA.x);
    zAxis = frame.z;
    xAxis = frame.x;
  }

  // Optional explicit axis realignments
  if (connector.realignZ) {
    const f = orthonormalizeFrame(connector.realignZ, connector.realignX ?? xAxis);
    zAxis = f.z;
    xAxis = f.x;
  } else if (connector.realignX) {
    const f = orthonormalizeFrame(zAxis, connector.realignX);
    zAxis = f.z;
    xAxis = f.x;
  }

  // Optional Z flip
  if (connector.flipZ) {
    zAxis = scale(zAxis, -1);
  }

  // Optional Z-axis turn (degrees)
  if (connector.turnDeg && Math.abs(connector.turnDeg) > 1e-12) {
    const rad = (connector.turnDeg * Math.PI) / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    xAxis = unit(add(scale(xAxis, c), scale(cross(zAxis, xAxis), s)));
  }

  const yAxis = unit(cross(zAxis, xAxis));

  // Optional local frame offset [dx, dy, dz]
  if (connector.offset) {
    const [dx, dy, dz] = connector.offset;
    if (![dx, dy, dz].every(Number.isFinite)) {
      throw refusal('CONNECTOR_INVALID', `Mate connector "${connector.id}" offset must be finite.`);
    }
    origin = add(origin, add(add(scale(xAxis, dx), scale(yAxis, dy)), scale(zAxis, dz)));
  }

  const mateFace: Extract<MateFace, { kind: 'plane' }> = {
    kind: 'plane',
    point: origin,
    centre: origin,
    normal: zAxis,
    x: xAxis,
  };

  return {
    id: connector.id,
    name: connector.name,
    ...(connector.ownerBodyKey ? { ownerBodyKey: connector.ownerBodyKey } : {}),
    origin,
    xAxis,
    yAxis,
    zAxis,
    mateFace,
  };
}

/** Resolve every PartMateConnector on a StudioDoc, returning both resolved frames and non-fatal diagnostics. */
export function resolvePartMateConnectors(
  doc: StudioDoc,
  faceTable?: FaceTable,
): MateConnectorResolutionReport {
  const resolved: ResolvedMateConnector[] = [];
  const unresolved: { readonly id: string; readonly reason: string }[] = [];
  for (const mc of doc.mateConnectors ?? []) {
    try {
      resolved.push(resolvePartMateConnector(mc, faceTable));
    } catch (cause) {
      unresolved.push({ id: mc.id, reason: cause instanceof Error ? cause.message : String(cause) });
    }
  }
  return { resolved, unresolved };
}

/**
 * Inject all resolved part-level Mate Connectors into a FaceTable under `connector:<id>`,
 * allowing assembly mates (`solveAssembly`) to bind directly to authored Part Mate Connectors.
 */
export function withPartMateConnectorsInFaceTable(
  doc: StudioDoc,
  baseFaceTable: FaceTable,
): FaceTable {
  const list = doc.mateConnectors;
  if (!list || list.length === 0) return baseFaceTable;
  const augmented: FaceTable = { ...baseFaceTable };
  const { resolved } = resolvePartMateConnectors(doc, baseFaceTable);
  for (const r of resolved) {
    augmented[`${MATE_CONNECTOR_PREFIX}${r.id}`] = r.mateFace;
  }
  return augmented;
}
