import type { PrintFaceRef } from '../doc/nodeTypes';
import type { DisplayFace, DisplayMesh } from '../engine/mesh';
import { normalizePrintVector, printFaceDirection } from '../engine/printBed';

export type PrintFacePlacementCode = 'PRINT_FACE_OBSTRUCTED' | 'PRINT_FACE_CONFLICT' | 'PRINT_FACE_INVALID';
export type PrintFacePlacementStatus = 'none' | 'seated' | 'obstructed' | 'conflict' | 'invalid';
export type PrintFacePlacementScope = 'group' | 'independent';

export type PrintDirectionVec = readonly [number, number, number];

export interface PrintFaceGroupBodyInput {
  readonly partIndex?: number;
  readonly partName?: string;
  readonly bodyKey: string;
  readonly bodyName: string;
  readonly mesh: Pick<DisplayMesh, 'positions' | 'indices' | 'faceOfVertex' | 'faces'>;
  readonly positionBuffers?: readonly ArrayLike<number>[];
  readonly printFace?: PrintFaceRef;
}

export interface PrintFaceObstruction {
  readonly bodyKey: string;
  readonly bodyName: string;
  readonly partName?: string;
  readonly selfObstruction: boolean;
  readonly protrusionMm: number;
}

export interface PrintFaceEntryPlacement {
  readonly partIndex: number;
  readonly partName?: string;
  readonly bodyKey: string;
  readonly bodyName: string;
  readonly face: string;
  readonly normal: PrintDirectionVec;
  readonly direction: PrintDirectionVec;
  readonly faceBedZ: number;
  readonly seated: boolean;
  readonly obstructions: readonly PrintFaceObstruction[];
}

export interface PrintFaceGroupAssessment {
  readonly status: PrintFacePlacementStatus;
  readonly seated: boolean;
  readonly code?: PrintFacePlacementCode;
  readonly direction?: PrintDirectionVec;
  readonly faces: readonly PrintFaceEntryPlacement[];
  readonly obstructions: readonly PrintFaceObstruction[];
  readonly clearanceGapMm: number;
  readonly message?: string;
}

export interface AssessPrintFaceGroupOptions {
  readonly scope?: PrintFacePlacementScope;
}

interface ResolvedPickedFace {
  readonly input: PrintFaceGroupBodyInput;
  readonly partIndex: number;
  readonly face: DisplayFace;
  readonly normal: PrintDirectionVec;
  readonly direction: PrintDirectionVec;
  readonly faceRotZ: number;
  readonly planarityErrorMm: number;
}

function dot3(a: PrintDirectionVec, b: PrintDirectionVec): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function samePrintDirection(
  a: PrintDirectionVec | undefined,
  b: PrintDirectionVec | undefined,
  eps = 1e-5,
): boolean {
  if (!a || !b) return false;
  return (
    Math.abs(a[0] - b[0]) <= eps
    && Math.abs(a[1] - b[1]) <= eps
    && Math.abs(a[2] - b[2]) <= eps
  );
}

export function formatPrintMm(value: number): string {
  const abs = Math.abs(value);
  if (abs < 1e-4) return '0';
  if (abs < 1e-3) return Number(value.toPrecision(2)).toString();
  const rounded = Math.round(value * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : String(Number(rounded.toFixed(3)));
}

function measureBuffersRotZ(
  buffers: readonly ArrayLike<number>[],
  dir: PrintDirectionVec,
): { minRotZ: number; maxRotZ: number; maxAbsCoord: number; count: number } {
  let minRotZ = Infinity;
  let maxRotZ = -Infinity;
  let maxAbsCoord = 0;
  let count = 0;
  const [dx, dy, dz] = dir;
  for (const pos of buffers) {
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i];
      const y = pos[i + 1];
      const z = pos[i + 2];
      const ax = Math.abs(x);
      const ay = Math.abs(y);
      const az = Math.abs(z);
      if (ax > maxAbsCoord) maxAbsCoord = ax;
      if (ay > maxAbsCoord) maxAbsCoord = ay;
      if (az > maxAbsCoord) maxAbsCoord = az;
      const rz = x * dx + y * dy + z * dz;
      if (rz < minRotZ) minRotZ = rz;
      if (rz > maxRotZ) maxRotZ = rz;
      count++;
    }
  }
  return { minRotZ, maxRotZ, maxAbsCoord, count };
}

function measureFaceRotZ(
  mesh: Pick<DisplayMesh, 'positions' | 'faceOfVertex'>,
  face: DisplayFace,
  dir: PrintDirectionVec,
): { faceRotZ: number; planarityErrorMm: number; maxAbsCoord: number } {
  const pos = mesh.positions;
  const fov = mesh.faceOfVertex;
  const [dx, dy, dz] = dir;
  let minRotZ = Infinity;
  let maxRotZ = -Infinity;
  let sumRotZ = 0;
  let count = 0;
  let maxAbsCoord = 0;
  const vertCount = Math.floor(pos.length / 3);
  if (fov.length >= vertCount) {
    for (let v = 0; v < vertCount; v++) {
      if (fov[v] !== face.index) continue;
      const i = v * 3;
      const x = pos[i];
      const y = pos[i + 1];
      const z = pos[i + 2];
      const ax = Math.abs(x);
      const ay = Math.abs(y);
      const az = Math.abs(z);
      if (ax > maxAbsCoord) maxAbsCoord = ax;
      if (ay > maxAbsCoord) maxAbsCoord = ay;
      if (az > maxAbsCoord) maxAbsCoord = az;
      const rz = x * dx + y * dy + z * dz;
      if (rz < minRotZ) minRotZ = rz;
      if (rz > maxRotZ) maxRotZ = rz;
      sumRotZ += rz;
      count++;
    }
  }
  if (count === 0) {
    const c = face.centroid;
    return {
      faceRotZ: dot3(c, dir),
      planarityErrorMm: 0,
      maxAbsCoord: Math.max(Math.abs(c[0]), Math.abs(c[1]), Math.abs(c[2])),
    };
  }
  return {
    faceRotZ: sumRotZ / count,
    planarityErrorMm: maxRotZ - minRotZ,
    maxAbsCoord,
  };
}

function labelOfBody(body: { readonly partName?: string; readonly bodyName: string }): string {
  return body.partName && body.partName !== body.bodyName ? `${body.partName} / ${body.bodyName}` : body.bodyName;
}

function invalidAssessment(
  message: string,
  partialFaces: readonly PrintFaceEntryPlacement[] = [],
): PrintFaceGroupAssessment {
  return {
    status: 'invalid',
    seated: false,
    code: 'PRINT_FACE_INVALID',
    faces: partialFaces,
    obstructions: [],
    clearanceGapMm: 0,
    message: `[PRINT_FACE_INVALID] ${message}`,
  };
}

function resolvePickedFaces(bodies: readonly PrintFaceGroupBodyInput[]): {
  readonly picked: ResolvedPickedFace[];
  readonly invalid?: PrintFaceGroupAssessment;
} {
  const picked: ResolvedPickedFace[] = [];
  for (const body of bodies) {
    const pf = body.printFace;
    if (!pf) continue;
    const storedNormal = normalizePrintVector(pf.normal);
    if (!storedNormal) {
      return {
        picked,
        invalid: invalidAssessment(`Print Face "${pf.face}" on ${labelOfBody(body)} has an invalid normal vector.`),
      };
    }
    const face = body.mesh.faces.find(f => f.name === pf.face);
    if (!face) {
      return {
        picked,
        invalid: invalidAssessment(`Print Face "${pf.face}" was not found on ${labelOfBody(body)}. Pick a flat face again or reset Print Face.`),
      };
    }
    if (face.kind !== 'plane') {
      return {
        picked,
        invalid: invalidAssessment(`Print Face "${pf.face}" on ${labelOfBody(body)} is ${face.kind}, not a planar face.`),
      };
    }
    const faceNormal = normalizePrintVector(face.normal) ?? storedNormal;
    if (dot3(storedNormal, faceNormal) < 1 - 1e-3) {
      return {
        picked,
        invalid: invalidAssessment(
          `Print Face "${pf.face}" on ${labelOfBody(body)} changed orientation after modelling. Re-apply or reset Print Face before exporting.`,
        ),
      };
    }
    const direction = printFaceDirection(faceNormal);
    const { faceRotZ, planarityErrorMm, maxAbsCoord } = measureFaceRotZ(body.mesh, face, direction);
    const planeTol = Math.max(1e-3, 1e-4 * maxAbsCoord);
    if (planarityErrorMm > planeTol) {
      return {
        picked,
        invalid: invalidAssessment(
          `Print Face "${pf.face}" on ${labelOfBody(body)} is no longer planar (deviation ${formatPrintMm(planarityErrorMm)} mm).`,
        ),
      };
    }
    picked.push({
      input: body,
      partIndex: body.partIndex ?? 0,
      face,
      normal: faceNormal,
      direction,
      faceRotZ,
      planarityErrorMm,
    });
  }
  return { picked };
}

function formatObstructionSummary(
  pickedEntries: readonly PrintFaceEntryPlacement[],
  allObstructions: readonly PrintFaceObstruction[],
): string {
  const firstUnseated = pickedEntries.find(e => !e.seated) ?? pickedEntries[0];
  const targetLabel = `${labelOfBody(firstUnseated)} (${firstUnseated.face})`;
  const external = firstUnseated.obstructions.filter(o => !o.selfObstruction);
  if (external.length > 0) {
    const names = external
      .map(o => `${labelOfBody(o)} (${formatPrintMm(o.protrusionMm)} mm)`)
      .join(', ');
    const lead = external[0];
    return `[PRINT_FACE_OBSTRUCTED] Grouped 3MF cannot seat ${targetLabel} on bed Z=0 because ${names} extends past the selected face (leaving ${targetLabel} ${formatPrintMm(firstUnseated.faceBedZ)} mm above Z=0; translating ${labelOfBody(firstUnseated)} down would clip ${labelOfBody(lead)} below the bed). Pick an outer exposed Print Face, hide ${labelOfBody(lead)}, or export independent bodies.`;
  }
  const selfObs = allObstructions[0] ?? firstUnseated.obstructions[0];
  return `[PRINT_FACE_OBSTRUCTED] Cannot seat ${targetLabel} on bed Z=0 because another region of ${labelOfBody(firstUnseated)} extends ${formatPrintMm(selfObs?.protrusionMm ?? firstUnseated.faceBedZ)} mm past the selected face (leaving ${targetLabel} ${formatPrintMm(firstUnseated.faceBedZ)} mm above Z=0). Pick an outermost flat face on ${labelOfBody(firstUnseated)}.`;
}

/**
 * Assesses whether the chosen `Print Face`(s) across a set of bodies can actually
 * contact the `Z=0` print bed without moving grouped bodies relative to one another.
 */
export function assessPrintFaceGroup(
  bodies: readonly PrintFaceGroupBodyInput[],
  options: AssessPrintFaceGroupOptions = {},
): PrintFaceGroupAssessment {
  const scope: PrintFacePlacementScope = options.scope ?? 'group';
  const { picked, invalid } = resolvePickedFaces(bodies);
  if (invalid) return invalid;
  if (picked.length === 0) {
    return {
      status: 'none',
      seated: false,
      faces: [],
      obstructions: [],
      clearanceGapMm: 0,
    };
  }

  const baseEntries: PrintFaceEntryPlacement[] = picked.map(p => ({
    partIndex: p.partIndex,
    ...(p.input.partName ? { partName: p.input.partName } : {}),
    bodyKey: p.input.bodyKey,
    bodyName: p.input.bodyName,
    face: p.face.name,
    normal: p.normal,
    direction: p.direction,
    faceBedZ: 0,
    seated: false,
    obstructions: [],
  }));

  if (scope === 'group') {
    const firstDir = picked[0].direction;
    const conflicting = picked.find(p => !samePrintDirection(p.direction, firstDir));
    if (conflicting) {
      const details = picked
        .map(p => `${labelOfBody(p.input)} (${p.face})`)
        .join(' vs ');
      return {
        status: 'conflict',
        seated: false,
        code: 'PRINT_FACE_CONFLICT',
        faces: baseEntries,
        obstructions: [],
        clearanceGapMm: 0,
        message: `[PRINT_FACE_CONFLICT] Grouped 3MF cannot align multiple non-parallel Print Faces simultaneously: ${details}. Align the Print Faces to the same bed direction or export bodies independently.`,
      };
    }

    const bodyBounds = bodies.map(b => ({
      body: b,
      stats: measureBuffersRotZ(b.positionBuffers ?? [b.mesh.positions], firstDir),
    }));
    let groupMinRotZ = Infinity;
    let maxAbsCoord = 0;
    for (const entry of bodyBounds) {
      if (entry.stats.count === 0) continue;
      if (entry.stats.minRotZ < groupMinRotZ) groupMinRotZ = entry.stats.minRotZ;
      if (entry.stats.maxAbsCoord > maxAbsCoord) maxAbsCoord = entry.stats.maxAbsCoord;
    }
    const tol = Math.max(1e-4, 1e-6 * maxAbsCoord);

    const groupObsMap = new Map<string, PrintFaceObstruction>();
    let maxClearanceGap = 0;

    const evaluatedFaces: PrintFaceEntryPlacement[] = picked.map(p => {
      const rawGap = Math.max(0, p.faceRotZ - groupMinRotZ);
      const faceBedZ = rawGap <= tol ? 0 : rawGap;
      if (faceBedZ > maxClearanceGap) maxClearanceGap = faceBedZ;
      const entryObstructions: PrintFaceObstruction[] = [];
      for (const { body, stats } of bodyBounds) {
        if (stats.count === 0) continue;
        const protrusion = p.faceRotZ - stats.minRotZ;
        if (protrusion > tol) {
          const obs: PrintFaceObstruction = {
            bodyKey: body.bodyKey,
            bodyName: body.bodyName,
            ...(body.partName ? { partName: body.partName } : {}),
            selfObstruction: body.bodyKey === p.input.bodyKey,
            protrusionMm: protrusion,
          };
          entryObstructions.push(obs);
          const existing = groupObsMap.get(body.bodyKey);
          if (!existing || protrusion > existing.protrusionMm) {
            groupObsMap.set(body.bodyKey, obs);
          }
        }
      }
      entryObstructions.sort((a, b) => b.protrusionMm - a.protrusionMm);
      return {
        partIndex: p.partIndex,
        ...(p.input.partName ? { partName: p.input.partName } : {}),
        bodyKey: p.input.bodyKey,
        bodyName: p.input.bodyName,
        face: p.face.name,
        normal: p.normal,
        direction: p.direction,
        faceBedZ,
        seated: faceBedZ === 0 && entryObstructions.length === 0,
        obstructions: entryObstructions,
      };
    });

    const obstructions = [...groupObsMap.values()].sort((a, b) => b.protrusionMm - a.protrusionMm);
    if (evaluatedFaces.some(f => !f.seated)) {
      return {
        status: 'obstructed',
        seated: false,
        code: 'PRINT_FACE_OBSTRUCTED',
        direction: firstDir,
        faces: evaluatedFaces,
        obstructions,
        clearanceGapMm: maxClearanceGap,
        message: formatObstructionSummary(evaluatedFaces, obstructions),
      };
    }

    return {
      status: 'seated',
      seated: true,
      direction: firstDir,
      faces: evaluatedFaces,
      obstructions: [],
      clearanceGapMm: 0,
    };
  }

  // Independent-body mode: each body carrying a Print Face rotates onto the bed independently.
  const evaluatedFaces: PrintFaceEntryPlacement[] = [];
  const obsList: PrintFaceObstruction[] = [];
  let maxGap = 0;

  for (const p of picked) {
    const buffers = p.input.positionBuffers ?? [p.input.mesh.positions];
    const stats = measureBuffersRotZ(buffers, p.direction);
    const tol = Math.max(1e-4, 1e-6 * stats.maxAbsCoord);
    const rawGap = stats.count > 0 ? Math.max(0, p.faceRotZ - stats.minRotZ) : 0;
    const faceBedZ = rawGap <= tol ? 0 : rawGap;
    if (faceBedZ > maxGap) maxGap = faceBedZ;
    const entryObs: PrintFaceObstruction[] = faceBedZ > 0
      ? [{
        bodyKey: p.input.bodyKey,
        bodyName: p.input.bodyName,
        ...(p.input.partName ? { partName: p.input.partName } : {}),
        selfObstruction: true,
        protrusionMm: faceBedZ,
      }]
      : [];
    if (entryObs.length > 0) obsList.push(entryObs[0]);
    evaluatedFaces.push({
      partIndex: p.partIndex,
      ...(p.input.partName ? { partName: p.input.partName } : {}),
      bodyKey: p.input.bodyKey,
      bodyName: p.input.bodyName,
      face: p.face.name,
      normal: p.normal,
      direction: p.direction,
      faceBedZ,
      seated: faceBedZ === 0,
      obstructions: entryObs,
    });
  }

  if (evaluatedFaces.some(f => !f.seated)) {
    return {
      status: 'obstructed',
      seated: false,
      code: 'PRINT_FACE_OBSTRUCTED',
      direction: evaluatedFaces[0]?.direction,
      faces: evaluatedFaces,
      obstructions: obsList,
      clearanceGapMm: maxGap,
      message: formatObstructionSummary(evaluatedFaces, obsList),
    };
  }

  const allSame = picked.every(p => samePrintDirection(p.direction, picked[0].direction));
  return {
    status: 'seated',
    seated: true,
    ...(allSame ? { direction: picked[0].direction } : {}),
    faces: evaluatedFaces,
    obstructions: [],
    clearanceGapMm: 0,
  };
}
