// Homogeneous Cylindrical Hole Pattern Matching & Automatic Concentric + Coincident Mate Generator (#4416 / ASM-13).
//
// Given a seed cylindrical hole (or a placed fastener/component already mated to a seed hole),
// scans target part(s) for all homogeneous inner cylindrical holes matching radius, axial depth,
// and coplanar seating plane, then places replicated occurrences and generates exact concentric +
// coincident (or offset distance) mates.

import type { StudioDoc } from '../doc/types';
import { clean, rotationMatrix } from '../engine/placement';
import { refusal } from '../engine/refusal';
import { addMate, addPart, partCopy, type SolveProblem } from './edit';
import { tablesFor } from './faces';
import { BASE, type FaceTable, type Mate, type MateFace, type Vec3 } from './mates';

export interface MatchedCylindricalHole {
  readonly partId: string;
  readonly holeFaceKey: string;
  readonly seatingFaceKey: string;
  readonly radiusMM: number;
  readonly depthMM: number;
  readonly axisLocal: Vec3;
  readonly entryPointLocal: Vec3;
  readonly seatingNormalLocal: Vec3;
  readonly entryPointWorld: Vec3;
  readonly seatingNormalWorld: Vec3;
}

export interface MatchHomogeneousHolesOptions {
  /** Target part ID (`'base'` or an occurrence ID) containing the seed hole. */
  readonly targetPartId: string;
  /** Persistent face key of the seed inner cylindrical hole on `targetPartId`. */
  readonly seedHoleFaceKey: string;
  /** Optional explicit seating plane face key on `targetPartId` (auto-detected if omitted). */
  readonly seedSeatingFaceKey?: string;
  /** Optional additional part IDs to scan for coplanar homogeneous holes (defaults to `[targetPartId]`). */
  readonly scanPartIds?: readonly string[];
  /** Radius tolerance in mm (default: 1e-3). */
  readonly radiusTolMM?: number;
  /** Axial hole depth tolerance in mm (default: 0.05). */
  readonly depthTolMM?: number;
  /** Require matching axial hole depth (default: true). */
  readonly matchDepth?: boolean;
  /** Coplanarity plane offset tolerance in mm (default: 1e-2). */
  readonly planeTolMM?: number;
  /** Normal alignment tolerance in degrees (default: 1.0). */
  readonly angleTolDeg?: number;
  /** Include the seed hole itself in `matchedHoles` (default: false). */
  readonly includeSeedHole?: boolean;
  /** Skip holes already referenced by an existing concentric mate in `doc` (default: true). */
  readonly skipOccupiedHoles?: boolean;
}

export interface MatchHomogeneousHolesResult {
  readonly seedHole: MatchedCylindricalHole;
  readonly matchedHoles: readonly MatchedCylindricalHole[];
}

export interface ReplicateOnHolePatternOptions extends MatchHomogeneousHolesOptions {
  /**
   * Either an existing placed component ID (`seedComponentPartId`, e.g. `'p2'`) or an explicit
   * `componentDoc` to instantiate at each matched hole.
   */
  readonly seedComponentPartId?: string;
  readonly componentDoc?: StudioDoc;
  readonly componentNamePrefix?: string;
  /** Cylindrical shaft/head face key on the replicated component (inferred from `seedComponentPartId` mates if omitted). */
  readonly componentCylinderFaceKey?: string;
  /** Planar seating face key on the replicated component (inferred from `seedComponentPartId` mates if omitted). */
  readonly componentSeatingFaceKey?: string;
  readonly concentricFlip?: boolean;
  readonly coincidentFlip?: boolean;
  /** Optional axial seating offset in mm (0 => `coincident` mate; non-zero => `distance` mate). */
  readonly seatingOffsetMM?: number;
}

export interface ReplicateOnHolePatternResult {
  readonly doc: StudioDoc;
  readonly seedHole: MatchedCylindricalHole;
  readonly matchedHoles: readonly MatchedCylindricalHole[];
  readonly createdPartIds: readonly string[];
  readonly createdMateIds: readonly string[];
  readonly problems: readonly SolveProblem[];
}

const dot3 = (a: readonly number[], b: readonly number[]): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const dist3 = (a: readonly number[], b: readonly number[]): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function partWorldTransform(doc: StudioDoc, partId: string): { pos: Vec3; R: readonly number[] } {
  if (partId === BASE) {
    return { pos: [0, 0, 0], R: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  }
  const inst = doc.instances?.find(i => i.id === partId);
  if (!inst) throw refusal('NO_PART', `Unknown target part "${partId}".`);
  return {
    pos: [inst.position[0], inst.position[1], inst.position[2]],
    R: rotationMatrix(inst.rotation),
  };
}

function toWorldPoint(tf: { pos: Vec3; R: readonly number[] }, pt: readonly number[]): Vec3 {
  const { pos, R } = tf;
  return [
    clean(pos[0] + R[0] * pt[0] + R[1] * pt[1] + R[2] * pt[2]),
    clean(pos[1] + R[3] * pt[0] + R[4] * pt[1] + R[5] * pt[2]),
    clean(pos[2] + R[6] * pt[0] + R[7] * pt[1] + R[8] * pt[2]),
  ];
}

function toWorldDir(tf: { pos: Vec3; R: readonly number[] }, dir: readonly number[]): Vec3 {
  const { R } = tf;
  const x = clean(R[0] * dir[0] + R[1] * dir[1] + R[2] * dir[2], 1e-12);
  const y = clean(R[3] * dir[0] + R[4] * dir[1] + R[5] * dir[2], 1e-12);
  const z = clean(R[6] * dir[0] + R[7] * dir[1] + R[8] * dir[2], 1e-12);
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

function isDuplicateAliasKey(key: string, table: FaceTable): boolean {
  // When `promoteAssemblyCutFaceTable` adds `assembly-cut:<cutId>.side`, avoid double-counting raw `n<idx>.side`
  // pointing at the exact same cylinder object reference.
  if (key.startsWith('assembly-cut:')) return false;
  const face = table[key];
  for (const [otherKey, otherFace] of Object.entries(table)) {
    if (otherKey.startsWith('assembly-cut:') && otherFace === face) return true;
  }
  return false;
}

function findEntrySeatingPlane(
  table: FaceTable,
  cyl: Extract<MateFace, { kind: 'cylinder' }>,
  explicitSeatingKey: string | undefined,
  cosTol: number,
  planeTolMM: number,
): { seatingKey: string; plane: Extract<MateFace, { kind: 'plane' }>; entryLocal: Vec3 } | null {
  const spanLo = cyl.span ? cyl.span[0] : 0;
  const spanHi = cyl.span ? cyl.span[1] : 0;
  const endLo: Vec3 = [
    cyl.point[0] + cyl.axis[0] * spanLo,
    cyl.point[1] + cyl.axis[1] * spanLo,
    cyl.point[2] + cyl.axis[2] * spanLo,
  ];
  const endHi: Vec3 = [
    cyl.point[0] + cyl.axis[0] * spanHi,
    cyl.point[1] + cyl.axis[1] * spanHi,
    cyl.point[2] + cyl.axis[2] * spanHi,
  ];

  if (explicitSeatingKey) {
    const f = table[explicitSeatingKey];
    if (!f || f.kind !== 'plane') return null;
    if (Math.abs(dot3(f.normal, cyl.axis)) < cosTol) return null;
    const dLo = Math.abs(dot3([endLo[0] - f.point[0], endLo[1] - f.point[1], endLo[2] - f.point[2]], f.normal));
    const dHi = Math.abs(dot3([endHi[0] - f.point[0], endHi[1] - f.point[1], endHi[2] - f.point[2]], f.normal));
    const entryLocal = dLo <= dHi ? endLo : endHi;
    return { seatingKey: explicitSeatingKey, plane: f, entryLocal };
  }

  // Prefer external entry planes whose outward normal points away from the hole interior
  let best: {
    seatingKey: string;
    plane: Extract<MateFace, { kind: 'plane' }>;
    entryLocal: Vec3;
    score: number;
  } | null = null;

  for (const [k, f] of Object.entries(table)) {
    if (k.startsWith('origin:') || k.startsWith('datum:') || f.kind !== 'plane') continue;
    if (Math.abs(dot3(f.normal, cyl.axis)) < cosTol) continue;
    const dLo = Math.abs(dot3([endLo[0] - f.point[0], endLo[1] - f.point[1], endLo[2] - f.point[2]], f.normal));
    const dHi = Math.abs(dot3([endHi[0] - f.point[0], endHi[1] - f.point[1], endHi[2] - f.point[2]], f.normal));
    const minOff = Math.min(dLo, dHi);
    if (minOff > planeTolMM) continue;
    const atHi = dHi <= dLo;
    const entryLocal = atHi ? endHi : endLo;
    const intoHoleDir: Vec3 = atHi
      ? [-cyl.axis[0], -cyl.axis[1], -cyl.axis[2]]
      : [cyl.axis[0], cyl.axis[1], cyl.axis[2]];
    // Outward seating cap face has normal opposite `intoHoleDir` (dot < 0)
    const outwardBonus = dot3(f.normal, intoHoleDir) < 0 ? 0 : 10;
    const score = outwardBonus + minOff;
    if (!best || score < best.score) {
      best = { seatingKey: k, plane: f, entryLocal, score };
    }
  }

  return best ? { seatingKey: best.seatingKey, plane: best.plane, entryLocal: best.entryLocal } : null;
}

function buildHoleDescriptor(
  doc: StudioDoc,
  partId: string,
  table: FaceTable,
  holeKey: string,
  cyl: Extract<MateFace, { kind: 'cylinder' }>,
  seatingKey: string,
  seatingPlane: Extract<MateFace, { kind: 'plane' }>,
  entryLocal: Vec3,
): MatchedCylindricalHole {
  const tf = partWorldTransform(doc, partId);
  const depthMM = cyl.span ? clean(Math.abs(cyl.span[1] - cyl.span[0])) : 0;
  return {
    partId,
    holeFaceKey: holeKey,
    seatingFaceKey: seatingKey,
    radiusMM: clean(cyl.radius),
    depthMM,
    axisLocal: [cyl.axis[0], cyl.axis[1], cyl.axis[2]],
    entryPointLocal: entryLocal,
    seatingNormalLocal: [seatingPlane.normal[0], seatingPlane.normal[1], seatingPlane.normal[2]],
    entryPointWorld: toWorldPoint(tf, entryLocal),
    seatingNormalWorld: toWorldDir(tf, seatingPlane.normal),
  };
}

/**
 * Matches all homogeneous inner cylindrical holes sharing the seed hole's radius, axial depth,
 * and coplanar seating plane across `targetPartId` (and optional `scanPartIds`).
 */
export function matchHomogeneousCylindricalHoles(
  doc: StudioDoc,
  options: MatchHomogeneousHolesOptions,
): MatchHomogeneousHolesResult {
  const radiusTol = options.radiusTolMM ?? 1e-3;
  const depthTol = options.depthTolMM ?? 0.05;
  const matchDepth = options.matchDepth ?? true;
  const planeTol = options.planeTolMM ?? 1e-2;
  const cosTol = Math.cos(((options.angleTolDeg ?? 1.0) * Math.PI) / 180);

  const lookup = tablesFor(doc);
  const seedTable = lookup(options.targetPartId);
  if (!seedTable) {
    throw refusal('NO_PART', `Target part "${options.targetPartId}" has no evaluable face table.`);
  }
  const seedFace = seedTable[options.seedHoleFaceKey];
  if (!seedFace || seedFace.kind !== 'cylinder' || seedFace.outer) {
    throw refusal(
      'MATE_FACE_UNKNOWN',
      `Seed face "${options.seedHoleFaceKey}" on "${options.targetPartId}" must be an inner cylindrical hole face.`,
    );
  }

  const seedSeat = findEntrySeatingPlane(
    seedTable,
    seedFace,
    options.seedSeatingFaceKey,
    cosTol,
    Math.max(planeTol, 0.25),
  );
  if (!seedSeat) {
    throw refusal(
      'MATE_FACES',
      `Could not find a planar entry seating face perpendicular to seed hole "${options.seedHoleFaceKey}" on "${options.targetPartId}".`,
    );
  }

  const seedHole = buildHoleDescriptor(
    doc,
    options.targetPartId,
    seedTable,
    options.seedHoleFaceKey,
    seedFace,
    seedSeat.seatingKey,
    seedSeat.plane,
    seedSeat.entryLocal,
  );

  const occupied = new Set<string>();
  if (options.skipOccupiedHoles ?? true) {
    for (const m of doc.mates ?? []) {
      if (m.kind === 'concentric') {
        occupied.add(`${m.a.part}::${m.a.face}`);
        occupied.add(`${m.b.part}::${m.b.face}`);
      }
    }
  }

  const scanIds = options.scanPartIds?.length ? options.scanPartIds : [options.targetPartId];
  const matched: MatchedCylindricalHole[] = [];

  for (const pid of scanIds) {
    const tbl = lookup(pid);
    if (!tbl) continue;
    const tf = partWorldTransform(doc, pid);

    for (const [fkey, face] of Object.entries(tbl)) {
      if (face.kind !== 'cylinder' || face.outer) continue;
      if (isDuplicateAliasKey(fkey, tbl)) continue;

      const isSeed =
        pid === options.targetPartId
        && (fkey === options.seedHoleFaceKey || face === seedFace);
      if (isSeed && !options.includeSeedHole) continue;
      if (!isSeed && occupied.has(`${pid}::${fkey}`)) continue;

      if (Math.abs(face.radius - seedHole.radiusMM) > radiusTol) continue;
      const candDepth = face.span ? clean(Math.abs(face.span[1] - face.span[0])) : 0;
      if (matchDepth && Math.abs(candDepth - seedHole.depthMM) > depthTol) continue;

      // Check coplanar seating face on `pid`
      let matchingSeatKey: string | null = null;
      let matchingSeatPlane: Extract<MateFace, { kind: 'plane' }> | null = null;
      let matchingEntryLocal: Vec3 | null = null;

      const spanLo = face.span ? face.span[0] : 0;
      const spanHi = face.span ? face.span[1] : 0;
      const endLo: Vec3 = [
        face.point[0] + face.axis[0] * spanLo,
        face.point[1] + face.axis[1] * spanLo,
        face.point[2] + face.axis[2] * spanLo,
      ];
      const endHi: Vec3 = [
        face.point[0] + face.axis[0] * spanHi,
        face.point[1] + face.axis[1] * spanHi,
        face.point[2] + face.axis[2] * spanHi,
      ];

      for (const [pk, pf] of Object.entries(tbl)) {
        if (pk.startsWith('origin:') || pk.startsWith('datum:') || pf.kind !== 'plane') continue;
        if (Math.abs(dot3(pf.normal, face.axis)) < cosTol) continue;
        const pNormalW = toWorldDir(tf, pf.normal);
        if (dot3(pNormalW, seedHole.seatingNormalWorld) < cosTol) continue;
        const pPointW = toWorldPoint(tf, pf.point);
        const coplanarOff = Math.abs(
          dot3(
            [
              pPointW[0] - seedHole.entryPointWorld[0],
              pPointW[1] - seedHole.entryPointWorld[1],
              pPointW[2] - seedHole.entryPointWorld[2],
            ],
            seedHole.seatingNormalWorld,
          ),
        );
        if (coplanarOff > planeTol) continue;

        // Verify one of the cylinder's axial caps lies on this coplanar seating plane
        const dLo = Math.abs(dot3([endLo[0] - pf.point[0], endLo[1] - pf.point[1], endLo[2] - pf.point[2]], pf.normal));
        const dHi = Math.abs(dot3([endHi[0] - pf.point[0], endHi[1] - pf.point[1], endHi[2] - pf.point[2]], pf.normal));
        if (Math.min(dLo, dHi) <= Math.max(planeTol, 0.25)) {
          matchingSeatKey = pk;
          matchingSeatPlane = pf;
          matchingEntryLocal = dLo <= dHi ? endLo : endHi;
          break;
        }
      }

      if (!matchingSeatKey || !matchingSeatPlane || !matchingEntryLocal) continue;

      const holeDesc = buildHoleDescriptor(
        doc,
        pid,
        tbl,
        fkey,
        face,
        matchingSeatKey,
        matchingSeatPlane,
        matchingEntryLocal,
      );
      // Guard against duplicate hole centers
      if (matched.some(h => h.partId === pid && dist3(h.entryPointWorld, holeDesc.entryPointWorld) <= radiusTol)) {
        continue;
      }
      matched.push(holeDesc);
    }
  }

  matched.sort(
    (a, b) =>
      a.partId.localeCompare(b.partId)
      || a.entryPointWorld[0] - b.entryPointWorld[0]
      || a.entryPointWorld[1] - b.entryPointWorld[1]
      || a.entryPointWorld[2] - b.entryPointWorld[2],
  );

  return { seedHole, matchedHoles: matched };
}

function inferComponentMatesFromSeed(
  doc: StudioDoc,
  seedComponentPartId: string,
  targetPartId: string,
): {
  cylFace?: string;
  seatFace?: string;
  seatTargetFace?: string;
  concentricFlip?: boolean;
  coincidentFlip?: boolean;
  seatingOffsetMM?: number;
} {
  let cylFace: string | undefined;
  let seatFace: string | undefined;
  let seatTargetFace: string | undefined;
  let concentricFlip: boolean | undefined;
  let coincidentFlip: boolean | undefined;
  let seatingOffsetMM: number | undefined;

  for (const m of doc.mates ?? []) {
    const isAB = m.a.part === targetPartId && m.b.part === seedComponentPartId;
    const isBA = m.b.part === targetPartId && m.a.part === seedComponentPartId;
    if (!isAB && !isBA) continue;
    const compRef = isAB ? m.b : m.a;
    const targRef = isAB ? m.a : m.b;
    if (m.kind === 'concentric' && !cylFace) {
      cylFace = compRef.face;
      concentricFlip = m.flip;
    } else if ((m.kind === 'coincident' || m.kind === 'distance') && !seatFace) {
      seatFace = compRef.face;
      seatTargetFace = targRef.face;
      coincidentFlip = m.flip;
      if (m.kind === 'distance' && typeof m.distance === 'number') {
        seatingOffsetMM = m.distance;
      }
    }
  }
  return { cylFace, seatFace, seatTargetFace, concentricFlip, coincidentFlip, seatingOffsetMM };
}

/**
 * Replicates a fastener or component across all matched homogeneous cylindrical holes,
 * creating placed occurrences and automatic `concentric` + `coincident` (or `distance`) mates.
 */
export function replicateComponentOnHolePattern(
  doc: StudioDoc,
  options: ReplicateOnHolePatternOptions,
): ReplicateOnHolePatternResult {
  const inferred = options.seedComponentPartId
    ? inferComponentMatesFromSeed(doc, options.seedComponentPartId, options.targetPartId)
    : {};

  const seedInst = options.seedComponentPartId
    ? doc.instances?.find(i => i.id === options.seedComponentPartId)
    : undefined;
  if (options.seedComponentPartId && !seedInst) {
    throw refusal('NO_PART', `Seed component "${options.seedComponentPartId}" does not exist in assembly.`);
  }

  const compDoc =
    options.componentDoc
    ?? (options.seedComponentPartId ? partCopy(doc, options.seedComponentPartId) : undefined);
  if (!compDoc) {
    throw refusal('VALUE', 'Either "seedComponentPartId" or "componentDoc" must be provided for hole replication.');
  }

  const compCylFace = options.componentCylinderFaceKey ?? inferred.cylFace;
  const compSeatFace = options.componentSeatingFaceKey ?? inferred.seatFace;
  if (!compCylFace || !compSeatFace) {
    throw refusal(
      'MATE_FACE_UNKNOWN',
      'Component cylinder face key and planar seating face key are required (or must be inferable from seedComponentPartId mates).',
    );
  }

  const { seedHole, matchedHoles } = matchHomogeneousCylindricalHoles(doc, {
    ...options,
    seedSeatingFaceKey: options.seedSeatingFaceKey ?? inferred.seatTargetFace,
  });

  const baseName = options.componentNamePrefix ?? seedInst?.name ?? 'Fastener';
  const initRot: Vec3 = seedInst ? [...seedInst.rotation] : [0, 0, 0];
  const concFlip = options.concentricFlip ?? inferred.concentricFlip;
  const coincFlip = options.coincidentFlip ?? inferred.coincidentFlip;
  const offsetMM = options.seatingOffsetMM ?? inferred.seatingOffsetMM ?? 0;

  let curDoc = doc;
  const createdPartIds: string[] = [];
  const createdMateIds: string[] = [];
  let lastProblems: SolveProblem[] = [];

  for (let i = 0; i < matchedHoles.length; i++) {
    const hole = matchedHoles[i];
    const added = addPart(curDoc, {
      name: `${baseName} ${i + 1}`,
      doc: compDoc,
      position: [...hole.entryPointWorld],
      rotation: initRot,
    });
    curDoc = added.doc;
    createdPartIds.push(added.id);

    const conc = addMate(curDoc, {
      kind: 'concentric',
      a: { part: hole.partId, face: hole.holeFaceKey },
      b: { part: added.id, face: compCylFace },
      ...(typeof concFlip === 'boolean' ? { flip: concFlip } : {}),
    });
    curDoc = conc.doc;
    createdMateIds.push((conc.mate as Mate).id);

    const seat =
      Math.abs(offsetMM) > 1e-12
        ? addMate(curDoc, {
            kind: 'distance',
            a: { part: hole.partId, face: hole.seatingFaceKey },
            b: { part: added.id, face: compSeatFace },
            distance: offsetMM,
            ...(coincFlip ? { flip: true } : {}),
          })
        : addMate(curDoc, {
            kind: 'coincident',
            a: { part: hole.partId, face: hole.seatingFaceKey },
            b: { part: added.id, face: compSeatFace },
            ...(coincFlip ? { flip: true } : {}),
          });
    curDoc = seat.doc;
    createdMateIds.push((seat.mate as Mate).id);
    lastProblems = seat.problems;
  }

  return {
    doc: curDoc,
    seedHole,
    matchedHoles,
    createdPartIds,
    createdMateIds,
    problems: lastProblems,
  };
}
